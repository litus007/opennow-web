/**
 * Watches the WebRTC statistics of a running session and, once it ends, says
 * whether the chosen settings were too ambitious for the actual connection.
 *
 * The numbers come straight from the peer connection (loss, jitter, decoded
 * fps, negotiated resolution), so the verdict is about what really happened,
 * not about what the pre-flight guessed before launch.
 *
 * Two rules keep it fair:
 * - a single bad sample never makes a session look broken: the verdict uses the
 *   median and requires the bad condition to hold for a share of the session;
 * - the suggestion is a small step from the settings you actually used, and it
 *   lowers the bitrate and fps before touching the resolution, so a 4K session
 *   does not fall to 1080p over a bitrate problem.
 */

import type { Settings } from "@shared/gfn";

import type { StreamDiagnostics } from "../platforms/gfn/webrtcClient";
import type { PreflightProfileId } from "./streamPreflight";

export type SessionVerdictIssue = "loss" | "jitter" | "fps" | "stable";

export type SessionSuggestionChange = "bitrate" | "fps" | "resolution";

export interface SessionSuggestion {
  change: SessionSuggestionChange;
  resolution: string;
  fps: number;
  maxBitrateMbps: number;
}

export interface SessionVerdict {
  durationMs: number;
  samples: number;
  /** Typical loss during the session, in percent (median). */
  lossPercent: number;
  /** Worst loss seen, for context only; it never decides on its own. */
  lossPeakPercent: number;
  /** Typical jitter, in ms (median). */
  jitterMs: number;
  jitterPeakMs: number;
  avgFps: number;
  medianFps: number;
  minFps: number;
  /** Real WebRTC candidate-pair RTT, in ms (median). */
  rttMs: number;
  rttPeakMs: number;
  /** Path RTT the launch pre-flight estimated, when it had one. */
  preflightPathRttMs: number | null;
  /** True when the real route was clearly worse than that estimate. */
  routeWorseThanPreflight: boolean;
  /** Resolution the session actually negotiated. */
  resolution: string;
  codec: string;
  issue: SessionVerdictIssue;
  /** Smallest useful next step, or null when there is nothing left to lower. */
  suggestion: SessionSuggestion | null;
}

/** Samples kept for the statistics; a long session does not need more. */
const MAX_SAMPLES = 5_000;
const SAMPLE_INTERVAL_MS = 1_000;
/** Connection warm-up: the first seconds are not the steady state. */
const WARMUP_SAMPLES = 3;
/** Below this, the session was too short to judge. */
const MIN_SAMPLES = 20;

const LOSS_THRESHOLD_PERCENT = 2;
const JITTER_THRESHOLD_MS = 30;
const FPS_RATIO_THRESHOLD = 0.85;
/**
 * "Worse than the pre-flight said" needs a clear gap, not a few milliseconds:
 * the two measurements are taken at different moments and on different routes.
 */
const ROUTE_WORSE_MIN_DELTA_MS = 25;
const ROUTE_WORSE_RATIO = 1.4;
/** Share of samples that must be bad before it counts as a real problem. */
const SUSTAINED_SHARE = 0.2;

const MIN_BITRATE_MBPS = 6;
const BITRATE_STEP = 0.7;
const FPS_LADDER = [360, 240, 165, 144, 120, 90, 60, 30];
const RESOLUTION_LADDER = [
  "3840x2160",
  "2560x1440",
  "3440x1440",
  "2560x1080",
  "1920x1200",
  "1920x1080",
  "1600x900",
  "1280x720",
];

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  }
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

/**
 * The class of settings in use, judged by all three knobs at once: a 4K stream
 * at 20 Mbps is still a big picture, and looking only at the bitrate would call
 * it "balanced".
 */
