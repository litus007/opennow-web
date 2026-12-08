import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "@shared/gfn";

import type { StreamDiagnostics } from "../platforms/gfn/webrtcClient";
import { buildSuggestion, formatDuration, profileIdFor, SessionVerdictTracker } from "./sessionVerdict";

const HOUR = 60 * 60 * 1000;

const settings = {
  resolution: "3840x2160",
  fps: 60,
  maxBitrateMbps: 20,
} satisfies Pick<Settings, "resolution" | "fps" | "maxBitrateMbps">;

let now = 0;

beforeEach(() => {
  now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function stats(overrides: Partial<StreamDiagnostics> = {}): StreamDiagnostics {
  return {
    framesReceived: 120,
    packetLossPercent: 0,
    jitterMs: 4,
    rttMs: 20,
    decodeFps: 60,
    renderFps: 60,
    resolution: "3840x2160",
    codec: "H264",
    ...overrides,
  } as unknown as StreamDiagnostics;
}

/** Feeds one sample per second, like the real diagnostics store does. */
function feed(tracker: SessionVerdictTracker, samples: number, overrides: Partial<StreamDiagnostics> = {}): void {
  for (let index = 0; index < samples; index += 1) {
    now += 1_000;
    tracker.ingest(stats(overrides));
  }
}

function verdictFor(
  samples: number,
  overrides: Partial<StreamDiagnostics>,
  config = settings,
) {
  const tracker = new SessionVerdictTracker();
  feed(tracker, samples, overrides);
  return tracker.finish(config);
}

describe("SessionVerdictTracker", () => {
  it("refuses to judge a session that was too short", () => {
    expect(verdictFor(15, {})).toBeNull();
  });

  it("calls a clean session stable with no suggestion", () => {
    const verdict = verdictFor(30, {});
    expect(verdict?.issue).toBe("stable");
    expect(verdict?.suggestion).toBeNull();
    expect(verdict?.samples).toBe(27); // 30 ingests minus the 3 warm-up samples
    expect(verdict?.medianFps).toBe(60);
  });

  it("ignores a single bad sample", () => {
    const tracker = new SessionVerdictTracker();
    feed(tracker, 10, {});
    feed(tracker, 1, { packetLossPercent: 40 });
    feed(tracker, 20, {});
    const verdict = tracker.finish(settings);

    expect(verdict?.issue).toBe("stable");
    expect(verdict?.lossPeakPercent).toBe(40);
    expect(verdict?.suggestion).toBeNull();
  });

  it("blames sustained loss and lowers the bitrate first, keeping 4K", () => {
    const verdict = verdictFor(30, { packetLossPercent: 6 });

    expect(verdict?.issue).toBe("loss");
    expect(verdict?.suggestion).toMatchObject({
      change: "bitrate",
      resolution: "3840x2160",
      maxBitrateMbps: 14,
    });
  });

  it("moves to fps when the bitrate is already at the floor", () => {
    const verdict = verdictFor(30, { packetLossPercent: 6 }, { ...settings, maxBitrateMbps: 6 });

    expect(verdict?.suggestion).toMatchObject({ change: "fps", fps: 30, maxBitrateMbps: 6 });
  });

  it("only touches the resolution when bitrate and fps are already minimum", () => {
    const verdict = verdictFor(
      30,
      { packetLossPercent: 6 },
      { resolution: "3840x2160", fps: 30, maxBitrateMbps: 6 },
    );

    expect(verdict?.suggestion).toMatchObject({ change: "resolution", resolution: "2560x1440" });
  });

  it("drops fps first when the decoder cannot keep up", () => {
    const verdict = verdictFor(30, { decodeFps: 30, renderFps: 30 });

    expect(verdict?.issue).toBe("fps");
    expect(verdict?.suggestion).toMatchObject({ change: "fps", fps: 30 });
  });

  it("calls out high jitter only when it is sustained", () => {
    // Two bad samples fall inside the warm-up window and must not count.
    const tracker = new SessionVerdictTracker();
    feed(tracker, 2, { jitterMs: 60 });
    feed(tracker, 28, { jitterMs: 5 });
    expect(tracker.finish(settings)?.issue).toBe("stable");

    const sustained = verdictFor(30, { jitterMs: 60 });
    expect(sustained?.issue).toBe("jitter");
    expect(sustained?.jitterMs).toBe(60);
  });

  it("keeps the real RTT the peer connection reported", () => {
    const verdict = verdictFor(30, { rttMs: 38 });
    expect(verdict?.rttMs).toBe(38);
    expect(verdict?.rttPeakMs).toBe(38);
  });

  it("keeps the worst RTT separately from the typical one", () => {
    const tracker = new SessionVerdictTracker();
    feed(tracker, 30, { rttMs: 30 });
    now += 1_000;
    tracker.ingest(stats({ rttMs: 150 }));

    const verdict = tracker.finish(settings);
    expect(verdict?.rttMs).toBe(30);
    expect(verdict?.rttPeakMs).toBe(150);
  });

  it("flags a real route clearly worse than the launch estimate", () => {
    const tracker = new SessionVerdictTracker();
    feed(tracker, 30, { rttMs: 90 });
    const verdict = tracker.finish(settings, { pathRttMs: 30 });

    expect(verdict?.preflightPathRttMs).toBe(30);
    expect(verdict?.routeWorseThanPreflight).toBe(true);
  });

  it("does not cry wolf over a few milliseconds", () => {
    const tracker = new SessionVerdictTracker();
    feed(tracker, 30, { rttMs: 45 });
    expect(tracker.finish(settings, { pathRttMs: 30 })?.routeWorseThanPreflight).toBe(false);
  });

  it("has nothing to compare against when the pre-flight had no value", () => {
    const tracker = new SessionVerdictTracker();
    feed(tracker, 30, { rttMs: 120 });
    const verdict = tracker.finish(settings);

    expect(verdict?.preflightPathRttMs).toBeNull();
    expect(verdict?.routeWorseThanPreflight).toBe(false);
  });

  it("does not let a missing RTT read as zero latency", () => {
    const verdict = verdictFor(30, { rttMs: 0 });
    expect(verdict?.rttMs).toBe(0);
    expect(verdict?.rttPeakMs).toBe(0);
  });

  it("clears everything on reset", () => {
    const tracker = new SessionVerdictTracker();
    feed(tracker, 30, { packetLossPercent: 6 });
    tracker.reset();
    expect(tracker.recordedSamples).toBe(0);
    expect(tracker.finish(settings)).toBeNull();
  });
});

describe("buildSuggestion", () => {
  it("returns nothing for a stable session", () => {
    expect(buildSuggestion(settings, "stable", false)).toBeNull();
  });

  it("does not move the resolution on a lossy line", () => {
    const suggestion = buildSuggestion(settings, "loss", false);
    expect(suggestion?.change).toBe("bitrate");
    expect(suggestion?.resolution).toBe(settings.resolution);
  });
});

describe("profileIdFor", () => {
  it("judges all three knobs at once", () => {
    expect(profileIdFor({ resolution: "3840x2160", fps: 60, maxBitrateMbps: 20 })).toBe("high");
    expect(profileIdFor({ resolution: "1920x1080", fps: 60, maxBitrateMbps: 20 })).toBe("balanced");
    expect(profileIdFor({ resolution: "1280x720", fps: 30, maxBitrateMbps: 6 })).toBe("minimal");
  });
});

describe("formatDuration", () => {
  it("reads naturally at every scale", () => {
    expect(formatDuration(0)).toBe("0 s");
    expect(formatDuration(45_000)).toBe("45 s");
    expect(formatDuration(90_000)).toBe("1 min 30 s");
    expect(formatDuration(HOUR)).toBe("1 h 0 min");
  });
});
