/**
 * Server-side latency probe towards NVIDIA's streaming edge.
 *
 * The browser only knows its own hop to us; the streaming path also includes
 * our server → NVIDIA. This route times the same endpoint the client uses to
 * discover regions, so the sum of both hops approximates the real route.
 */

import { buildGfnLcarsHeaders } from "./gfn/clientHeaders";

const DEFAULT_BASE_URL = "https://prod.cloudmatchbeta.nvidiagrid.net/";
const SAMPLES = 3;
const SAMPLE_TIMEOUT_MS = 4_000;

export interface NvidiaLatencyResult {
  /** Host that was probed, e.g. prod.cloudmatchbeta.nvidiagrid.net. */
  host: string | null;
  /** Median round-trip in ms, or null when every sample failed. */
  rttMs: number | null;
  samples: number;
}

export interface MeasureNvidiaLatencyOptions {
  /**
   * When a region was given but is not a host we are allowed to probe, report
   * nothing instead of quietly timing the default server. Region comparison
   * depends on that honesty.
   */
  allowDefaultFallback?: boolean;
}

async function probe(url: string, headers: Record<string, string>): Promise<number | null> {
  const started = performance.now();
  try {
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(SAMPLE_TIMEOUT_MS),
    } as RequestInit);
    await response.arrayBuffer();
    if (!response.ok) return null;
    return performance.now() - started;
  } catch {
    return null;
  }
}

function normalizeBaseUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    // Only ever probe NVIDIA's own streaming network.
    if (!/(^|\.)nvidiagrid\.net$/i.test(url.hostname)) return null;
    return `${url.origin}/`;
  } catch {
    return null;
  }
}

export async function measureNvidiaLatency(
  regionUrl?: string,
  options: MeasureNvidiaLatencyOptions = {},
): Promise<NvidiaLatencyResult> {
  const normalized = normalizeBaseUrl(regionUrl);
  if (!normalized && regionUrl && options.allowDefaultFallback === false) {
    return { host: null, rttMs: null, samples: 0 };
  }
  const base = normalized ?? DEFAULT_BASE_URL;
  const host = new URL(base).hostname;
  const headers = buildGfnLcarsHeaders({
    token: undefined,
    clientType: "BROWSER",
    clientStreamer: "WEBRTC",
  });
  const url = `${base}v2/serverInfo`;

  // The first request pays DNS and the TLS handshake; the rest reuse the
  // connection, so timing it would report the handshake, not the path.
  await probe(url, headers);

  const samples: number[] = [];
  for (let index = 0; index < SAMPLES; index += 1) {
    const elapsed = await probe(url, headers);
    if (elapsed !== null) samples.push(elapsed);
  }

  if (samples.length === 0) return { host, rttMs: null, samples: 0 };
  samples.sort((left, right) => left - right);
  return {
    host,
    rttMs: Math.round(samples[Math.floor(samples.length / 2)]),
    samples: samples.length,
  };
}
