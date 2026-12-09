import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join, resolve } from "node:path";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import onHeaders from "on-headers";

import { alerts } from "./alerts";
import { WebAuthSession, type WebAuthSessionSnapshot } from "./webAuth";

/**
 * The browser only ever holds an opaque, HMAC-signed session id. Everything
 * that matters — the NVIDIA tokens, pending QR attempts and which seats this
 * browser launched — lives in the server-side store below. A cookie can then
 * never be too large, never carries credentials, and the server is the only
 * authority on who owns a running session.
 */
const SESSION_COOKIE = "opennow_sid";
const LEGACY_COOKIE_PREFIX = "opennow_state_";
const LEGACY_COOKIE_CHUNKS = 4;
const COOKIE_PATH = "/api";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ID_BYTES = 32;
const ID_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;

const configuredSecret = process.env.SESSION_SECRET?.trim();
if (process.env.NODE_ENV === "production" && (!configuredSecret || configuredSecret.length < 32)) {
  throw new Error("SESSION_SECRET must contain at least 32 characters in production.");
}

// Development sessions intentionally expire whenever the server restarts.
const sessionSecret = configuredSecret || randomBytes(32).toString("base64url");
const signingKey = createHash("sha256").update(`opennow-session-id:${sessionSecret}`).digest();

interface StoredSession {
  expiresAt: number;
  snapshot: WebAuthSessionSnapshot;
}

export interface SessionPersistence {
  /** Where the sessions live, for the boot log and diagnostics. */
  readonly location: string;
  /** True when the store outlives this process, so a deploy keeps everyone signed in. */
  readonly durable: boolean;
  /** Short name of the store, for `/api/health`. */
  readonly kind: SessionStoreStatus["store"];
  read(id: string): Promise<WebAuthSessionSnapshot | null>;
  write(id: string, snapshot: WebAuthSessionSnapshot): Promise<void>;
  destroy(id: string): Promise<void>;
  /** Cached self-check; cheap to call, and retries a failed one in the background. */
  status(): SessionStoreStatus;
}

/** What `/api/health` reports about the session store. */
export interface SessionStoreStatus {
  /** `supabase`, `redis`, `files` or `memory`. */
  store: "supabase" | "redis" | "files" | "memory";
  /** Where it is, e.g. `supabase abc.supabase.co/litsnow_sessions`. */
  location: string;
  /** True when a sign-in outlives this process. */
  durable: boolean;
  /** Answer of the store's own check. */
  ok: boolean;
  /** When that check ran last. */
  checkedAt: string;
  /** What went wrong, when `ok` is false. */
  error?: string;
}

/** A store failure, plus the cause that explains it. */
function failureMessage(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current !== undefined && current !== null && depth < 3; depth += 1) {
    const text = current instanceof Error ? current.message : String(current);
    if (text && !parts.includes(text)) parts.push(text);
    current = current instanceof Error ? (current as { cause?: unknown }).cause : undefined;
  }
  return parts.join(": ");
}

const ERROR_SUMMARY_LIMIT = 120;

/**
 * One short line that names why the store failed, for `/api/health`. The full
 * text, with the Postgres answer and hint, stays in the log.
 */
