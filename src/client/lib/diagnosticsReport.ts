/**
 * A paste-able report: the streaming settings in use plus the most recent
 * warnings and errors captured from the console, with the usual sensitive bits
 * (emails, tokens, IPs) redacted. Meant to be pasted into an issue or a chat,
 * so it stays short and human-readable.
 */

import type { Settings } from "@shared/gfn";
import { formatLogEntry, getLogCapture, redactSensitiveData } from "@shared/logger";

/** How many of the newest warnings/errors to include. */
export const DIAGNOSTIC_REPORT_ERROR_LIMIT = 40;

export interface DiagnosticReportInput {
  settings: Settings;
  streamStatus?: string;
  sessionId?: string | null;
  userAgent?: string;
  now?: Date;
}

export function buildDiagnosticReport(input: DiagnosticReportInput): string {
  const { settings } = input;
  const now = input.now ?? new Date();
  const userAgent = input.userAgent ?? navigator.userAgent;
  const entries = (getLogCapture()?.getEntries() ?? [])
    .filter((entry) => entry.level === "error" || entry.level === "warn")
    .slice(-DIAGNOSTIC_REPORT_ERROR_LIMIT);

  const lines: string[] = [
    "Litsnow — informe de diagnòstic",
    `Data: ${now.toISOString()}`,
    `Navegador: ${userAgent}`,
    `Idioma: ${navigator.language}`,
    `Estat: ${input.streamStatus ?? "desconegut"}`,
  ];
  if (input.sessionId) lines.push(`Sessió: ${input.sessionId}`);

  lines.push(
    "",
    "Configuració de l'emissió",
    `  Resolució: ${settings.resolution}`,
    `  FPS: ${settings.fps}`,
    `  Bitrate: ${settings.maxBitrateMbps} Mbps`,
    `  Còdec: ${settings.codec}`,
    `  Qualitat de color: ${settings.colorQuality}`,
    `  Transport: ${settings.transportMode}`,
    `  Client: ${settings.streamClientMode}`,
    `  Regió: ${settings.region.trim() || "(automàtica)"}`,
    "",
    `Últims errors i avisos (${entries.length})`,
  );

  if (entries.length === 0) {
    lines.push("  (cap)");
  } else {
    for (const entry of entries) {
      lines.push(`  ${redactSensitiveData(formatLogEntry(entry))}`);
    }
  }

  return lines.join("\n");
}
