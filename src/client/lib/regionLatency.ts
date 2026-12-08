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
const CONCURRENCY = 3;

export interface RegionNvidiaLatency {
  url: string;
  /** Server → NVIDIA median, or null when that host could not be measured. */
  rttMs: number | null;
  host: string | null;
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

export async function measureRegionNvidiaLatencies(
  regions: StreamRegion[],
  options: { onResult?: (result: RegionNvidiaLatency) => void } = {},
): Promise<RegionNvidiaLatency[]> {
  const results = new Array<RegionNvidiaLatency>(regions.length);
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < regions.length) {
      const index = nextIndex;
      nextIndex += 1;
      const result = await measureOne(regions[index]!);
      results[index] = result;
      options.onResult?.(result);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, regions.length) }, () => worker()),
  );

  return results;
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
