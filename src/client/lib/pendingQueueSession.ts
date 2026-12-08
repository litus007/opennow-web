/**
 * Remembers the session a launch is waiting on, so reloading the page while a
 * rig is still queued does not lose the place: the app can offer to resume that
 * same session instead of creating a new one.
 */

import type { SessionInfo } from "@shared/gfn";

export const PENDING_QUEUE_LOCALSTORAGE_KEY = "opennow.pendingQueueSession.v1";
/** A queue slot older than this is not worth resuming. */
export const PENDING_QUEUE_MAX_AGE_MS = 30 * 60 * 1000;

export interface PendingQueueSession {
  version: 1;
  savedAt: number;
  gameId: string | null;
  gameTitle: string;
  session: SessionInfo;
}

export interface PendingQueueInput {
  session: SessionInfo;
  gameId: string | null;
  gameTitle: string;
}

export function savePendingQueueSession(input: PendingQueueInput, now = Date.now()): PendingQueueSession {
  const entry: PendingQueueSession = { version: 1, savedAt: now, ...input };
  try {
    localStorage.setItem(PENDING_QUEUE_LOCALSTORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Storage can be full or disabled; resuming after a reload just is not offered.
  }
  return entry;
}

export function loadPendingQueueSession(now = Date.now()): PendingQueueSession | null {
  try {
    const raw = localStorage.getItem(PENDING_QUEUE_LOCALSTORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingQueueSession>;
    if (parsed.version !== 1) return null;
    const session = parsed.session as Partial<SessionInfo> | undefined;
    if (!session || typeof session.sessionId !== "string" || typeof session.serverIp !== "string") return null;
    if (typeof parsed.savedAt !== "number" || now - parsed.savedAt > PENDING_QUEUE_MAX_AGE_MS) return null;
    // Only a session that is still waiting for a rig is worth offering.
    if (session.status !== 1) return null;
    return {
      version: 1,
      savedAt: parsed.savedAt,
      gameId: typeof parsed.gameId === "string" ? parsed.gameId : null,
      gameTitle: typeof parsed.gameTitle === "string" ? parsed.gameTitle : "",
      session: parsed.session as SessionInfo,
    };
  } catch {
    return null;
  }
}

export function clearPendingQueueSession(): void {
  try {
    localStorage.removeItem(PENDING_QUEUE_LOCALSTORAGE_KEY);
  } catch {
    // ignore
  }
}
