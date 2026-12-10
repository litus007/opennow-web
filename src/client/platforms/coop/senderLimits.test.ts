import { describe, expect, it, vi } from "vitest";

import { capEncoding, COOP_MAX_VIDEO_BITRATE, limitSender } from "./senderLimits";

function params(encodings: Array<{ maxBitrate?: number }> = [{}]): RTCRtpSendParameters {
  return { encodings, transactionId: "t" } as unknown as RTCRtpSendParameters;
}

describe("sender bitrate cap", () => {
  it("sets the ceiling on the encoding and reports the change", () => {
    const value = params();

    expect(capEncoding(value, COOP_MAX_VIDEO_BITRATE)).toBe(true);
    expect(value.encodings[0].maxBitrate).toBe(COOP_MAX_VIDEO_BITRATE);
  });

  it("does nothing when the ceiling is already there", () => {
    const value = params([{ maxBitrate: COOP_MAX_VIDEO_BITRATE }]);

    expect(capEncoding(value, COOP_MAX_VIDEO_BITRATE)).toBe(false);
  });

  it("reaches every encoding of a simulcast sender", () => {
    const value = params([{}, { maxBitrate: 1_000_000 }]);

    expect(capEncoding(value, 4_000_000)).toBe(true);
    expect(value.encodings.map((encoding) => encoding.maxBitrate)).toEqual([4_000_000, 4_000_000]);
  });

  it("waits when the browser has no encodings yet", () => {
    expect(capEncoding(params([]), 1_000_000)).toBe(false);
  });

  it("refuses a ceiling that is not a positive number", () => {
    const value = params();

    expect(capEncoding(value, 0)).toBe(false);
    expect(capEncoding(value, Number.NaN)).toBe(false);
    expect(value.encodings[0].maxBitrate).toBeUndefined();
  });

  it("applies the cap through the sender and swallows a refusal", async () => {
    const paramsValue = params();
    const sender = {
      getParameters: () => paramsValue,
      setParameters: vi.fn(async () => undefined),
    } as unknown as RTCRtpSender;

    await expect(limitSender(sender, 2_000_000)).resolves.toBe(true);
    expect(sender.setParameters).toHaveBeenCalledTimes(1);

    const failing = {
      getParameters: () => params(),
      setParameters: vi.fn(async () => {
        throw new Error("InvalidStateError");
      }),
    } as unknown as RTCRtpSender;
    await expect(limitSender(failing, 2_000_000)).resolves.toBe(false);
  });
});
