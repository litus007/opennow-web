import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join, resolve } from "node:path";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import onHeaders from "on-headers";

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
  read(id: string): WebAuthSessionSnapshot | null;
  write(id: string, snapshot: WebAuthSessionSnapshot): void;
  destroy(id: string): void;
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
    read(id) {
      const record = records.get(id);
      if (!record) return null;
      if (record.expiresAt <= Date.now()) {
        records.delete(id);
        return null;
      }
      return record.snapshot;
    },
    write(id, snapshot) {
      records.set(id, { expiresAt: Date.now() + SESSION_TTL_MS, snapshot });
    },
    destroy(id) {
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
    read(id) {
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
    write(id, snapshot) {
      if (!ensureDirectory()) {
        fallback.write(id, snapshot);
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
        fallback.write(id, snapshot);
      }
    },
    destroy(id) {
      fallback.destroy(id);
      if (!ensureDirectory()) return;
      try {
        unlinkSync(pathFor(id));
      } catch {
        // Nothing stored.
      }
    },
  };
}

function sessionDirectory(): string {
  return process.env.LITSNOW_SESSION_DIR?.trim() || resolve(process.cwd(), ".sessions");
}

export const sessionPersistence: SessionPersistence = createFileSessionPersistence(sessionDirectory());

console.log(
  configuredSecret
    ? "[Session] SESSION_SECRET is set; session ids stay valid across restarts."
    : "[Session] No SESSION_SECRET in development; sign-ins end with this process.",
);
console.log(`[Session] Server-side sessions in ${sessionPersistence.location}.`);
if (process.env.RENDER === "true" && !process.env.LITSNOW_SESSION_DIR) {
  console.warn(
    "[Session] No LITSNOW_SESSION_DIR on Render: this filesystem is ephemeral, so every deploy or wake-up signs everyone out. Mount a disk and point LITSNOW_SESSION_DIR at it.",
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
    const cookies = parseCookies(request.headers.cookie);
    const presented = verifySessionId(cookies[SESSION_COOKIE]);
    const id = presented ?? mintSessionId();
    const snapshot = presented ? persistence.read(presented) : null;
    const session = snapshot ? WebAuthSession.fromSnapshot(snapshot) : new WebAuthSession();

    response.locals.openNowSession = session;
    response.locals.openNowSessionId = id;
    response.locals.openNowSessionPersistence = persistence;

    onHeaders(response, () => {
      if (session.isDirty()) {
        const snapshotToStore = session.toSnapshot();
        const empty =
          !snapshotToStore.auth &&
          snapshotToStore.attempts.length === 0 &&
          snapshotToStore.activeSessionIds.length === 0;
        // Anonymous visitors must not leave a record behind for every probe.
        if (!empty) persistence.write(id, snapshotToStore);
        session.markPersisted();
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

export function getExistingSession(request: Pick<IncomingMessage, "headers">): WebAuthSession | null {
  const id = verifySessionId(parseCookies(request.headers.cookie)[SESSION_COOKIE]);
  if (!id) return null;
  const snapshot = sessionPersistence.read(id);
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
};
