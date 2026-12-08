import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "@shared/gfn";

import {
  clearPendingQueueSession,
  loadPendingQueueSession,
  PENDING_QUEUE_LOCALSTORAGE_KEY,
  PENDING_QUEUE_MAX_AGE_MS,
  savePendingQueueSession,
} from "./pendingQueueSession";

let store: Map<string, string>;

beforeEach(() => {
  store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function session(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return {
    sessionId: "session-1",
    status: 1,
    serverIp: "203.0.113.10",
    zone: "prod",
    streamingBaseUrl: "https://prod.cloudmatchbeta.nvidiagrid.net/",
    clientId: "client-1",
    deviceId: "device-1",
    queuePosition: 42,
    appId: "12345",
    ...overrides,
  } as unknown as SessionInfo;
}

describe("pendingQueueSession", () => {
  it("round-trips a queued session with its game", () => {
    const saved = savePendingQueueSession(
      { session: session(), gameId: "game-1", gameTitle: "Cyberpunk 2077" },
      5_000,
    );

    expect(saved.savedAt).toBe(5_000);
    const loaded = loadPendingQueueSession(6_000);
    expect(loaded).toMatchObject({
      savedAt: 5_000,
      gameId: "game-1",
      gameTitle: "Cyberpunk 2077",
    });
    expect(loaded?.session.sessionId).toBe("session-1");
    expect(loaded?.session.queuePosition).toBe(42);
  });

  it("expires a queue slot that is too old", () => {
    const saved = savePendingQueueSession(
      { session: session(), gameId: "game-1", gameTitle: "Cyberpunk 2077" },
      5_000,
    );

    expect(loadPendingQueueSession(saved.savedAt + PENDING_QUEUE_MAX_AGE_MS)).not.toBeNull();
    expect(loadPendingQueueSession(saved.savedAt + PENDING_QUEUE_MAX_AGE_MS + 1)).toBeNull();
  });

  it("ignores a session that is no longer waiting", () => {
    savePendingQueueSession({ session: session({ status: 2 }), gameId: null, gameTitle: "" }, 5_000);
    expect(loadPendingQueueSession(5_500)).toBeNull();
  });

  it("treats broken or partial storage as nothing to resume", () => {
    store.set(PENDING_QUEUE_LOCALSTORAGE_KEY, "{not json");
    expect(loadPendingQueueSession(5_000)).toBeNull();

    store.set(PENDING_QUEUE_LOCALSTORAGE_KEY, JSON.stringify({ version: 1, savedAt: 5_000 }));
    expect(loadPendingQueueSession(5_000)).toBeNull();

    store.set(
      PENDING_QUEUE_LOCALSTORAGE_KEY,
      JSON.stringify({ version: 2, savedAt: 5_000, session: session(), gameId: null, gameTitle: "" }),
    );
    expect(loadPendingQueueSession(5_000)).toBeNull();
  });

  it("keeps working when the game could not be identified", () => {
    savePendingQueueSession({ session: session(), gameId: null, gameTitle: "" }, 5_000);
    const loaded = loadPendingQueueSession(5_000);
    expect(loaded?.gameId).toBeNull();
    expect(loaded?.gameTitle).toBe("");
    expect(loaded?.session.sessionId).toBe("session-1");
  });

  it("clears the stored entry", () => {
    savePendingQueueSession({ session: session(), gameId: "game-1", gameTitle: "Game" }, 5_000);
    clearPendingQueueSession();
    expect(store.has(PENDING_QUEUE_LOCALSTORAGE_KEY)).toBe(false);
    expect(loadPendingQueueSession(5_000)).toBeNull();
  });

  it("does not throw when storage refuses to write", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    });
    expect(() => savePendingQueueSession({ session: session(), gameId: null, gameTitle: "" })).not.toThrow();
    expect(() => clearPendingQueueSession()).not.toThrow();
  });
});
