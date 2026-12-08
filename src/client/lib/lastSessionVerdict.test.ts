import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearLastSessionVerdict,
  LAST_SESSION_VERDICT_KEY,
  loadLastSessionVerdict,
  saveLastSessionVerdict,
} from "./lastSessionVerdict";
import type { SessionVerdict } from "./sessionVerdict";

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

const DAY = 24 * 60 * 60 * 1000;

function verdict(overrides: Partial<SessionVerdict> = {}): SessionVerdict {
  return {
    durationMs: 600_000,
    samples: 600,
    lossPercent: 0.4,
    lossPeakPercent: 3,
    jitterMs: 4,
    jitterPeakMs: 12,
    avgFps: 58,
    medianFps: 59,
    minFps: 42,
    rttMs: 38,
    rttPeakMs: 61,
    preflightPathRttMs: 30,
    routeWorseThanPreflight: false,
    resolution: "1920x1080",
    codec: "H264",
    issue: "stable",
    suggestion: null,
    ...overrides,
  };
}

describe("lastSessionVerdict", () => {
  it("round-trips the verdict", () => {
    saveLastSessionVerdict(verdict(), 1_000);
    const loaded = loadLastSessionVerdict(2_000);
    expect(loaded?.rttMs).toBe(38);
    expect(loaded?.issue).toBe("stable");
    expect(loaded?.routeWorseThanPreflight).toBe(false);
  });

  it("keeps a suggestion with the verdict", () => {
    saveLastSessionVerdict(
      verdict({
        issue: "loss",
        suggestion: { change: "bitrate", resolution: "1920x1080", fps: 60, maxBitrateMbps: 14 },
      }),
      1_000,
    );
    expect(loadLastSessionVerdict(1_000)?.suggestion).toMatchObject({ change: "bitrate", maxBitrateMbps: 14 });
  });

  it("drops a verdict older than a day", () => {
    saveLastSessionVerdict(verdict(), 1_000);
    expect(loadLastSessionVerdict(1_000 + DAY)).not.toBeNull();
    expect(loadLastSessionVerdict(1_000 + DAY + 1)).toBeNull();
  });

  it("ignores broken, foreign or incomplete entries", () => {
    store.set(LAST_SESSION_VERDICT_KEY, "{oops");
    expect(loadLastSessionVerdict(1_000)).toBeNull();

    store.set(LAST_SESSION_VERDICT_KEY, JSON.stringify({ version: 2, savedAt: 1_000, verdict: verdict() }));
    expect(loadLastSessionVerdict(1_000)).toBeNull();

    const { rttMs: _rtt, ...withoutRtt } = verdict();
    store.set(
      LAST_SESSION_VERDICT_KEY,
      JSON.stringify({ version: 1, savedAt: 1_000, verdict: withoutRtt }),
    );
    expect(loadLastSessionVerdict(1_000)).toBeNull();
  });

  it("clears the stored verdict", () => {
    saveLastSessionVerdict(verdict(), 1_000);
    clearLastSessionVerdict();
    expect(store.has(LAST_SESSION_VERDICT_KEY)).toBe(false);
  });

  it("does not throw when storage refuses to write", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    });
    expect(() => saveLastSessionVerdict(verdict())).not.toThrow();
    expect(loadLastSessionVerdict()).toBeNull();
    expect(() => clearLastSessionVerdict()).not.toThrow();
  });
});
