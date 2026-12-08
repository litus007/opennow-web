import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { AuthSession } from "@shared/gfn";
import { sessionInternals } from "./sessionStore";
import type { WebAuthSessionSnapshot } from "./webAuth";

function snapshot(userId: string, tokenLength = 24): WebAuthSessionSnapshot {
  const auth: AuthSession = {
    provider: {
      idpId: "nvidia",
      code: "NVIDIA",
      displayName: "NVIDIA",
      streamingServiceUrl: "https://example.invalid/",
      priority: 0,
    },
    user: {
      userId,
      displayName: `Player ${userId}`,
      membershipTier: "FREE",
    },
    tokens: {
      accessToken: `access-${userId}`.padEnd(tokenLength, "x"),
      refreshToken: `refresh-${userId}`,
      expiresAt: Date.now() + 60_000,
    },
  };
  return { version: 1, auth, attempts: [], activeSessionIds: [`stream-${userId}`] };
}

const {
  signSessionId,
  verifySessionId,
  mintSessionId,
  createMemorySessionPersistence,
  createFileSessionPersistence,
  createRedisSessionPersistence,
} = sessionInternals;

/** Minimal Redis REST stand-in: enough of GET/SET/DEL to exercise the store. */
function fakeRedisEndpoint(): { data: Map<string, string>; commands: string[][]; fail: { value: boolean } } {
  const data = new Map<string, string>();
  const commands: string[][] = [];
  const fail = { value: false };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (fail.value) throw new Error("network down");
    const args = JSON.parse(String(init.body)) as string[];
    commands.push(args);
    const name = args[0];
    let result: unknown = null;
    if (name === "SET") {
      data.set(args[1]!, args[2]!);
      result = "OK";
    } else if (name === "GET") {
      result = data.get(args[1]!) ?? null;
    } else if (name === "DEL") {
      result = data.delete(args[1]!) ? 1 : 0;
    } else {
      throw new Error(`Unsupported command ${name}`);
    }
    return new Response(JSON.stringify({ result }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });
  return { data, commands, fail };
}

describe("signed session id", () => {
  it("round-trips a minted id and gives every visitor their own", () => {
    const ids = Array.from({ length: 500 }, () => mintSessionId());
    expect(new Set(ids).size).toBe(500);
    for (const id of ids) {
      expect(verifySessionId(signSessionId(id))).toBe(id);
    }
  });

  it("rejects an edited id, an edited signature and a legacy chunked cookie", () => {
    const id = mintSessionId();
    const signed = signSessionId(id);
    const [rawId, signature] = signed.split(".");

    expect(verifySessionId(`${rawId}b.${signature}`)).toBeNull();
    expect(verifySessionId(`${rawId}.${signature?.endsWith("A") ? "B" : "A"}${signature?.slice(1)}`)).toBeNull();
    expect(verifySessionId(rawId)).toBeNull();
    expect(verifySessionId("")).toBeNull();
    expect(verifySessionId(undefined)).toBeNull();
    // The old cookie carried the whole encrypted profile; it is never an id.
    expect(verifySessionId("opennow_state_0")).toBeNull();
  });
});