export function profileIdFor(
  settings: Pick<Settings, "fps" | "maxBitrateMbps" | "resolution">,
): PreflightProfileId {
  const pixels = pixelsOf(settings.resolution);
  const resolutionScore = pixels >= 7_000_000 ? 3 : pixels >= 3_000_000 ? 2 : pixels >= 1_500_000 ? 1 : 0;
  const fpsScore = settings.fps >= 120 ? 2 : settings.fps >= 60 ? 1 : 0;
  const bitrateScore = settings.maxBitrateMbps >= 30 ? 2 : settings.maxBitrateMbps >= 15 ? 1 : 0;
  const score = resolutionScore + fpsScore + bitrateScore;
  if (score >= 5) return "high";
  if (score >= 3) return "balanced";
  if (score >= 1) return "light";
  return "minimal";
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function shareAtLeast(values: number[], threshold: number): number {
  if (values.length === 0) return 0;
  return values.filter((value) => value >= threshold).length / values.length;
}

function roundBitrate(value: number): number {
  return Math.max(MIN_BITRATE_MBPS, Math.round(value));
}

function pixelsOf(resolution: string): number {
  const [width, height] = resolution.split("x").map((part) => Number(part));
  return Number.isFinite(width) && Number.isFinite(height) ? width * height : 0;
}

function aspectOf(resolution: string): number {
  const [width, height] = resolution.split("x").map((part) => Number(part));
  if (!width || !height) return 0;
  return width / height;
}

/**
 * One step down in pixels, preferring the same aspect ratio so a 4K 16:9 stays
 * 16:9 and an ultrawide does not jump to a different shape unless there is no
 * same-shape option.
 */
function lowerResolution(resolution: string): string | null {
  const currentPixels = pixelsOf(resolution);
  if (currentPixels <= 0) return null;
  const currentAspect = aspectOf(resolution);
  const lower = RESOLUTION_LADDER
    .filter((entry) => pixelsOf(entry) < currentPixels)
    .sort((left, right) => pixelsOf(right) - pixelsOf(left));
  const sameAspect = lower.find((entry) => Math.abs(aspectOf(entry) - currentAspect) <= 0.02);
  return sameAspect ?? lower[0] ?? null;
}

/**
 * Builds the next step from the settings in use. Bitrate first, then fps, and
 * only then resolution, so quality settings are touched in order of how much
 * they cost.
 */
export function buildSuggestion(
  settings: Pick<Settings, "fps" | "maxBitrateMbps" | "resolution">,
  issue: SessionVerdictIssue,
  preferFps: boolean,
): SessionSuggestion | null {
  const lowerBitrate = (): SessionSuggestion | null => {
    if (settings.maxBitrateMbps <= MIN_BITRATE_MBPS) return null;
    const next = roundBitrate(settings.maxBitrateMbps * BITRATE_STEP);
    if (next >= settings.maxBitrateMbps) return null;
    return {
      change: "bitrate",
      resolution: settings.resolution,
      fps: settings.fps,
      maxBitrateMbps: next,
    };
  };

  const lowerFps = (): SessionSuggestion | null => {
    const next = FPS_LADDER.find((entry) => entry < settings.fps);
    if (next === undefined) return null;
    return {
      change: "fps",
      resolution: settings.resolution,
      fps: next,
      maxBitrateMbps: settings.maxBitrateMbps,
    };
  };

  const lowerRes = (): SessionSuggestion | null => {
    const next = lowerResolution(settings.resolution);
    if (!next) return null;
    return {
      change: "resolution",
      resolution: next,
      fps: settings.fps,
      maxBitrateMbps: settings.maxBitrateMbps,
    };
  };

  if (issue === "stable") return null;

  // A decoder that cannot keep up is fixed by asking for fewer frames first;
  // a congested line is fixed by sending fewer bits.
  const steps = preferFps ? [lowerFps, lowerBitrate, lowerRes] : [lowerBitrate, lowerFps, lowerRes];
  for (const step of steps) {
    const suggestion = step();
    if (suggestion) return suggestion;
  }
  return null;
}

export class SessionVerdictTracker {
  private sampleCount = 0;
  private firstAtMs = 0;
  private lastAtMs = 0;
  private lossSamples: number[] = [];
  private jitterSamples: number[] = [];
  private rttSamples: number[] = [];
  private fpsSamples: number[] = [];
  private resolution = "";
  private codec = "";

  /** One sample per second is plenty for a verdict and keeps it cheap. */
  ingest(stats: StreamDiagnostics): void {
    if (stats.framesReceived <= 0) return;
    const now = performance.now();
    if (this.sampleCount > 0 && now - this.lastAtMs < SAMPLE_INTERVAL_MS) return;
    if (this.sampleCount === 0) this.firstAtMs = now;
    this.lastAtMs = now;
    this.sampleCount += 1;

    // Skip the first seconds: handshake and keyframes are not steady state.
    if (this.sampleCount <= WARMUP_SAMPLES) return;

    if (this.lossSamples.length < MAX_SAMPLES) {
      this.lossSamples.push(stats.packetLossPercent);
      this.jitterSamples.push(stats.jitterMs);
    }

    // The peer connection reports RTT in seconds, already converted to ms; a
    // missing value arrives as 0 and would poison the median.
    if (typeof stats.rttMs === "number" && stats.rttMs > 0 && this.rttSamples.length < MAX_SAMPLES) {
      this.rttSamples.push(stats.rttMs);
    }

    const fps = stats.decodeFps > 0 ? stats.decodeFps : stats.renderFps;
    if (fps > 0 && this.fpsSamples.length < MAX_SAMPLES) this.fpsSamples.push(fps);

    if (stats.resolution) this.resolution = stats.resolution;
    if (stats.codec) this.codec = stats.codec;
  }

  reset(): void {
    this.sampleCount = 0;
    this.firstAtMs = 0;
    this.lastAtMs = 0;
    this.lossSamples = [];
    this.jitterSamples = [];
    this.rttSamples = [];
    this.fpsSamples = [];
    this.resolution = "";
    this.codec = "";
  }

  get recordedSamples(): number {
    return this.lossSamples.length;
  }

  /**
   * Null when the session was too short to say anything useful. `preflight`
   * carries the path RTT the launch estimate showed, so the verdict can say
   * whether the real route ended up worse.
   */
  finish(
    settings: Pick<Settings, "fps" | "maxBitrateMbps" | "resolution">,
    preflight?: { pathRttMs?: number | null } | null,
  ): SessionVerdict | null {
    if (this.lossSamples.length < MIN_SAMPLES) return null;

    const lossPercent = median(this.lossSamples);
    const jitterMs = median(this.jitterSamples);
    const medianFps = median(this.fpsSamples);
    const rttMs = this.rttSamples.length > 0 ? median(this.rttSamples) : 0;
    const preflightPathRttMs =
      typeof preflight?.pathRttMs === "number" ? preflight.pathRttMs : null;
    const routeWorseThanPreflight =
      preflightPathRttMs !== null
      && preflightPathRttMs > 0
      && rttMs > 0
      && rttMs > preflightPathRttMs * ROUTE_WORSE_RATIO
      && rttMs - preflightPathRttMs >= ROUTE_WORSE_MIN_DELTA_MS;
    const avgFps =
      this.fpsSamples.length > 0
        ? this.fpsSamples.reduce((total, value) => total + value, 0) / this.fpsSamples.length
        : 0;

    const lossyShare = shareAtLeast(this.lossSamples, LOSS_THRESHOLD_PERCENT);
    const jitteryShare = shareAtLeast(this.jitterSamples, JITTER_THRESHOLD_MS);
    const fpsShort =
      settings.fps > 0 && medianFps > 0 && medianFps < settings.fps * FPS_RATIO_THRESHOLD;

    const issue: SessionVerdictIssue =
      lossyShare >= SUSTAINED_SHARE
        ? "loss"
        : jitteryShare >= SUSTAINED_SHARE
          ? "jitter"
          : fpsShort
            ? "fps"
            : "stable";

    return {
      durationMs: Math.max(0, this.lastAtMs - this.firstAtMs),
      samples: this.lossSamples.length,
      lossPercent: Math.round(lossPercent * 10) / 10,
      lossPeakPercent: Math.round(Math.max(0, ...this.lossSamples) * 10) / 10,
      jitterMs: Math.round(jitterMs),
      jitterPeakMs: Math.round(Math.max(0, ...this.jitterSamples)),
      avgFps: Math.round(avgFps),
      medianFps: Math.round(medianFps),
      minFps: this.fpsSamples.length > 0 ? Math.round(Math.min(...this.fpsSamples)) : 0,
      rttMs: Math.round(rttMs),
      rttPeakMs: this.rttSamples.length > 0 ? Math.round(Math.max(...this.rttSamples)) : 0,
      preflightPathRttMs,
      routeWorseThanPreflight,
      resolution: this.resolution,
      codec: this.codec,
      issue,
      suggestion: buildSuggestion(settings, issue, issue === "fps"),
    };
  }
}
