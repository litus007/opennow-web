/**
 * Pre-flight for streaming: a quick round-trip and download measurement from
 * the browser to our own server, plus the server's own latency towards NVIDIA,
 * turned into a recommended stream profile.
 *
 * The browser can only time its hop to us, so the server measures the second
 * half of the path and we apply the profile to the sum of both.
 */

export type PreflightProfileId = "high" | "balanced" | "light" | "minimal";

export interface PreflightProfile {
  id: PreflightProfileId;
  resolution: string;
  fps: number;
  maxBitrateMbps: number;
}

export interface PreflightResult {
  /** Browser → our server, median of a few samples. */
  rttMs: number | null;
  /** Our server → NVIDIA, median of a few samples. */
  nvidiaRttMs: number | null;
  /** NVIDIA host the server probed, when known. */
  nvidiaHost: string | null;
  /** rttMs + nvidiaRttMs when both parts are known. */
  pathRttMs: number | null;
  downMbps: number | null;
  profile: PreflightProfile;
}

const RTT_SAMPLES = 4;
const BANDWIDTH_ROUNDS = 2;
const FALLBACK_PAYLOAD = "/litsnow-mark-maskable-512.png";

export const PREFLIGHT_PROFILES: Record<PreflightProfileId, PreflightProfile> = {
  high: { id: "high", resolution: "1920x1080", fps: 60, maxBitrateMbps: 35 },
  balanced: { id: "balanced", resolution: "1920x1080", fps: 60, maxBitrateMbps: 20 },
  light: { id: "light", resolution: "1280x720", fps: 60, maxBitrateMbps: 12 },
  minimal: { id: "minimal", resolution: "1280x720", fps: 30, maxBitrateMbps: 6 },
};

async function measureRtt(): Promise<number | null> {
  const samples: number[] = [];
  for (let index = 0; index < RTT_SAMPLES; index += 1) {
    const started = performance.now();
    try {
      const response = await fetch(`/api/health?rtt=${index}-${Date.now()}`, { cache: "no-store" });
      if (!response.ok) continue;
      await response.text();
      samples.push(performance.now() - started);
    } catch {
      // A failed sample just does not count.
    }
  }
  if (samples.length === 0) return null;
  samples.sort((left, right) => left - right);
  return Math.round(samples[Math.floor(samples.length / 2)]);
}

async function measureNvidiaRtt(regionUrl?: string): Promise<{ rttMs: number | null; host: string | null }> {
  const query = regionUrl ? `?region=${encodeURIComponent(regionUrl)}` : "";
  try {
    const response = await fetch(`/api/preflight/nvidia${query}`, { cache: "no-store" });
    if (!response.ok) return { rttMs: null, host: null };
    const payload = await response.json() as { host?: string; rttMs?: number | null };
    return {
      rttMs: typeof payload.rttMs === "number" ? payload.rttMs : null,
      host: typeof payload.host === "string" ? payload.host : null,
    };
  } catch {
    return { rttMs: null, host: null };
  }
}

function payloadUrl(): string {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]');
  if (script) {
    try {
      return new URL(script.src, window.location.href).pathname;
    } catch {
      // Fall through to the icon.
    }
  }
  return FALLBACK_PAYLOAD;
}

async function measureDownload(url: string): Promise<number | null> {
  const started = performance.now();
  try {
    const response = await fetch(`${url}?bw=${Date.now()}`, { cache: "no-store" });
    if (!response.ok) return null;
    const body = await response.arrayBuffer();
    const seconds = (performance.now() - started) / 1000;
    if (seconds <= 0 || body.byteLength === 0) return null;
    return (body.byteLength * 8) / seconds / 1_000_000;
  } catch {
    return null;
  }
}

async function measureBandwidth(): Promise<number | null> {
  const url = payloadUrl();
  const samples: number[] = [];
  for (let round = 0; round < BANDWIDTH_ROUNDS; round += 1) {
    const mbps = await measureDownload(url);
    if (mbps !== null) samples.push(mbps);
  }
  if (samples.length === 0) return null;
  // The best sample is the least disturbed by start-up costs.
  return Math.round(Math.max(...samples) * 10) / 10;
}

