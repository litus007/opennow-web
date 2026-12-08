/**
 * A paste-able report: the streaming settings in use plus the most recent
 * warnings and errors captured from the console, with the usual sensitive bits
 * (emails, tokens, IPs) redacted. Meant to be pasted into an issue or a chat,
 * so it stays short and human-readable.
 */

import type { Settings } from "@shared/gfn";
import { formatLogEntry, getLogCapture, redactSensitiveData } from "@shared/logger";

import { formatDuration, type SessionVerdict } from "./sessionVerdict";

type TranslateFunction = typeof import("../i18n").t;

/** How many of the newest warnings/errors to include. */
export const DIAGNOSTIC_REPORT_ERROR_LIMIT = 40;

export interface DiagnosticLatencies {
  /** Browser → region edge, from the region picker's ping. */
  browserPingMs?: number | null;
  /** Litsnow server → region's NVIDIA edge. */
  serverNvidiaMs?: number | null;
  /** Region with the shortest server → NVIDIA hop, when it was measured. */
  fastestRegionName?: string | null;
  fastestRegionMs?: number | null;
  /** How many regions the sweep covered, so a capped sweep is not sold as all. */
  measuredRegions?: number | null;
  totalRegions?: number | null;
}

export interface DiagnosticReportInput {
  settings: Settings;
  /** The active interface translator, so the report reads in the UI language. */
  t: TranslateFunction;
  streamStatus?: string;
  sessionId?: string | null;
  /** Human-readable name of the selected region, when the catalogue has it. */
  regionName?: string | null;
  latencies?: DiagnosticLatencies;
  /** Verdict of the last finished session, when one was kept. */
  lastVerdict?: SessionVerdict | null;
  userAgent?: string;
  now?: Date;
}

const LABEL = "settings.diagnostics.report";

export function buildDiagnosticReport(input: DiagnosticReportInput): string {
  const { settings, t } = input;
  const now = input.now ?? new Date();
  const userAgent = input.userAgent ?? navigator.userAgent;
  const entries = (getLogCapture()?.getEntries() ?? [])
    .filter((entry) => entry.level === "error" || entry.level === "warn")
    .slice(-DIAGNOSTIC_REPORT_ERROR_LIMIT);

  const row = (labelKey: string, value: string): string => `  ${t(`${LABEL}.${labelKey}`)}: ${value}`;

  const uiLanguage = typeof document === "undefined" ? "" : document.documentElement.lang;
  const browserLanguage = typeof navigator === "undefined" ? "" : navigator.language;

  const lines: string[] = [
    t(`${LABEL}.title`),
    `${t(`${LABEL}.date`)}: ${now.toISOString()}`,
    `${t(`${LABEL}.browser`)}: ${userAgent}`,
    `${t(`${LABEL}.language`)}: ${uiLanguage || browserLanguage}`,
    `${t(`${LABEL}.state`)}: ${input.streamStatus ?? t(`${LABEL}.unknownState`)}`,
  ];
  if (input.sessionId) lines.push(`${t(`${LABEL}.session`)}: ${input.sessionId}`);

  const regionLabel = input.regionName?.trim()
    || settings.region.trim()
    || t(`${LABEL}.regionAuto`);

  lines.push(
    "",
    t(`${LABEL}.streaming`),
    row("resolution", settings.resolution),
    row("fps", String(settings.fps)),
    row("bitrate", `${settings.maxBitrateMbps} Mbps`),
    row("codec", settings.codec),
    row("colorQuality", settings.colorQuality),
    row("transport", settings.transportMode),
    row("client", settings.streamClientMode),
    row("region", regionLabel),
    "",
    t(`${LABEL}.latencies`),
  );

  const formatMs = (value: number | null | undefined): string =>
    typeof value === "number" ? `${value} ms` : t(`${LABEL}.notMeasured`);
  const latencies = input.latencies ?? {};
  lines.push(
    row("browserPing", formatMs(latencies.browserPingMs)),
    row("serverNvidia", formatMs(latencies.serverNvidiaMs)),
  );
  if (latencies.fastestRegionName && typeof latencies.fastestRegionMs === "number") {
    lines.push(row("bestRegion", `${latencies.fastestRegionName} · ${latencies.fastestRegionMs} ms`));
  }
  if (
    typeof latencies.measuredRegions === "number"
    && typeof latencies.totalRegions === "number"
    && latencies.measuredRegions < latencies.totalRegions
  ) {
    lines.push(
      row("partialScope", t(`${LABEL}.partialScope`, {
        measured: latencies.measuredRegions,
        total: latencies.totalRegions,
      })),
    );
  }
  if (settings.region.trim()) {
    lines.push(row("regionUrl", settings.region.trim()));
  }

  lines.push("", t(`${LABEL}.lastSession`));
  const verdict = input.lastVerdict ?? null;
  if (!verdict) {
    lines.push(`  ${t(`${LABEL}.lastSessionNone`)}`);
  } else {
    const realRtt = verdict.rttMs > 0
      ? `${verdict.rttMs} ms (${t(`${LABEL}.peak`)} ${formatMs(verdict.rttPeakMs)})`
      : t(`${LABEL}.notMeasured`);
    lines.push(
      row("verdict", t(`sessionVerdict.issues.${verdict.issue}.title`)),
      row("sessionDuration", formatDuration(verdict.durationMs)),
      row("loss", `${verdict.lossPercent}% (${t(`${LABEL}.peak`)} ${verdict.lossPeakPercent}%)`),
      row("jitter", `${verdict.jitterMs} ms (${t(`${LABEL}.peak`)} ${verdict.jitterPeakMs} ms)`),
      row("rtt", realRtt),
      row("fpsReal", `${verdict.medianFps} / ${verdict.minFps}`),
      row("resolutionReal", verdict.resolution || "—"),
      row("codec", verdict.codec || "—"),
    );
    if (verdict.routeWorseThanPreflight && verdict.preflightPathRttMs !== null) {
      lines.push(
        row("verdictRouteWorse", t(`${LABEL}.verdictRouteWorse`, {
          preflight: verdict.preflightPathRttMs,
          real: verdict.rttMs,
        })),
      );
    }
    const suggestion = verdict.suggestion;
    if (!suggestion) {
      lines.push(row("suggestion", t(`${LABEL}.suggestionNone`)));
    } else {
      const description = suggestion.change === "bitrate"
        ? t(`${LABEL}.suggestionBitrate`, { bitrate: suggestion.maxBitrateMbps })
        : suggestion.change === "fps"
          ? t(`${LABEL}.suggestionFps`, { fps: suggestion.fps })
          : t(`${LABEL}.suggestionResolution`, { resolution: suggestion.resolution });
      lines.push(row("suggestion", description));
    }
  }

  lines.push(
    "",
    t(`${LABEL}.errors`, { count: entries.length }),
  );

  if (entries.length === 0) {
    lines.push(`  ${t(`${LABEL}.noErrors`)}`);
  } else {
    for (const entry of entries) {
      lines.push(`  ${redactSensitiveData(formatLogEntry(entry))}`);
    }
  }

  return lines.join("\n");
}
