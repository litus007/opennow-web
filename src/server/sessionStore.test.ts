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
} = sessionInternals;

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
  it("keeps the tokens out of the cookie, however large the profile is", () => {
    const store = createMemorySessionPersistence();
    const id = mintSessionId();
    const profile = snapshot("bulky-user", 60_000);

    store.write(id, profile);

    const cookie = signSessionId(id);
    expect(cookie.length).toBeLessThan(120);
    expect(cookie).not.toContain("access-bulky-user");
    expect(cookie).not.toContain("refresh-bulky-user");
    expect(store.read(id)?.auth?.user.userId).toBe("bulky-user");
    expect(store.read(id)?.activeSessionIds).toEqual(["stream-bulky-user"]);
  });

  it("isolates profiles and stream ownership across many visitors", () => {
    const store = createMemorySessionPersistence();
    const ids = Array.from({ length: 200 }, (_, index) => {
      const id = mintSessionId();
      store.write(id, snapshot(`user-${index}`));
      return id;
    });

    ids.forEach((id, index) => {
      expect(store.read(id)?.auth?.user.userId).toBe(`user-${index}`);
      expect(store.read(id)?.activeSessionIds).toEqual([`stream-user-${index}`]);
    });
  });

  it("forgets a session once it expires", () => {
    vi.useFakeTimers();
    try {
      const store = createMemorySessionPersistence();
      const id = mintSessionId();
      store.write(id, snapshot("alice"));
      expect(store.read(id)).not.toBeNull();

      vi.advanceTimersByTime(31 * 24 * 60 * 60 * 1000);
      expect(store.read(id)).toBeNull();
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

function runMiddleware(
  middleware: ReturnType<typeof sessionInternals.createCookieSessionMiddleware>,
  cookie: string | undefined,
  response: Record<string, unknown>,
): void {
  middleware({ headers: cookie ? { cookie } : {} } as never, response as never, (() => {}) as never);
  (response.writeHead as () => unknown)(200, {});
}

describe("session middleware", () => {
  it("sets exactly one signed id cookie and stores nothing for anonymous probes", () => {
    const store = createMemorySessionPersistence();
    const middleware = sessionInternals.createCookieSessionMiddleware(store);
    const { response, cookies } = fakeResponse();

    runMiddleware(middleware, undefined, response);

    expect(cookies).toHaveLength(1);
    const [name, value] = cookies[0]!;
    expect(name).toBe("opennow_sid");
    expect(verifySessionId(value)).not.toBeNull();
    expect(value).not.toContain("=");
    expect(value.length).toBeLessThan(120);
    // Nothing worth keeping, so no record was created for the visitor.
    expect(store.read(verifySessionId(value)!)).toBeNull();
  });

  it("serves the stored profile from an id cookie and keeps the same id", () => {
    const store = createMemorySessionPersistence();
    const id = mintSessionId();
    store.write(id, snapshot("alice"));
    const middleware = sessionInternals.createCookieSessionMiddleware(store);
    const { response, cookies } = fakeResponse();

    runMiddleware(middleware, `opennow_sid=${signSessionId(id)}`, response);

    const locals = response.locals as { openNowSession?: { publicSession(): { user: { userId: string } } | null } };
    expect(locals.openNowSession?.publicSession()?.user.userId).toBe("alice");
    // A known id is never re-minted, so the visitor keeps their session.
    expect(cookies).toHaveLength(0);
  });

  it("drops the legacy cookie-carried session cookies", () => {
    const store = createMemorySessionPersistence();
    const middleware = sessionInternals.createCookieSessionMiddleware(store);
    const { response, cleared } = fakeResponse();

    runMiddleware(middleware, "opennow_state_0=abcd; opennow_state_1=efgh", response);

    expect(cleared).toEqual(["opennow_state_0", "opennow_state_1"]);
  });
});

describe("file-backed sessions", () => {
  const directories: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    directories.length = 0;
  });

  function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "litsnow-session-"));
    directories.push(directory);
    return directory;
  }

  it("survives a restart because the state lives on disk, not in the browser", () => {
    const directory = temporaryDirectory();
    const id = mintSessionId();

    createFileSessionPersistence(directory).write(id, snapshot("alice"));

    // A second store instance is what a restarted server builds.
    const restarted = createFileSessionPersistence(directory);
    expect(restarted.read(id)?.auth?.user.userId).toBe("alice");
    expect(readdirSync(directory)).toContain(`${id}.json`);
  });

  it("drops expired and unreadable records instead of failing a request", () => {
    const directory = temporaryDirectory();
    const store = createFileSessionPersistence(directory);
    const expiredId = mintSessionId();
    const brokenId = mintSessionId();

    writeFileSync(
      join(directory, `${expiredId}.json`),
      JSON.stringify({ expiresAt: Date.now() - 1_000, snapshot: snapshot("gone") }),
    );
    writeFileSync(join(directory, `${brokenId}.json`), "{not json");

    expect(store.read(expiredId)).toBeNull();
    expect(store.read(brokenId)).toBeNull();
    expect(store.read(mintSessionId())).toBeNull();
  });

  it("keeps serving sessions from memory when the directory is not writable", () => {
    const directory = join(temporaryDirectory(), "nested", "\u0000invalid");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = createFileSessionPersistence(directory);
    const id = mintSessionId();

    expect(() => store.write(id, snapshot("alice"))).not.toThrow();
    expect(store.read(id)?.auth?.user.userId).toBe("alice");
    expect(warn).toHaveBeenCalled();
  });
});
