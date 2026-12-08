import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fastestRegion,
  loadStoredRegionNvidiaLatency,
  REGION_NVIDIA_LATENCY_STORAGE_KEY,
  saveStoredRegionNvidiaLatency,
  sortByLatency,
  type RegionNvidiaLatency,
} from "./regionLatency";

function region(url: string, rttMs: number | null): RegionNvidiaLatency {
  return { url, rttMs, host: null };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sortByLatency", () => {
  it("puts measured regions first, fastest first", () => {
    const sorted = sortByLatency([region("c", 50), region("a", 20), region("b", 35)]);
    expect(sorted.map((entry) => entry.url)).toEqual(["a", "b", "c"]);
  });

  it("keeps unmeasured regions at the end in their original order", () => {
    const sorted = sortByLatency([
      region("unknown-1", null),
      region("fast", 12),
      region("unknown-2", null),
      region("slow", 90),
    ]);
    expect(sorted.map((entry) => entry.url)).toEqual(["fast", "slow", "unknown-1", "unknown-2"]);
  });
});

describe("fastestRegion", () => {
  it("picks the lowest measured value", () => {
    expect(fastestRegion([region("a", 40), region("b", 18)])?.url).toBe("b");
  });

  it("returns nothing when no region could be measured", () => {
    expect(fastestRegion([])).toBeNull();
    expect(fastestRegion([region("a", null), region("b", null)])).toBeNull();
  });
});

describe("stored region latency", () => {
  it("round-trips measured and failed regions through session storage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
      },
    });

    saveStoredRegionNvidiaLatency(new Map([["https://a/", 22], ["https://b/", null]]));
    expect(store.has(REGION_NVIDIA_LATENCY_STORAGE_KEY)).toBe(true);

    const restored = loadStoredRegionNvidiaLatency();
    expect(restored.get("https://a/")).toBe(22);
    expect(restored.get("https://b/")).toBeNull();
  });

  it("survives a corrupt or missing entry", () => {
    const store = new Map<string, string>([[REGION_NVIDIA_LATENCY_STORAGE_KEY, "{oops"]]);
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: () => {},
      },
    });
    expect(loadStoredRegionNvidiaLatency().size).toBe(0);
  });
});