export function summarizeStoreError(message: string): string {
  const text = message.replace(/\s+/g, " ").trim();
  const lower = text.toLowerCase();
  // PostgREST answers with JSON, and its `message` is the real cause.
  const cause = /"message":\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1] ?? null;
  const refused = /\banswered (401|403)\b/.exec(text)?.[1];

  let summary: string;
  if (lower.includes("permission denied")) {
    const reason = /(permission denied for (?:table|relation) [^\s",)]+)/i.exec(text)?.[1];
    summary = `${reason ?? "permission denied"} — run the GRANT in RENDER.md`;
  } else if (lower.includes("does not exist")) {
    summary = `${cause ?? "the table does not exist"} — create it with the SQL in RENDER.md`;
  } else if (/\b(?:enotfound|econnrefused)\b/i.test(text)) {
    const host = /\b(?:ENOTFOUND|ECONNREFUSED)\s+(\S+)/i.exec(text)?.[1];
    summary = `cannot reach the project${host ? ` at ${host}` : ""}`;
  } else if (lower.includes("timeout") || lower.includes("timed out")) {
    summary = "the store did not answer in time";
  } else if (!cause && refused) {
    summary = `the store refused the key (HTTP ${refused})`;
  } else {
    summary = cause ?? text;
  }

  return summary.length <= ERROR_SUMMARY_LIMIT
    ? summary
    : `${summary.slice(0, ERROR_SUMMARY_LIMIT - 1).trimEnd()}…`;
}

/**
 * Remembers the answer of a store's own check, so a health request never waits
 * on the network. A failing check is retried in the background, at most once a
 * minute, so a fixed key shows up without a redeploy.
 */
const SELF_CHECK_RETRY_MS = 60_000;

function createSelfCheck(
  kind: SessionStoreStatus["store"],
  location: string,
  check: () => Promise<{ ok: boolean; error?: string }>,
): { start(): void; status(): SessionStoreStatus } {
  let result: { ok: boolean; error?: string; checkedAt: number } | null = null;
  let running = false;

  const remember = (next: { ok: boolean; error?: string; checkedAt: number }): void => {
    const previous = result;
    result = next;
    // A store that stops saving signs everyone out on the next deploy, so a
    // change of state is worth a message, not only a log line. A first healthy
    // answer is quiet: every boot would otherwise announce a recovery.
    if (previous === null ? next.ok : previous.ok === next.ok) return;
    alerts.send(
      `sessions:${kind}`,
      next.ok
        ? `Sessions are saved again in ${location}.`
        : `Sessions are not saved in ${location}: ${summarizeStoreError(next.error ?? "unknown reason")}. Sign-ins will not survive a restart.`,
    );
  };

  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const answer = await check();
      remember({ ...answer, checkedAt: Date.now() });
    } catch (error) {
      remember({ ok: false, error: failureMessage(error), checkedAt: Date.now() });
    } finally {
      running = false;
    }
  };

  return {
    start(): void {
      void run();
    },
    status() {
      if (result === null || (!result.ok && Date.now() - result.checkedAt > SELF_CHECK_RETRY_MS)) {
        void run();
      }
      return {
        store: kind,
        location,
        durable: true,
        ok: result?.ok ?? false,
        checkedAt: new Date(result?.checkedAt ?? Date.now()).toISOString(),
        ...(result?.ok
          ? {}
          : { error: summarizeStoreError(result?.error ?? "the first check has not answered yet") }),
      };
    },
  };
}

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<StoredSession>;
  if (typeof record.expiresAt !== "number") return false;
  const snapshot = record.snapshot as Partial<WebAuthSessionSnapshot> | undefined;
  return (
    typeof snapshot === "object" &&
    snapshot !== null &&
    typeof snapshot.version === "number" &&
    Array.isArray(snapshot.attempts) &&
    Array.isArray(snapshot.activeSessionIds)
  );
}

export function createMemorySessionPersistence(location = "memory"): SessionPersistence {
  const records = new Map<string, StoredSession>();
  return {
    location,
    durable: false,
    kind: "memory",
    status() {
      // The store works; it only cannot outlive this process, which `durable`
      // already says. Do not report that as an error.
      return {
        store: "memory",
        location,
        durable: false,
        ok: true,
        checkedAt: new Date().toISOString(),
      };
    },
    async read(id) {
      const record = records.get(id);
      if (!record) return null;
      if (record.expiresAt <= Date.now()) {
        records.delete(id);
        return null;
      }
      return record.snapshot;
    },
    async write(id, snapshot) {
      records.set(id, { expiresAt: Date.now() + SESSION_TTL_MS, snapshot });
    },
    async destroy(id) {
      records.delete(id);
    },
  };
}

function pruneExpiredSessions(directory: string): void {
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const path = join(directory, name);
    try {
      const record = JSON.parse(readFileSync(path, "utf8")) as unknown;
      if (!isStoredSession(record) || record.expiresAt <= Date.now()) unlinkSync(path);
    } catch {
      try {
        unlinkSync(path);
      } catch {
        // Another process owns it; leave it alone.
      }
    }
  }
}

