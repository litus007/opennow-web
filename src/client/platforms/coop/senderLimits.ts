/**
 * A guest watches over Wi-Fi, so the shared video must stay inside a budget.
 * The host asks the browser to keep each sender under a bitrate; the browser
 * may send less when the network needs it, never more.
 */
export const COOP_MAX_VIDEO_BITRATE = 6_000_000;
export const COOP_MAX_AUDIO_BITRATE = 128_000;

/**
 * Sets a ceiling on every encoding of a sender. Returns true when it changed
 * something. A browser that has not negotiated yet has no encodings, and the
 * caller tries again later.
 */
export function capEncoding(params: RTCRtpSendParameters, maxBitrate: number): boolean {
  if (!Number.isFinite(maxBitrate) || maxBitrate <= 0) return false;
  const encodings = params.encodings;
  if (!Array.isArray(encodings) || encodings.length === 0) return false;
  let changed = false;
  for (const encoding of encodings) {
    if (encoding.maxBitrate === maxBitrate) continue;
    encoding.maxBitrate = maxBitrate;
    changed = true;
  }
  return changed;
}

/** Applies the cap to a sender, safely: a closed peer must not throw here. */
export async function limitSender(sender: RTCRtpSender, maxBitrate: number): Promise<boolean> {
  try {
    if (typeof sender.getParameters !== "function" || typeof sender.setParameters !== "function") return false;
    const params = sender.getParameters();
    if (!capEncoding(params, maxBitrate)) return false;
    await sender.setParameters(params);
    return true;
  } catch {
    // Some browsers refuse before the first offer; the caller retries.
    return false;
  }
}
