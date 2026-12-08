/**
 * Keeps the verdict of the last finished session around so the diagnostic
 * report can include it after a reload, when the card is long gone.
 *
 * The entry is dropped after a day: an old verdict describes an old connection
 * and would only mislead whoever reads the report.
 */

import type { SessionVerdict, SessionSuggestionChange } from "./sessionVerdict";

export const LAST_SESSION_VERDICT_KEY = "opennow.lastSessionVerdict.v1";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface StoredVerdict {
  version: 1;
  savedAt: number;
  verdict: SessionVerdict;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isChange(value: unknown): value is SessionSuggestionChange {
  return value === "bitrate" || value === "fps" || value === "resolution";
}

function parseVerdict(value: unknown): SessionVerdict | null {
  if (!value || typeof value !== "object") return null;
  const verdict = value as Partial<SessionVerdict>;
  if (typeof verdict.issue !== "string") return null;
  if (!isFiniteNumber(verdict.durationMs) || !isFiniteNumber(verdict.lossPercent)) return null;
  if (!isFiniteNumber(verdict.jitterMs) || !isFiniteNumber(verdict.rttMs)) return null;

  const suggestion = verdict.suggestion;
  if (suggestion !== null && suggestion !== undefined) {
    if (!isChange(suggestion.change) || !isFiniteNumber(suggestion.maxBitrateMbps)) return null;
  }

  return verdict as SessionVerdict;
}

export function saveLastSessionVerdict(verdict: SessionVerdict, now = Date.now()): void {
  try {
    const payload: StoredVerdict = { version: 1, savedAt: now, verdict };
    localStorage.setItem(LAST_SESSION_VERDICT_KEY, JSON.stringify(payload));
  } catch {
    // The card already showed the verdict; failing to persist it is harmless.
  }
}

export function loadLastSessionVerdict(now = Date.now()): SessionVerdict | null {
  try {
    const raw = localStorage.getItem(LAST_SESSION_VERDICT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredVerdict> | null;
    if (!parsed || parsed.version !== 1 || !isFiniteNumber(parsed.savedAt)) return null;
    if (now - parsed.savedAt > MAX_AGE_MS) return null;
    return parseVerdict(parsed.verdict);
  } catch {
    return null;
  }
}

export function clearLastSessionVerdict(): void {
  try {
    localStorage.removeItem(LAST_SESSION_VERDICT_KEY);
  } catch {
    // Nothing to clean up if storage is unavailable.
  }
}
