/**
 * A paste-able report: the streaming settings in use plus the most recent
 * warnings and errors captured from the console, with the usual sensitive bits
 * (emails, tokens, IPs) redacted. Meant to be pasted into an issue or a chat,
 * so it stays short and human-readable.
 */

import type { Settings } from "@shared/gfn";
import { formatLogEntry, getLogCapture, redactSensitiveData } from "@shared/logger";

type TranslateFunction = typeof import("../i18n").t;

/** How many of the newest warnings/errors to include. */
export const DIAGNOSTIC_REPORT_ERROR_LIMIT = 40;

export interface DiagnosticReportInput {
  settings: Settings;
  /** The active interface translator, so the report reads in the UI language. */
  t: TranslateFunction;
  streamStatus?: string;
  sessionId?: string | null;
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

  const lines: string[] = [
    t(`${LABEL}.title`),
    `${t(`${LABEL}.date`)}: ${now.toISOString()}`,
    `${t(`${LABEL}.browser`)}: ${userAgent}`,
    `${t(`${LABEL}.language`)}: ${document.documentElement.lang || navigator.language}`,
    `${t(`${LABEL}.state`)}: ${input.streamStatus ?? t(`${LABEL}.unknownState`)}`,
  ];
  if (input.sessionId) lines.push(`${t(`${LABEL}.session`)}: ${input.sessionId}`);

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
    row("region", settings.region.trim() || t(`${LABEL}.regionAuto`)),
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