interface ProfileLimit {
  id: PreflightProfileId;
  maxRttMs: number;
  minMbps: number;
}

/**
 * Total path latency (browser → us + us → NVIDIA) above which the launch hint
 * is worth showing at all. It is a plain latency threshold: the hint does not
 * judge the settings, it only says how slow the path is.
 */
export const LAUNCH_WARNING_PATH_RTT_MS = 90;

export function shouldWarnAboutLatency(pathRttMs: number | null, dismissed: boolean): boolean {
  return !dismissed && pathRttMs !== null && Number.isFinite(pathRttMs) && pathRttMs >= LAUNCH_WARNING_PATH_RTT_MS;
}

const PROFILE_LIMITS: ProfileLimit[] = [
  { id: "high", maxRttMs: 45, minMbps: 40 },
  { id: "balanced", maxRttMs: 80, minMbps: 15 },
  { id: "light", maxRttMs: 130, minMbps: 8 },
  { id: "minimal", maxRttMs: Number.POSITIVE_INFINITY, minMbps: 0 },
];

const PROFILE_RANK: Record<PreflightProfileId, number> = {
  high: 0,
  balanced: 1,
  light: 2,
  minimal: 3,
};

/** True when `candidate` is a lower profile than `current`. */
export function isLowerProfile(candidate: PreflightProfileId, current: PreflightProfileId): boolean {
  return PROFILE_RANK[candidate] > PROFILE_RANK[current];
}

/**
 * The best profile the round trip allows, ignoring bandwidth. Useful before a
 * launch, when only latency has been measured.
 */
export function profileIdForLatency(rttMs: number | null): PreflightProfileId {
  const rtt = rttMs ?? Number.POSITIVE_INFINITY;
  return (PROFILE_LIMITS.find((limit) => rtt <= limit.maxRttMs) ?? PROFILE_LIMITS[PROFILE_LIMITS.length - 1]!).id;
}

/**
 * Picks a profile from the full round trip when both hops are known, and from
 * the browser hop alone when the server could not reach NVIDIA.
 */
export function recommendProfile(rttMs: number | null, downMbps: number | null): PreflightProfile {
  const rtt = rttMs ?? Number.POSITIVE_INFINITY;
  const bandwidth = downMbps ?? 0;
  const limit = PROFILE_LIMITS.find(
    (entry) => rtt <= entry.maxRttMs && bandwidth >= entry.minMbps,
  ) ?? PROFILE_LIMITS[PROFILE_LIMITS.length - 1]!;
  return PREFLIGHT_PROFILES[limit.id];
}

/**
 * Latency-only measurement: the browser hop and the server's hop to NVIDIA,
 * without the download that would take a few megabytes.
 */
export async function measureQuickLatency(regionUrl?: string): Promise<{
  appRttMs: number | null;
  nvidiaRttMs: number | null;
  pathRttMs: number | null;
}> {
  const [appRttMs, nvidia] = await Promise.all([measureRtt(), measureNvidiaRtt(regionUrl)]);
  const pathRttMs = appRttMs !== null && nvidia.rttMs !== null ? appRttMs + nvidia.rttMs : appRttMs;
  return { appRttMs, nvidiaRttMs: nvidia.rttMs, pathRttMs };
}

export async function measureConnection(regionUrl?: string): Promise<PreflightResult> {
  const [rttMs, downMbps, nvidia] = await Promise.all([
    measureRtt(),
    measureBandwidth(),
    measureNvidiaRtt(regionUrl),
  ]);
  const pathRttMs = rttMs !== null && nvidia.rttMs !== null ? rttMs + nvidia.rttMs : rttMs;
  return {
    rttMs,
    nvidiaRttMs: nvidia.rttMs,
    nvidiaHost: nvidia.host,
    pathRttMs,
    downMbps,
    profile: recommendProfile(pathRttMs, downMbps),
  };
}

export function formatResolution(resolution: string): string {
  return resolution.replace("x", "×");
}
