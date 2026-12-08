/**
 * Pre-flight for streaming: a quick round-trip and download measurement from the
 * browser to our own server, turned into a recommended stream profile.
 *
 * It measures our origin, not NVIDIA's edge, so the numbers are a rough proxy
 * for the link quality and the recommendation stays conservative.
 */

export type PreflightProfileId = "high" | "balanced" | "light" | "minimal";

export interface PreflightProfile {
  id: PreflightProfileId;
  resolution: string;
  fps: number;
  maxBitrateMbps: number;
}

export interface PreflightResult {
  rttMs: number | null;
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

export function recommendProfile(rttMs: number | null, downMbps: number | null): PreflightProfile {
  const rtt = rttMs ?? Number.POSITIVE_INFINITY;
  const bandwidth = downMbps ?? 0;
  if (rtt <= 30 && bandwidth >= 40) return PREFLIGHT_PROFILES.high;
  if (rtt <= 60 && bandwidth >= 15) return PREFLIGHT_PROFILES.balanced;
  if (rtt <= 110 && bandwidth >= 8) return PREFLIGHT_PROFILES.light;
  return PREFLIGHT_PROFILES.minimal;
}

export async function measureConnection(): Promise<PreflightResult> {
  const [rttMs, downMbps] = await Promise.all([measureRtt(), measureBandwidth()]);
  return { rttMs, downMbps, profile: recommendProfile(rttMs, downMbps) };
}

export function formatResolution(resolution: string): string {
  return resolution.replace("x", "×");
}
