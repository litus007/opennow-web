import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamRegion } from "@shared/gfn";

import {
  fastestRegion,
  loadStoredRegionLatencyScope,
  loadStoredRegionNvidiaLatency,
  measureRegionNvidiaLatencies,
  REGION_NVIDIA_LATENCY_STORAGE_KEY,
  REGION_NVIDIA_SCOPE_STORAGE_KEY,
  saveStoredRegionLatencyScope,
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

describe("measureRegionNvidiaLatencies", () => {
  function regions(count: number): StreamRegion[] {
    return Array.from({ length: count }, (_, index) => ({
      url: `https://region-${index}.nvidiagrid.net/`,
      name: `Region ${index}`,
    })) as unknown as StreamRegion[];
  }

  it("reports how much of the list it actually measured when the cap cuts it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ host: "edge.nvidiagrid.net", rttMs: 20 }), { status: 200 })),
    );

    const run = await measureRegionNvidiaLatencies(regions(5), { limit: 2 });

    expect(run.results).toHaveLength(2);
    expect(run.measured).toBe(2);
    expect(run.total).toBe(5);
    expect(run.truncated).toBe(true);
    expect(run.scope).toEqual({ measured: 2, total: 5, truncated: true });
  });

  it("does not claim a truncated sweep when every region fit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ host: "edge.nvidiagrid.net", rttMs: 20 }), { status: 200 })),
    );

    const run = await measureRegionNvidiaLatencies(regions(3));

    expect(run.truncated).toBe(false);
    expect(run.scope).toEqual({ measured: 3, total: 3, truncated: false });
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

  it("remembers whether the stored sweep covered every region", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, value);
        },
      },
    });

    saveStoredRegionLatencyScope({ measured: 24, total: 40, truncated: true });
    expect(store.has(REGION_NVIDIA_SCOPE_STORAGE_KEY)).toBe(true);
    expect(loadStoredRegionLatencyScope()).toEqual({ measured: 24, total: 40, truncated: true });

    store.set(REGION_NVIDIA_SCOPE_STORAGE_KEY, "{oops");
    expect(loadStoredRegionLatencyScope()).toBeNull();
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