/**
 * One small JSON file per session, written atomically. Keep the directory on a
 * persistent volume: a container-local directory signs everyone out on deploy.
 */
export function createFileSessionPersistence(directory: string): SessionPersistence {
  const fallback = createMemorySessionPersistence(`memory fallback for ${directory}`);
  let ready = false;
  let warned = false;

  const pathFor = (id: string): string => join(directory, `${id}.json`);

  const ensureDirectory = (): boolean => {
    if (ready) return true;
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      pruneExpiredSessions(directory);
      ready = true;
    } catch (error) {
      if (!warned) {
        warned = true;
        console.warn(
          `[Session] ${directory} is not usable; sessions stay in memory and end with this process.`,
          error,
        );
      }
    }
    return ready;
  };

  const degrade = (error: unknown): void => {
    if (!warned) {
      warned = true;
      console.warn(`[Session] Cannot write to ${directory}; using memory for the rest of this process.`, error);
    }
  };

  return {
    location: directory,
    durable: true,
    kind: "files",
    status() {
      const ok = ensureDirectory();
      return {
        store: "files",
        location: directory,
        durable: true,
        ok,
        checkedAt: new Date().toISOString(),
        ...(ok ? {} : { error: `cannot write to ${directory}` }),
      };
    },
    async read(id) {
      if (!ensureDirectory()) return fallback.read(id);
      let raw: string;
      try {
        raw = readFileSync(pathFor(id), "utf8");
      } catch {
        return fallback.read(id);
      }
      let record: unknown;
      try {
        record = JSON.parse(raw);
      } catch {
        return null;
      }
      if (!isStoredSession(record)) return null;
      if (record.expiresAt <= Date.now()) {
        try {
          unlinkSync(pathFor(id));
        } catch {
          // Already gone.
        }
        return null;
      }
      return record.snapshot;
    },
    async write(id, snapshot) {
      if (!ensureDirectory()) {
        await fallback.write(id, snapshot);
        return;
      }
      const path = pathFor(id);
      const temporary = `${path}.tmp`;
      try {
        writeFileSync(temporary, JSON.stringify({ expiresAt: Date.now() + SESSION_TTL_MS, snapshot }), {
          mode: 0o600,
        });
        renameSync(temporary, path);
      } catch (error) {
        degrade(error);
        await fallback.write(id, snapshot);
      }
    },
    async destroy(id) {
      await fallback.destroy(id);
      if (!ensureDirectory()) return;
      try {
        unlinkSync(pathFor(id));
      } catch {
        // Nothing stored.
      }
    },
  };
}

/** A store that lives outside this process, expressed as three operations. */
interface RemoteBackend {
  readonly kind: "supabase" | "redis";
  readonly location: string;
  load(id: string): Promise<StoredSession | null>;
  save(id: string, record: StoredSession): Promise<void>;
  remove(id: string): Promise<void>;
}

/**
 * Shared plumbing for remote stores: a small write-through cache, so the next
 * request sees a change immediately and a brief outage does not sign anyone
 * out, plus the guarantee that a read never overtakes a write from this
 * process.
 */
