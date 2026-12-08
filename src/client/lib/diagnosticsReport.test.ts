import { describe, expect, it } from "vitest";
import type { Settings } from "@shared/gfn";

import { buildDiagnosticReport } from "./diagnosticsReport";
import type { SessionVerdict } from "./sessionVerdict";

const settings = {
  resolution: "1920x1080",
  fps: 60,
  maxBitrateMbps: 50,
  codec: "H264",
  colorQuality: "standard",
  transportMode: "webrtc",
  streamClientMode: "web",
  region: "https://np-ams-1.cloudmatchbeta.nvidiagrid.net/",
} as unknown as Settings;

/** Every key resolves to the key itself, so the test sees which labels were used. */
const t = ((key: string) => key) as Parameters<typeof buildDiagnosticReport>[0]["t"];

describe("buildDiagnosticReport", () => {
  it("labels the section through the active translator and prints the region name", () => {
    const report = buildDiagnosticReport({
      settings,
      t,
      regionName: "Paris",
      latencies: { browserPingMs: 18, serverNvidiaMs: 24 },
      userAgent: "test-agent",
      now: new Date("2026-12-08T10:00:00.000Z"),
    });

    expect(report).toContain("settings.diagnostics.report.latencies");
    expect(report).toContain("settings.diagnostics.report.region: Paris");
    expect(report).toContain("settings.diagnostics.report.browserPing: 18 ms");
    expect(report).toContain("settings.diagnostics.report.serverNvidia: 24 ms");
    expect(report).toContain(
      "settings.diagnostics.report.regionUrl: https://np-ams-1.cloudmatchbeta.nvidiagrid.net/",
    );
  });

  it("includes the last session's real RTT and verdict", () => {
    const lastVerdict: SessionVerdict = {
      durationMs: 600_000,
      samples: 600,
      lossPercent: 0.4,
      lossPeakPercent: 3,
      jitterMs: 4,
      jitterPeakMs: 12,
      avgFps: 58,
      medianFps: 59,
      minFps: 42,
      rttMs: 90,
      rttPeakMs: 150,
      preflightPathRttMs: 30,
      routeWorseThanPreflight: true,
      resolution: "1920x1080",
      codec: "H264",
      issue: "loss",
      suggestion: { change: "bitrate", resolution: "1920x1080", fps: 60, maxBitrateMbps: 14 },
    };

    const report = buildDiagnosticReport({ settings, t, lastVerdict, userAgent: "test-agent" });

    expect(report).toContain("settings.diagnostics.report.lastSession");
    expect(report).toContain("settings.diagnostics.report.verdict: sessionVerdict.issues.loss.title");
    expect(report).toContain("settings.diagnostics.report.rtt: 90 ms");
    expect(report).toContain("settings.diagnostics.report.verdictRouteWorse");
    expect(report).toContain("settings.diagnostics.report.suggestion: settings.diagnostics.report.suggestionBitrate");
  });

  it("says there is no session when no verdict was kept", () => {
    const report = buildDiagnosticReport({ settings, t, userAgent: "test-agent" });
    expect(report).toContain("settings.diagnostics.report.lastSessionNone");
  });

  it("says so when nothing has been measured yet", () => {
    const report = buildDiagnosticReport({ settings, t, userAgent: "test-agent" });
    expect(report).toContain(
      "settings.diagnostics.report.browserPing: settings.diagnostics.report.notMeasured",
    );
    expect(report).not.toContain("settings.diagnostics.report.bestRegion:");
  });

  it("does not present a capped sweep as the best of every region", () => {
    const report = buildDiagnosticReport({
      settings,
      t,
      latencies: {
        fastestRegionName: "Amsterdam",
        fastestRegionMs: 11,
        measuredRegions: 24,
        totalRegions: 40,
      },
      userAgent: "test-agent",
    });

    expect(report).toContain("settings.diagnostics.report.bestRegion: Amsterdam · 11 ms");
    expect(report).toContain("settings.diagnostics.report.partialScope");
  });

  it("stays quiet about coverage when every region was measured", () => {
    const report = buildDiagnosticReport({
      settings,
      t,
      latencies: {
        fastestRegionName: "Amsterdam",
        fastestRegionMs: 11,
        measuredRegions: 12,
        totalRegions: 12,
      },
      userAgent: "test-agent",
    });

    expect(report).not.toContain("settings.diagnostics.report.partialScope");
  });

  it("shows the fastest region and falls back to the automatic label", () => {
    const report = buildDiagnosticReport({
      settings: { ...settings, region: "" } as Settings,
      t,
      latencies: { fastestRegionName: "Amsterdam", fastestRegionMs: 11 },
      userAgent: "test-agent",
    });
    expect(report).toContain("settings.diagnostics.report.region: settings.diagnostics.report.regionAuto");
    expect(report).toContain("settings.diagnostics.report.bestRegion: Amsterdam · 11 ms");
    expect(report).not.toContain("settings.diagnostics.report.regionUrl:");
  });
});
