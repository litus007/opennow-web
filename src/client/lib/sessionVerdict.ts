/**
 * Watches the WebRTC statistics of a running session and, once it ends, says
 * whether the chosen profile was too ambitious for the actual connection.
 *
 * The numbers come straight from the peer connection (loss, jitter, decoded
 * fps, negotiated resolution), so the verdict is about what really happened,
 * not about what the pre-flight guessed before launch.
 */

import type { Settings } from "@shared/gfn";

import type { StreamDiagnostics } from "../platforms/gfn/webrtcClient";
import { PREFLIGHT_PROFILES, type PreflightProfile, type PreflightProfileId } from "./streamPreflight";

export type SessionVerdictIssue = "loss" | "jitter" | "fps" | "stable";

export interface SessionVerdict {
  durationMs: number;
  /** Worst packet loss seen during the session, in percent. */
  lossPercent: number;
  /** Worst jitter seen, in ms. */
  jitterMs: number;
  avgFps: number;
  minFps: number;
  /** Resolution the session actually negotiated. */
  resolution: string;
  codec: string;
  samples: number;
  issue: SessionVerdictIssue;
  currentProfileId: PreflightProfileId;
  /** One step down, or null when there is nothing left to lower. */
  suggestedProfile: PreflightProfile | null;
}

const MIN_SAMPLES = 20;
const SAMPLE_INTERVAL_MS = 1_000;
const LOSS_THRESHOLD_PERCENT = 2;
const JITTER_THRESHOLD_MS = 30;
const FPS_RATIO_THRESHOLD = 0.85;

const PROFILE_ORDER: PreflightProfileId[] = ["high", "balanced", "light", "minimal"];

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  }
  return minutes > 0 ? `${minutes} min ${seconds} s` : `${seconds} s`;
}

export function profileIdFor(settings: Pick<Settings, "maxBitrateMbps">): PreflightProfileId {
  if (settings.maxBitrateMbps >= 30) return "high";
  if (settings.maxBitrateMbps >= 15) return "balanced";
  if (settings.maxBitrateMbps >= 9) return "light";
  return "minimal";
}

export class SessionVerdictTracker {
  private samples = 0;
  private firstAtMs = 0;
  private lastAtMs = 0;
  private lossPercent = 0;
  private jitterMs = 0;
  private fpsSum = 0;
  private fpsCount = 0;
  private minFps = Number.POSITIVE_INFINITY;
  private resolution = "";
  private codec = "";

  /** One sample per second is plenty for a verdict and keeps it cheap. */
  ingest(stats: StreamDiagnostics): void {
    if (stats.framesReceived <= 0) return;
    const now = performance.now();
    if (this.samples > 0 && now - this.lastAtMs < SAMPLE_INTERVAL_MS) return;
    if (this.samples === 0) this.firstAtMs = now;
    this.lastAtMs = now;
    this.samples += 1;

    this.lossPercent = Math.max(this.lossPercent, stats.packetLossPercent);
    this.jitterMs = Math.max(this.jitterMs, stats.jitterMs);

    const fps = stats.decodeFps > 0 ? stats.decodeFps : stats.renderFps;
    if (fps > 0) {
      this.fpsSum += fps;
      this.fpsCount += 1;
      this.minFps = Math.min(this.minFps, fps);
    }

    if (stats.resolution) this.resolution = stats.resolution;
    if (stats.codec) this.codec = stats.codec;
  }

  reset(): void {
    this.samples = 0;
    this.firstAtMs = 0;
    this.lastAtMs = 0;
    this.lossPercent = 0;
    this.jitterMs = 0;
    this.fpsSum = 0;
    this.fpsCount = 0;
    this.minFps = Number.POSITIVE_INFINITY;
    this.resolution = "";
    this.codec = "";
  }

  /** Null when the session was too short to say anything useful. */
  finish(settings: Pick<Settings, "fps" | "maxBitrateMbps">): SessionVerdict | null {
    if (this.samples < MIN_SAMPLES) return null;

    const avgFps = this.fpsCount > 0 ? this.fpsSum / this.fpsCount : 0;
    const fpsShort =
      settings.fps > 0 && avgFps > 0 && avgFps < settings.fps * FPS_RATIO_THRESHOLD;

    const issue: SessionVerdictIssue =
      this.lossPercent >= LOSS_THRESHOLD_PERCENT
        ? "loss"
        : this.jitterMs >= JITTER_THRESHOLD_MS
          ? "jitter"
          : fpsShort
            ? "fps"
            : "stable";

    const currentProfileId = profileIdFor(settings);
    const currentIndex = PROFILE_ORDER.indexOf(currentProfileId);
    const nextId = PROFILE_ORDER[currentIndex + 1];
    const suggestedProfile =
      issue === "stable" || !nextId ? null : PREFLIGHT_PROFILES[nextId];

    return {
      durationMs: Math.max(0, this.lastAtMs - this.firstAtMs),
      lossPercent: Math.round(this.lossPercent * 10) / 10,
      jitterMs: Math.round(this.jitterMs),
      avgFps: Math.round(avgFps),
      minFps: Number.isFinite(this.minFps) ? Math.round(this.minFps) : 0,
      resolution: this.resolution,
      codec: this.codec,
      samples: this.samples,
      issue,
      currentProfileId,
      suggestedProfile,
    };
  }
}