function createRemoteSessionPersistence(
  backend: RemoteBackend,
  selfCheck: { status(): SessionStoreStatus },
): SessionPersistence {
  const CACHE_LIMIT = 500;
  const cache = new Map<string, StoredSession>();
  const pending = new Map<string, Promise<void>>();

  const remember = (id: string, record: StoredSession): void => {
    cache.delete(id);
    cache.set(id, record);
    while (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  return {
    location: backend.location,
    durable: true,
    kind: backend.kind,
    status: () => selfCheck.status(),
    async read(id) {
      // A write from the request that just finished must not lose to this read.
      const inFlight = pending.get(id);
      if (inFlight) await inFlight;
      const cached = cache.get(id);
      if (cached) {
        if (cached.expiresAt <= Date.now()) {
          cache.delete(id);
          return null;
        }
        return cached.snapshot;
      }
      const record = await backend.load(id);
      if (!record) return null;
      if (record.expiresAt <= Date.now()) return null;
      remember(id, record);
      return record.snapshot;
    },
    write(id, snapshot) {
      const record: StoredSession = { expiresAt: Date.now() + SESSION_TTL_MS, snapshot };
      remember(id, record);
      const task = backend.save(id, record).catch((error: unknown) => {
        console.warn(
          `[Session] Could not store the session in ${backend.location}; keeping it in memory for now.`,
          error,
        );
      });
      pending.set(id, task);
      void task.finally(() => {
        if (pending.get(id) === task) pending.delete(id);
      });
      return task;
    },
    async destroy(id) {
      cache.delete(id);
      try {
        await backend.remove(id);
      } catch (error) {
        console.warn(`[Session] Could not delete the session in ${backend.location}; it expires on its own.`, error);
      }
    },
  };
}

export interface RedisSessionOptions {
  /** REST endpoint, e.g. https://eu1-xyz.upstash.io (no trailing slash needed). */
  url: string;
  /** Bearer token for the REST endpoint. */
  token: string;
  prefix?: string;
  timeoutMs?: number;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    // Keep the raw value for the log; the first request will show the error.
    return url;
  }
}

/**
 * Sessions in a Redis REST endpoint (Upstash and compatible providers): a plain
 * HTTP GET/SET per session, no driver and no long-lived connection, with the
 * TTL handled by Redis itself.
 */
export function createRedisSessionPersistence(options: RedisSessionOptions): SessionPersistence {
  const endpoint = options.url.trim().replace(/\/+$/, "");
  const prefix = options.prefix ?? "litsnow:session:";
  const timeoutMs = options.timeoutMs ?? 5000;

  const command = async (args: Array<string | number>): Promise<unknown> => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`Redis REST answered ${response.status}`);
    const payload = (await response.json()) as { result?: unknown; error?: string };
    if (payload?.error) throw new Error(`Redis REST: ${payload.error}`);
    return payload?.result ?? null;
  };

  const keyFor = (id: string): string => `${prefix}${id}`;
  const location = `redis ${hostOf(endpoint)}`;
  const selfCheck = createSelfCheck("redis", location, async () => {
    await command(["PING"]);
    return { ok: true };
  });
  selfCheck.start();

  return createRemoteSessionPersistence({
    kind: "redis",
    location,
    async load(id) {
      const raw = await command(["GET", keyFor(id)]);
      if (typeof raw !== "string") return null;
      let record: unknown;
      try {
        record = JSON.parse(raw);
      } catch {
        return null;
      }
      return isStoredSession(record) ? record : null;
    },
    async save(id, record) {
      await command([
        "SET",
        keyFor(id),
        JSON.stringify(record),
        "EX",
        Math.round(SESSION_TTL_MS / 1000),
      ]);
    },
    async remove(id) {
      await command(["DEL", keyFor(id)]);
    },
  }, selfCheck);
}

export interface SupabaseSessionOptions {
  /** Project URL, e.g. https://abcdefgh.supabase.co. */
  url: string;
  /** Service-role (or new secret) key. Server-side only; never ship it to a browser. */
  key: string;
  /** Table name, default `litsnow_sessions`. */
  table?: string;
  timeoutMs?: number;
}

const SUPABASE_DEFAULT_TABLE = "litsnow_sessions";

function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(
    normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="),
    "base64",
  ).toString("utf8");
}

/**
 * Which Postgres role a Supabase key acts as: `anon` for a public key,
 * `service_role` for a secret one, null when the key says nothing (a test
 * value, for instance).
 */