describe("server-side session store", () => {
  it("keeps the tokens out of the cookie, however large the profile is", async () => {
    const store = createMemorySessionPersistence();
    const id = mintSessionId();
    const profile = snapshot("bulky-user", 60_000);

    await store.write(id, profile);

    const cookie = signSessionId(id);
    expect(cookie.length).toBeLessThan(120);
    expect(cookie).not.toContain("access-bulky-user");
    expect(cookie).not.toContain("refresh-bulky-user");
    expect((await store.read(id))?.auth?.user.userId).toBe("bulky-user");
    expect((await store.read(id))?.activeSessionIds).toEqual(["stream-bulky-user"]);
  });

  it("isolates profiles and stream ownership across many visitors", async () => {
    const store = createMemorySessionPersistence();
    const ids: string[] = [];
    for (let index = 0; index < 200; index += 1) {
      const id = mintSessionId();
      ids.push(id);
      await store.write(id, snapshot(`user-${index}`));
    }

    for (const [index, id] of ids.entries()) {
      expect((await store.read(id))?.auth?.user.userId).toBe(`user-${index}`);
      expect((await store.read(id))?.activeSessionIds).toEqual([`stream-user-${index}`]);
    }
  });

  it("forgets a session once it expires", async () => {
    vi.useFakeTimers();
    try {
      const store = createMemorySessionPersistence();
      const id = mintSessionId();
      await store.write(id, snapshot("alice"));
      expect(await store.read(id)).not.toBeNull();

      vi.advanceTimersByTime(31 * 24 * 60 * 60 * 1000);
      expect(await store.read(id)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

function fakeResponse(): {
  response: Record<string, unknown>;
  cookies: Array<[string, string]>;
  cleared: string[];
} {
  const cookies: Array<[string, string]> = [];
  const cleared: string[] = [];
  const response: Record<string, unknown> = {
    locals: {},
    cookie: (name: string, value: string) => cookies.push([name, value]),
    clearCookie: (name: string) => cleared.push(name),
    writeHead: () => response,
  };
  return { response, cookies, cleared };
}

async function runMiddleware(
  middleware: ReturnType<typeof sessionInternals.createCookieSessionMiddleware>,
  cookie: string | undefined,
  response: Record<string, unknown>,
): Promise<void> {
  await (middleware as unknown as (
    request: unknown,
    response: unknown,
    next: () => void,
  ) => Promise<void>)({ headers: cookie ? { cookie } : {} }, response, () => {});
  (response.writeHead as () => unknown)(200, {});
  // Persistence writes are kicked off from the headers hook, not awaited.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("session middleware", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sets exactly one signed id cookie and stores nothing for anonymous probes", async () => {
    const store = createMemorySessionPersistence();
    const middleware = sessionInternals.createCookieSessionMiddleware(store);
    const { response, cookies } = fakeResponse();

    await runMiddleware(middleware, undefined, response);

    expect(cookies).toHaveLength(1);
    const [name, value] = cookies[0]!;
    expect(name).toBe("opennow_sid");
    const id = verifySessionId(value);
    expect(id).not.toBeNull();
    expect(value).not.toContain("=");
    expect(value.length).toBeLessThan(120);
    // Nothing worth keeping, so no record was created for the visitor.
    expect(await store.read(id!)).toBeNull();
  });

  it("serves the stored profile from an id cookie and keeps the same id", async () => {
    const store = createMemorySessionPersistence();
    const id = mintSessionId();
    await store.write(id, snapshot("alice"));
    const middleware = sessionInternals.createCookieSessionMiddleware(store);
    const { response, cookies } = fakeResponse();

    await runMiddleware(middleware, `opennow_sid=${signSessionId(id)}`, response);

    const locals = response.locals as { openNowSession?: { publicSession(): { user: { userId: string } } | null } };
    expect(locals.openNowSession?.publicSession()?.user.userId).toBe("alice");
    // A known id is never re-minted, so the visitor keeps their session.
    expect(cookies).toHaveLength(0);
  });

  it("drops the legacy cookie-carried session cookies", async () => {
    const store = createMemorySessionPersistence();
    const middleware = sessionInternals.createCookieSessionMiddleware(store);
    const { response, cleared } = fakeResponse();

    await runMiddleware(middleware, "opennow_state_0=abcd; opennow_state_1=efgh", response);

    expect(cleared).toEqual(["opennow_state_0", "opennow_state_1"]);
  });

  it("writes a changed profile back to the remote store after the response", async () => {
    fakeRedisEndpoint();
    const store = createRedisSessionPersistence({ url: "https://redis.example", token: "token" });
    const middleware = sessionInternals.createCookieSessionMiddleware(store);
    const id = mintSessionId();
    const { response, cookies } = fakeResponse();

    await runMiddleware(middleware, `opennow_sid=${signSessionId(id)}`, response);
    const locals = response.locals as {
      openNowSession?: { addActiveSession(sessionId: string): void };
    };
    locals.openNowSession?.addActiveSession("stream-remote");
    // The handler has already registered its headers hook, so run it again the
    // way Express does when the route finally answers.
    (response.writeHead as () => unknown)(200, {});
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(cookies).toHaveLength(0);
    expect((await store.read(id))?.activeSessionIds).toEqual(["stream-remote"]);
  });
});

describe("file-backed sessions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function temporaryDirectory(): string {
    return mkdtempSync(join(tmpdir(), "litsnow-session-"));
  }

  it("survives a restart because the state lives on disk, not in the browser", async () => {
    const directory = temporaryDirectory();
    const id = mintSessionId();

    await createFileSessionPersistence(directory).write(id, snapshot("alice"));

    // A second store instance is what a restarted server builds.
    const restarted = createFileSessionPersistence(directory);
    expect((await restarted.read(id))?.auth?.user.userId).toBe("alice");
    expect(readdirSync(directory)).toContain(`${id}.json`);
  });

  it("drops expired and unreadable records instead of failing a request", async () => {
    const directory = temporaryDirectory();
    const store = createFileSessionPersistence(directory);
    const expiredId = mintSessionId();
    const brokenId = mintSessionId();

    writeFileSync(
      join(directory, `${expiredId}.json`),
      JSON.stringify({ expiresAt: Date.now() - 1_000, snapshot: snapshot("gone") }),
    );
    writeFileSync(join(directory, `${brokenId}.json`), "{not json");

    expect(await store.read(expiredId)).toBeNull();
    expect(await store.read(brokenId)).toBeNull();
    expect(await store.read(mintSessionId())).toBeNull();
  });

  it("keeps serving sessions from memory when the directory is not writable", async () => {
    const directory = join(temporaryDirectory(), "nested", "\u0000invalid");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = createFileSessionPersistence(directory);
    const id = mintSessionId();

    await expect(store.write(id, snapshot("alice"))).resolves.toBeUndefined();
    expect((await store.read(id))?.auth?.user.userId).toBe("alice");
    expect(warn).toHaveBeenCalled();
  });
});

describe("redis-backed sessions", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps a sign-in through a deploy: a brand-new process reads it back", async () => {
    const endpoint = fakeRedisEndpoint();
    const id = mintSessionId();

    await createRedisSessionPersistence({ url: "https://redis.example/", token: "token" }).write(
      id,
      snapshot("alice"),
    );

    // Nothing from the first store is reused except the shared remote data.
    const restarted = createRedisSessionPersistence({ url: "https://redis.example", token: "token" });
    const stored = await restarted.read(id);

    expect(stored?.auth?.user.userId).toBe("alice");
    expect(stored?.activeSessionIds).toEqual(["stream-alice"]);
    expect(endpoint.commands.some((args) => args[0] === "SET" && args[3] === "EX")).toBe(true);
    expect(endpoint.commands.some((args) => args[0] === "GET")).toBe(true);
  });

  it("keeps the last profile in the process when the endpoint is unreachable", async () => {
    const endpoint = fakeRedisEndpoint();
    const store = createRedisSessionPersistence({ url: "https://redis.example", token: "token" });
    const id = mintSessionId();

    await store.write(id, snapshot("alice"));
    endpoint.fail.value = true;

    // The process still knows this visitor, so an outage does not sign them out.
    expect((await store.read(id))?.auth?.user.userId).toBe("alice");
    // A read for an id this process has never seen fails instead of guessing.
    await expect(store.read(mintSessionId())).rejects.toThrow();
  });

  it("removes the remote record on logout", async () => {
    const endpoint = fakeRedisEndpoint();
    const store = createRedisSessionPersistence({ url: "https://redis.example", token: "token" });
    const id = mintSessionId();

    await store.write(id, snapshot("alice"));
    await store.destroy(id);

    const restarted = createRedisSessionPersistence({ url: "https://redis.example", token: "token" });
    expect(await restarted.read(id)).toBeNull();
    expect(endpoint.commands.some((args) => args[0] === "DEL")).toBe(true);
  });

  it("uses the remote store only when both Redis variables are set", async () => {
    const previous = { ...process.env };
    try {
      process.env.LITSNOW_REDIS_REST_URL = "https://redis.example";
      delete process.env.LITSNOW_REDIS_REST_TOKEN;
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(sessionInternals.sessionPersistenceFromEnv().location.startsWith("redis")).toBe(false);
      expect(warn).toHaveBeenCalled();

      process.env.LITSNOW_REDIS_REST_TOKEN = "token";
      expect(sessionInternals.sessionPersistenceFromEnv().location).toContain("redis.example");
    } finally {
      process.env = previous;
    }
  });
});
