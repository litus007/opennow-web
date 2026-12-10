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

/** A short sample of one peer connection, read from `getStats()`. */
export interface CoopRawStats {
  packetsLost?: number;
  packetsSent?: number;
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