function supabaseKeyRole(key: string): string | null {
  if (key.startsWith("sb_publishable_")) return "anon";
  if (key.startsWith("sb_secret_")) return "service_role";
  const parts = key.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(decodeBase64Url(parts[1])) as { role?: unknown };
    return typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

/**
 * Sessions in a Supabase project, through its PostgREST endpoint. One row per
 * session with the tokens as `jsonb`, so the state survives deploys and can be
 * inspected like any other table. Use the service-role key (or the new
 * `sb_secret_…` key): the table is written by the server only.
 */
export function createSupabaseSessionPersistence(options: SupabaseSessionOptions): SessionPersistence {
  const base = options.url.trim().replace(/\/+$/, "");
  const table = (options.table ?? SUPABASE_DEFAULT_TABLE).trim() || SUPABASE_DEFAULT_TABLE;
  const timeoutMs = options.timeoutMs ?? 8000;

  const rest = async (query: string, init: RequestInit = {}): Promise<unknown> => {
    const response = await fetch(`${base}/rest/v1/${table}${query}`, {
      ...init,
      headers: {
        apikey: options.key,
        Authorization: `Bearer ${options.key}`,
        "Content-Type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.text();
    if (!response.ok) {
      // Keep the whole Postgres answer (message and hint); the health summary
      // picks the reason out of it.
      const detail = body.replace(/\s+/g, " ").trim().slice(0, 400);
      // 401/403 has two causes: the key acts as `anon`, or the table itself has
      // no privileges for the role. Postgres names the role in its hint; use
      // that to say what to do instead of only reporting the status.
      let hint = "";
      if (response.status === 401 || response.status === 403) {
        hint = detail.toLowerCase().includes("to service_role")
          ? ` The key is fine, but ${table} gives service_role no privileges: run GRANT SELECT, INSERT, UPDATE, DELETE ON public.${table} TO service_role; in the SQL editor.`
          : " The key acts as a public (anon) role: set SUPABASE_SERVICE_ROLE_KEY to the secret or service_role key of the project.";
      }
      throw new Error(`Supabase answered ${response.status}${detail ? ` (${detail})` : ""}.${hint}`);
    }
    return body ? JSON.parse(body) : null;
  };

  const location = `supabase ${hostOf(base)}/${table}`;
  const backend: RemoteBackend = {
    kind: "supabase",
    location,
    async load(id) {
      const rows = await rest(`?id=eq.${encodeURIComponent(id)}&select=snapshot,expires_at`);
      if (!Array.isArray(rows) || rows.length === 0) return null;
      const row = rows[0] as { snapshot?: unknown; expires_at?: unknown };
      if (typeof row.expires_at !== "string") return null;
      const expiresAt = Date.parse(row.expires_at);
      if (!Number.isFinite(expiresAt)) return null;
      const record: unknown = { expiresAt, snapshot: row.snapshot };
      return isStoredSession(record) ? record : null;
    },
    async save(id, record) {
      await rest("", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify([
          {
            id,
            snapshot: record.snapshot,
            expires_at: new Date(record.expiresAt).toISOString(),
          },
        ]),
      });
    },
    async remove(id) {
      await rest(`?id=eq.${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      });
    },
  };

  // Say out loud whether this project is ready: a missing table or a wrong key
  // would otherwise look like "everyone got signed out again". The answer also
  // goes to `/api/health`, so it can be checked without the Render logs.
  const selfCheck = createSelfCheck("supabase", location, async () => {
    try {
      await rest("?select=id&limit=1");
    } catch (error) {
      const message = failureMessage(error);
      console.warn(
        `[Session] Supabase table ${table} is not usable yet: ${message} Create it with the SQL in RENDER.md; until then sign-ins will not survive a restart.`,
      );
      return { ok: false, error: message };
    }
    console.log(`[Session] Supabase table ${table} is reachable; sessions are stored there.`);
    await rest(`?expires_at=lt.${encodeURIComponent(new Date().toISOString())}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    }).catch(() => undefined);
    return { ok: true };
  });
  selfCheck.start();

  return createRemoteSessionPersistence(backend, selfCheck);
}

function firstEnv(...names: string[]): string {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return "";
}

function sessionDirectory(): string {
  return process.env.LITSNOW_SESSION_DIR?.trim() || resolve(process.cwd(), ".sessions");
}

/**
 * First configured remote store wins: Redis REST, then Supabase, then the local
 * directory. Upstash's own variable names work too, so copying them from its
 * dashboard is enough.
 */
export function sessionPersistenceFromEnv(): SessionPersistence {
  const redisUrl = firstEnv("LITSNOW_REDIS_REST_URL", "UPSTASH_REDIS_REST_URL");
  const redisToken = firstEnv("LITSNOW_REDIS_REST_TOKEN", "UPSTASH_REDIS_REST_TOKEN");
  if (redisUrl && redisToken) {
    return createRedisSessionPersistence({ url: redisUrl, token: redisToken });
  }
  if (redisUrl || redisToken) {
    console.warn(
      "[Session] Redis REST needs both LITSNOW_REDIS_REST_URL and LITSNOW_REDIS_REST_TOKEN. Ignoring it.",
    );
  }

  const supabaseUrl = firstEnv("SUPABASE_URL", "LITSNOW_SUPABASE_URL");
  const supabaseKey = firstEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_SECRET_KEY",
    "SUPABASE_SERVICE_KEY",
    "LITSNOW_SUPABASE_KEY",
  );
  if (supabaseUrl && supabaseKey) {
    const role = supabaseKeyRole(supabaseKey);
    if (role === "anon" || role === "authenticated" || role === "publishable") {
      // The public key cannot touch the table (RLS is on, by design). Ask for
      // the secret one and keep working on disk meanwhile.
      console.warn(
        `[Session] The Supabase key in the environment is the public "${role}" key, so it cannot read or write the sessions table. Set SUPABASE_SERVICE_ROLE_KEY to the secret key (sb_secret_… or the service_role JWT) from Supabase → Settings → API keys. Sessions stay in ${sessionDirectory()} until you do.`,
      );
    } else {
      return createSupabaseSessionPersistence({
        url: supabaseUrl,
        key: supabaseKey,
        table: firstEnv("LITSNOW_SUPABASE_TABLE") || SUPABASE_DEFAULT_TABLE,
      });
    }
  }
  if (supabaseUrl || supabaseKey) {
    console.warn(
      "[Session] Supabase needs both SUPABASE_URL and a secret key (SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY). Ignoring it.",
    );
  }

  return createFileSessionPersistence(sessionDirectory());
}

export const sessionPersistence: SessionPersistence = sessionPersistenceFromEnv();

/** What `/api/health` shows about the session store. */
export function describeSessionPersistence(
  persistence: SessionPersistence = sessionPersistence,
): SessionStoreStatus {
  return persistence.status();
}

console.log(
  configuredSecret
    ? "[Session] SESSION_SECRET is set; session ids stay valid across restarts."
    : "[Session] No SESSION_SECRET in development; sign-ins end with this process.",
);
console.log(`[Session] Server-side sessions in ${sessionPersistence.location}.`);
if (!sessionPersistence.durable) {
  console.warn("[Session] This store lives in memory only: every restart signs everyone out.");
} else if (
  sessionPersistence.location.startsWith("redis") ||
  sessionPersistence.location.startsWith("supabase")
) {
  console.log("[Session] Sessions are stored remotely and survive deploys, restarts and sleep.");
} else if (process.env.RENDER === "true") {
  console.warn(
    "[Session] This filesystem is ephemeral, so every deploy or wake-up signs everyone out unless the directory is a mounted disk. Set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (or LITSNOW_REDIS_REST_URL/LITSNOW_REDIS_REST_TOKEN, or mount a disk and point LITSNOW_SESSION_DIR at it).",
  );
}

export function mintSessionId(): string {
  return randomBytes(ID_BYTES).toString("base64url");
}

function signatureFor(id: string): string {
  return createHmac("sha256", signingKey).update(id).digest("base64url");
}

export function signSessionId(id: string): string {
  return `${id}.${signatureFor(id)}`;
}

export function verifySessionId(value: string | null | undefined): string | null {
  if (!value) return null;
  const separator = value.lastIndexOf(".");
  if (separator < 1) return null;
  const id = value.slice(0, separator);
  const provided = value.slice(separator + 1);
  if (!ID_PATTERN.test(id) || provided.length === 0) return null;
  const expected = Buffer.from(signatureFor(id));
  const actual = Buffer.from(provided);
  if (expected.length !== actual.length) return null;
  return timingSafeEqual(expected, actual) ? id : null;
}

export function parseCookies(value: string | undefined): Record<string, string> {
  return Object.fromEntries(
    (value ?? "").split(";").flatMap((item) => {
      const index = item.indexOf("=");
      if (index < 1) return [];
      const name = item.slice(0, index).trim();
      const rawValue = item.slice(index + 1).trim();
      try {
        return [[name, decodeURIComponent(rawValue)]];
      } catch {
        return [];
      }
    }),
  );
}

function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    maxAge: SESSION_TTL_MS,
    path: COOKIE_PATH,
  };
}

