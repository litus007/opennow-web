/**
 * Region comparison for the web client.
 *
 * The browser can only time its own hop to a region, but the streaming path
 * also includes our server → NVIDIA. That second hop is invisible from the
 * browser and is exactly where a far-away server hurts, so it is measured by
 * the app server (one probe per region) and shown next to the browser ping.
 */

import type { StreamRegion } from "@shared/gfn";

export const REGION_NVIDIA_LATENCY_STORAGE_KEY = "opennow.region-nvidia-latency.v1";
export const REGION_NVIDIA_SCOPE_STORAGE_KEY = "opennow.region-nvidia-scope.v1";
/**
 * Two regions at a time: every region costs the app server four probes towards
 * NVIDIA, so a wide fan-out would both take longer and hammer the edge.
 */
export const REGION_LATENCY_CONCURRENCY = 2;
/** Never measure more than this in one run (a long region list would drag on). */
export const REGION_LATENCY_MAX_REGIONS = 24;

export interface RegionNvidiaLatency {
  url: string;
  /** Server → NVIDIA median, or null when that host could not be measured. */
  rttMs: number | null;
  host: string | null;
}

/** How much of the region list a run actually covered. */
export interface RegionNvidiaScope {
  measured: number;
  total: number;
  /** True when the cap left regions unmeasured: the best is only best of those. */
  truncated: boolean;
}

export interface RegionNvidiaLatencyRun {
  results: RegionNvidiaLatency[];
  measured: number;
  total: number;
  truncated: boolean;
  scope: RegionNvidiaScope;
}

async function measureOne(region: StreamRegion): Promise<RegionNvidiaLatency> {
  try {
    const response = await fetch(`/api/preflight/nvidia?region=${encodeURIComponent(region.url)}`, {
      cache: "no-store",
    });
    if (!response.ok) return { url: region.url, rttMs: null, host: null };
    const payload = await response.json() as { host?: string | null; rttMs?: number | null };
    return {
      url: region.url,
      rttMs: typeof payload.rttMs === "number" ? payload.rttMs : null,
      host: typeof payload.host === "string" ? payload.host : null,
    };
  } catch {
    return { url: region.url, rttMs: null, host: null };
  }
}

/**
 * The cap must not throw away the regions closest to the player, so the browser
 * ping decides who gets measured first. Unpinged regions keep their catalogue
 * order and come after the measured ones.
 */
export function orderRegionsForMeasurement(
  regions: StreamRegion[],
  browserPingByUrl?: Map<string, number | null> | null,
): StreamRegion[] {
  if (!browserPingByUrl || browserPingByUrl.size === 0) return [...regions];

  return regions
    .map((region, index) => ({
      region,
      index,
      pingMs: browserPingByUrl.get(region.url) ?? null,
    }))
    .sort((left, right) => {
      if (left.pingMs === null && right.pingMs === null) return left.index - right.index;
      if (left.pingMs === null) return 1;
      if (right.pingMs === null) return -1;
      return left.pingMs - right.pingMs;
    })
    .map((entry) => entry.region);
}

export async function measureRegionNvidiaLatencies(
  regions: StreamRegion[],
  options: {
    onResult?: (result: RegionNvidiaLatency) => void;
    limit?: number;
    /** Browser ping per region URL, used to measure the closest regions first. */
    browserPingByUrl?: Map<string, number | null> | null;
  } = {},
): Promise<RegionNvidiaLatencyRun> {
  const limit = Math.max(1, Math.min(options.limit ?? REGION_LATENCY_MAX_REGIONS, REGION_LATENCY_MAX_REGIONS));
  const targets = orderRegionsForMeasurement(regions, options.browserPingByUrl).slice(0, limit);
  const results = new Array<RegionNvidiaLatency>(targets.length);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < targets.length) {
      const index = nextIndex;
      nextIndex += 1;
      const result = await measureOne(targets[index]!);
      results[index] = result;
      options.onResult?.(result);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(REGION_LATENCY_CONCURRENCY, targets.length) }, () => worker()),
  );

  const measured = results.length;
  const total = regions.length;
  return {
    results,
    measured,
    total,
    truncated: total > measured,
    scope: { measured, total, truncated: total > measured },
  };
}

function storeScope(scope: RegionNvidiaScope): void {
  try {
    window.sessionStorage.setItem(REGION_NVIDIA_SCOPE_STORAGE_KEY, JSON.stringify(scope));
  } catch {
    // Session storage can be unavailable; the scope then lives in memory only.
  }
}

/** Measured regions first, fastest first; unmeasured ones keep their order. */
export function sortByLatency(results: RegionNvidiaLatency[]): RegionNvidiaLatency[] {
  return [...results].sort((left, right) => {
    if (left.rttMs === null && right.rttMs === null) return 0;
    if (left.rttMs === null) return 1;
    if (right.rttMs === null) return -1;
    return left.rttMs - right.rttMs;
  });
}

export function fastestRegion(results: RegionNvidiaLatency[]): RegionNvidiaLatency | null {
  const [best] = sortByLatency(results);
  return best && best.rttMs !== null ? best : null;
}

export interface TotalPathRegion {
  url: string;
  browserPingMs: number;
  serverNvidiaMs: number;
  totalMs: number;
}

/**
 * The region that gives the shortest whole path: the browser's own hop plus our
 * server's hop to NVIDIA. Comparing only one half can pick a region that the
 * other half makes slow.
 */
export function bestTotalPath(
  regions: StreamRegion[],
  browserPingByUrl: Map<string, number | null>,
  serverNvidiaByUrl: Map<string, number | null>,
): TotalPathRegion | null {
  let best: TotalPathRegion | null = null;
  for (const region of regions) {
    const browserPingMs = browserPingByUrl.get(region.url);
    const serverNvidiaMs = serverNvidiaByUrl.get(region.url);
    if (typeof browserPingMs !== "number" || typeof serverNvidiaMs !== "number") continue;
    const totalMs = browserPingMs + serverNvidiaMs;
    if (!best || totalMs < best.totalMs) {
      best = { url: region.url, browserPingMs, serverNvidiaMs, totalMs };
    }
  }
  return best;
}

export function loadStoredRegionNvidiaLatency(): Map<string, number | null> {
  try {
    const raw = window.sessionStorage.getItem(REGION_NVIDIA_LATENCY_STORAGE_KEY);
    if (!raw) return new Map();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Map();
    const map = new Map<string, number | null>();
    for (const entry of parsed as Array<{ url?: unknown; rttMs?: unknown }>) {
      if (typeof entry?.url !== "string") continue;
      map.set(entry.url, typeof entry.rttMs === "number" ? entry.rttMs : null);
    }
    return map;
  } catch {
    return new Map();
  }
}

export function saveStoredRegionNvidiaLatency(values: Map<string, number | null>): void {
  try {
    const entries = [...values.entries()].map(([url, rttMs]) => ({ url, rttMs }));
    window.sessionStorage.setItem(REGION_NVIDIA_LATENCY_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Session storage can be unavailable; the values then live in memory only.
  }
}

export function saveStoredRegionLatencyScope(scope: RegionNvidiaScope): void {
  storeScope(scope);
}

export function loadStoredRegionLatencyScope(): RegionNvidiaScope | null {
  try {
    const raw = window.sessionStorage.getItem(REGION_NVIDIA_SCOPE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RegionNvidiaScope> | null;
    if (!parsed || typeof parsed.measured !== "number" || typeof parsed.total !== "number") {
      return null;
    }
    return {
      measured: parsed.measured,
      total: parsed.total,
      truncated: parsed.total > parsed.measured,
    };
  } catch {
    return null;
  }
}
