/**
 * How well the host's screen reaches one guest. The video goes device to
 * device over the local network, so the numbers come from the peer connection
 * itself: lost packets and round-trip time.
 */
export type CoopQuality = "good" | "fair" | "poor";

export interface CoopQualitySample {
  /** Share of packets lost on the way to the guest, in percent. */
  lossPercent: number;
  /** Round-trip time to the guest, in milliseconds. */
  rttMs: number;
}

/** Thresholds are loose on purpose: a short cable or a quiet Wi-Fi still looks fine. */
export function classifyCoopQuality(sample: CoopQualitySample): CoopQuality {
  if (!Number.isFinite(sample.lossPercent) || !Number.isFinite(sample.rttMs)) return "good";
  if (sample.lossPercent >= 5 || sample.rttMs >= 300) return "poor";
  if (sample.lossPercent >= 2 || sample.rttMs >= 150) return "fair";
  return "good";
}

/**
 * The host's own link, from the stream it receives. Nothing is known until the
 * first numbers arrive, and a silent report is not a good link.
 */
export function coopQualityFromStream(stats: { rttMs: number; packetLossPercent: number }): CoopQuality | null {
  if (!Number.isFinite(stats.rttMs) || !Number.isFinite(stats.packetLossPercent)) return null;
  if (stats.rttMs <= 0 && stats.packetLossPercent <= 0) return null;
  return classifyCoopQuality({ lossPercent: stats.packetLossPercent, rttMs: stats.rttMs });
}

/** A link that stays poor for this long is worth telling the host about. */
export const COOP_POOR_WARNING_MS = 8_000;

export interface CoopPoorTracker {
  /** When the poor stretch started, or null while the link is fine. */
  since: number | null;
  /** True once the warning has been raised for this stretch. */
  warned: boolean;
}

export const EMPTY_POOR_TRACKER: CoopPoorTracker = { since: null, warned: false };

/**
 * Follows one guest's link. One bad sample is normal, so the host is warned
 * only when the link stays poor for a while. The warning is raised once per
 * poor stretch, and one good sample clears it.
 */
export function trackCoopPoorLink(
  tracker: CoopPoorTracker,
  quality: CoopQuality,
  nowMs: number,
  warnAfterMs: number = COOP_POOR_WARNING_MS,
): { tracker: CoopPoorTracker; warnNow: boolean } {
  if (quality !== "poor") {
    return { tracker: EMPTY_POOR_TRACKER, warnNow: false };
  }
  const since = tracker.since ?? nowMs;
  const due = nowMs - since >= warnAfterMs;
  return { tracker: { since, warned: tracker.warned || due }, warnNow: due && !tracker.warned };
}

/** A short sample of one peer connection, read from `getStats()`. */
export interface CoopRawStats {
  packetsLost?: number;
  packetsSent?: number;
  packetsReceived?: number;
  roundTripTime?: number;
  bytesSent?: number;
  timestamp?: number;
}

/** One entry of an `RTCStatsReport`. */
export interface CoopStatEntry extends CoopRawStats {
  id?: string;
  type?: string;
  kind?: string;
  mediaType?: string;
  /** Points back to the outbound stat this remote report describes. */
  localId?: string;
  packetsReceived?: number;
  /** Round-trip time of the chosen pair, in seconds. */
  currentRoundTripTime?: number;
  state?: string;
  nominated?: boolean;
}

const isVideo = (entry: CoopStatEntry): boolean => (entry.kind ?? entry.mediaType) === "video";

/**
 * Picks the video counters of one report. The audio track has its own
 * `remote-inbound-rtp` entry, and its loss must not speak for the picture, so
 * the remote report follows the video sender through `localId`.
 */
export function pickCoopStats(entries: CoopStatEntry[]): { sent: CoopRawStats; remote: CoopRawStats } {
  const videoOutbound = entries.find((entry) => entry.type === "outbound-rtp" && isVideo(entry));
  const videoRemote = videoOutbound?.id
    ? entries.find((entry) => entry.type === "remote-inbound-rtp" && entry.localId === videoOutbound.id)
    : entries.find((entry) => entry.type === "remote-inbound-rtp" && isVideo(entry));
  return {
    sent: videoOutbound
      ? { packetsSent: videoOutbound.packetsSent, bytesSent: videoOutbound.bytesSent, timestamp: videoOutbound.timestamp }
      : {},
    remote: videoRemote
      ? { packetsLost: videoRemote.packetsLost, roundTripTime: videoRemote.roundTripTime, timestamp: videoRemote.timestamp }
      : {},
  };
}

/**
 * Picks the counters a guest needs: the video it receives and the round-trip
 * time of the pair in use. Its audio has a report of its own and is ignored.
 */
export function pickGuestCoopStats(entries: CoopStatEntry[]): { received: CoopRawStats; rttMs: number } {
  const inbound = entries.find((entry) => entry.type === "inbound-rtp" && isVideo(entry));
  const pair = entries.find((entry) => entry.type === "candidate-pair" && entry.state === "succeeded")
    ?? entries.find((entry) => entry.type === "candidate-pair" && entry.nominated === true);
  return {
    received: inbound ? { packetsReceived: inbound.packetsReceived, packetsLost: inbound.packetsLost } : {},
    rttMs: Math.round((pair?.currentRoundTripTime ?? 0) * 1000),
  };
}

/**
 * A guest measures loss against what it should have received: the packets that
 * arrived plus the ones that did not.
 */
export function readGuestQuality(
  current: CoopRawStats,
  previous: CoopRawStats | undefined,
  rttMs: number,
): CoopQualitySample {
  const received = Math.max(0, (current.packetsReceived ?? 0) - (previous?.packetsReceived ?? 0));
  const lost = Math.max(0, (current.packetsLost ?? 0) - (previous?.packetsLost ?? 0));
  const total = received + lost;
  return { lossPercent: total > 0 ? (lost / total) * 100 : 0, rttMs };
}

/**
 * Turns the counters of one report into a quality sample. Counters only grow,
 * so the loss rate is the change since the previous report, not the total.
 */
export function readCoopQuality(stats: CoopRawStats, previous?: CoopRawStats): CoopQualitySample {
  const sent = stats.packetsSent ?? 0;
  const lost = stats.packetsLost ?? 0;
  const previousSent = previous?.packetsSent ?? 0;
  const previousLost = previous?.packetsLost ?? 0;
  const deltaSent = Math.max(0, sent - previousSent);
  const deltaLost = Math.max(0, lost - previousLost);
  const lossPercent = deltaSent > 0 ? (deltaLost / deltaSent) * 100 : 0;
  const rttMs = Math.round((stats.roundTripTime ?? 0) * 1000);
  return { lossPercent, rttMs };
}