export function createCookieSessionMiddleware(persistence: SessionPersistence): RequestHandler {
  return (request: Request, response: Response, next: NextFunction): void => {
    void (async () => {
      const cookies = parseCookies(request.headers.cookie);
      const presented = verifySessionId(cookies[SESSION_COOKIE]);
      const id = presented ?? mintSessionId();
      let snapshot: WebAuthSessionSnapshot | null = null;
      // A store that cannot be read must never be overwritten with an empty
      // profile: that would delete a working sign-in over a blip.
      let storeUnreadable = false;
      if (presented) {
        try {
          snapshot = await persistence.read(presented);
        } catch (error) {
          storeUnreadable = true;
          console.warn("[Session] Could not read the stored session for this request.", error);
        }
      }
      const session = snapshot ? WebAuthSession.fromSnapshot(snapshot) : new WebAuthSession();

      response.locals.openNowSession = session;
      response.locals.openNowSessionId = id;
      response.locals.openNowSessionPersistence = persistence;

      onHeaders(response, () => {
        if (!storeUnreadable && session.isDirty()) {
          const snapshotToStore = session.toSnapshot();
          const empty =
            !snapshotToStore.auth &&
            snapshotToStore.attempts.length === 0 &&
            snapshotToStore.activeSessionIds.length === 0;
          // Anonymous visitors must not leave a record behind for every probe.
          if (!empty) {
            session.markPersisted();
            void persistence.write(id, snapshotToStore).catch((error: unknown) => {
              console.warn("[Session] Could not store the session.", error);
            });
          }
        }
        if (!presented) {
          response.cookie(SESSION_COOKIE, signSessionId(id), sessionCookieOptions());
        }
        // Cookies from the old cookie-carried session go away with this response.
        for (let index = 0; index < LEGACY_COOKIE_CHUNKS; index += 1) {
          const name = `${LEGACY_COOKIE_PREFIX}${index}`;
          if (cookies[name]) response.clearCookie(name, { path: COOKIE_PATH });
        }
      });
      next();
    })().catch(next);
  };
}

