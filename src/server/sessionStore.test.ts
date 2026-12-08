import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { AuthSession } from "@shared/gfn";
import { cookieSessionInternals } from "./sessionStore";
import { WebAuthSession, type WebAuthSessionSnapshot } from "./webAuth";

function snapshot(userId: string): WebAuthSessionSnapshot {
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
      accessToken: `access-${userId}`,
      refreshToken: `refresh-${userId}`,
      expiresAt: Date.now() + 60_000,
    },
  };
  return { version: 1, auth, attempts: [], activeSessionIds: [`stream-${userId}`] };
}

describe("encrypted cookie sessions", () => {
  it("isolates profiles and stream ownership across many visitors", () => {
    const encrypted = Array.from({ length: 500 }, (_, index) =>
      cookieSessionInternals.encrypt(snapshot(`user-${index}`)),
    );
    expect(new Set(encrypted).size).toBe(500);

    for (let index = 0; index < encrypted.length; index += 1) {
      const restored = cookieSessionInternals.decrypt(encrypted[index]);
      expect(restored?.auth?.user.userId).toBe(`user-${index}`);
      expect(restored?.activeSessionIds).toEqual([`stream-user-${index}`]);
    }
  });

  it("rejects a modified cookie instead of accepting forged profile state", () => {
    const encrypted = cookieSessionInternals.encrypt(snapshot("alice"));
    const replacement = encrypted.endsWith("A") ? "B" : "A";
    const tampered = `${encrypted.slice(0, -1)}${replacement}`;
    expect(cookieSessionInternals.decrypt(tampered)).toBeNull();
  });

  it("uses a fresh nonce when encrypting identical profiles", () => {
    const state = snapshot("same-user");
    expect(cookieSessionInternals.encrypt(state)).not.toBe(cookieSessionInternals.encrypt(state));
  });
});

function fakeResponse(): { response: Response; cookies: Array<[string, string]> } {
  const cookies: Array<[string, string]> = [];
  const response = {
    cookie: (name: string, value: string) => {
      cookies.push([name, value]);
    },
    clearCookie: (name: string) => {
      cookies.push([name, ""]);
    },
  } as unknown as Response;
  return { response, cookies };
}

function joinedCookies(cookies: Array<[string, string]>): string {
  return cookies
    .filter(([, value]) => value)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, value]) => value)
    .join("");
}

function noisy(length: number): string {
  return randomBytes(length).toString("base64url");
}

/** A profile big enough that the encrypted cookie would need too many chunks. */
function bulkySnapshot(kind: "attempts" | "auth"): WebAuthSessionSnapshot {
  const base = snapshot("bulky-user");
  if (kind === "attempts") {
    return {
      ...base,
      attempts: Array.from({ length: 6 }, (_, index) => [
        `attempt-${index}`,
        {
          provider: base.auth!.provider,
          deviceCode: noisy(3_000),
          expiresAt: Date.now() + 60_000,
        },
      ]),
    } as WebAuthSessionSnapshot;
  }
  return {
    ...base,
    auth: { ...base.auth!, tokens: { ...base.auth!.tokens, accessToken: noisy(60_000) } },
  };
}

describe("cookie size guard", () => {
  it("trims pending login attempts instead of failing the request", () => {
    const session = WebAuthSession.fromSnapshot(bulkySnapshot("attempts"));
    session.addActiveSession("stream-bulky");
    const { response, cookies } = fakeResponse();

    expect(() => cookieSessionInternals.persist(response, session)).not.toThrow();

    const restored = cookieSessionInternals.decrypt(joinedCookies(cookies));
    expect(restored?.auth?.user.userId).toBe("bulky-user");
    expect(restored?.attempts).toHaveLength(0);
    // Stream ownership is kept when only the attempts had to go.
    expect(restored?.activeSessionIds).toContain("stream-bulky");
  });

  it("keeps the previous cookie rather than failing when even the login is oversized", () => {
    const session = WebAuthSession.fromSnapshot(bulkySnapshot("auth"));
    session.addActiveSession("stream-bulky");
    const { response, cookies } = fakeResponse();

    expect(() => cookieSessionInternals.persist(response, session)).not.toThrow();
    expect(cookies.filter(([, value]) => value)).toHaveLength(0);
  });
});