export const cookieSessionMiddleware = createCookieSessionMiddleware(sessionPersistence);

export function getSession(_request: Request, response?: Response): WebAuthSession {
  const session = response?.locals.openNowSession as WebAuthSession | undefined;
  if (!session) throw new Error("Cookie session middleware is not initialized.");
  return session;
}

export function getSessionPersistence(response?: Response): SessionPersistence {
  return (response?.locals.openNowSessionPersistence as SessionPersistence | undefined) ?? sessionPersistence;
}

export async function getExistingSession(request: Pick<IncomingMessage, "headers">): Promise<WebAuthSession | null> {
  const id = verifySessionId(parseCookies(request.headers.cookie)[SESSION_COOKIE]);
  if (!id) return null;
  const snapshot = await sessionPersistence.read(id).catch(() => null);
  return snapshot ? WebAuthSession.fromSnapshot(snapshot) : null;
}

export const sessionInternals = {
  SESSION_COOKIE,
  signSessionId,
  verifySessionId,
  mintSessionId,
  parseCookies,
  sessionCookieOptions,
  createCookieSessionMiddleware,
  createMemorySessionPersistence,
  createFileSessionPersistence,
  createRedisSessionPersistence,
  createSupabaseSessionPersistence,
  sessionPersistenceFromEnv,
  describeSessionPersistence,
  summarizeStoreError,
  createSelfCheck,
};
