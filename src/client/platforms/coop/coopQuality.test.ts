import { describe, expect, it } from "vitest";

import {
  classifyCoopQuality,
  coopQualityFromStream,
  EMPTY_POOR_TRACKER,
  trackCoopPoorLink,
  pickCoopStats,
  pickGuestCoopStats,
  readCoopQuality,
  readGuestQuality,
  type CoopStatEntry,
} from "./coopQuality";

describe("coop link quality", () => {
  it("calls a quiet link good", () => {
    expect(classifyCoopQuality({ lossPercent: 0, rttMs: 20 })).toBe("good");
    expect(classifyCoopQuality({ lossPercent: 1.9, rttMs: 149 })).toBe("good");
  });

  it("calls a link with some loss fair", () => {
    expect(classifyCoopQuality({ lossPercent: 2, rttMs: 20 })).toBe("fair");
    expect(classifyCoopQuality({ lossPercent: 0, rttMs: 150 })).toBe("fair");
  });

  it("calls a bad link poor", () => {
    expect(classifyCoopQuality({ lossPercent: 6, rttMs: 20 })).toBe("poor");
    expect(classifyCoopQuality({ lossPercent: 0, rttMs: 300 })).toBe("poor");
  });

  it("reads loss from the change between two reports", () => {
    const previous = { packetsSent: 1_000, packetsLost: 0 };
    const sample = readCoopQuality({ packetsSent: 1_200, packetsLost: 4, roundTripTime: 0.08 }, previous);

    expect(sample.lossPercent).toBeCloseTo(2);
    expect(sample.rttMs).toBe(80);
    expect(classifyCoopQuality(sample)).toBe("fair");
  });

  it("does not let the audio report speak for the video", () => {
    const entries: CoopStatEntry[] = [
      { id: "O-A", type: "outbound-rtp", kind: "audio", packetsSent: 500 },
      { id: "O-V", type: "outbound-rtp", kind: "video", packetsSent: 900, bytesSent: 90_000 },
      { id: "R-A", type: "remote-inbound-rtp", localId: "O-A", packetsLost: 300, roundTripTime: 200 },
      { id: "R-V", type: "remote-inbound-rtp", localId: "O-V", packetsLost: 0, roundTripTime: 0.02 },
    ];

    const { sent, remote } = pickCoopStats(entries);

    expect(sent.packetsSent).toBe(900);
    expect(remote.packetsLost).toBe(0);
    expect(remote.roundTripTime).toBe(0.02);
    expect(classifyCoopQuality(readCoopQuality({ ...sent, ...remote }))).toBe("good");
  });

  it("keeps the audio report out when the video one is missing", () => {
    const entries: CoopStatEntry[] = [
      { id: "O-V", type: "outbound-rtp", kind: "video", packetsSent: 100 },
      { id: "R-A", type: "remote-inbound-rtp", localId: "O-A", packetsLost: 50 },
    ];

    const { remote } = pickCoopStats(entries);

    expect(remote.packetsLost).toBeUndefined();
    expect(readCoopQuality({ packetsSent: 0 }).lossPercent).toBe(0);
  });

  it("reads the video a guest receives and the delay of the pair in use", () => {
    const entries: CoopStatEntry[] = [
      { id: "I-A", type: "inbound-rtp", kind: "audio", packetsReceived: 100, packetsLost: 80 },
      { id: "I-V", type: "inbound-rtp", kind: "video", packetsReceived: 900, packetsLost: 100 },
      { id: "P-OLD", type: "candidate-pair", state: "failed", currentRoundTripTime: 0.5 },
      { id: "P-OK", type: "candidate-pair", state: "succeeded", currentRoundTripTime: 0.02 },
    ];

    const { received, rttMs } = pickGuestCoopStats(entries);
    const sample = readGuestQuality(received, { packetsReceived: 450, packetsLost: 50 }, rttMs);

    expect(received.packetsReceived).toBe(900);
    expect(rttMs).toBe(20);
    // 50 lost out of 450 + 50 since the last report.
    expect(sample.lossPercent).toBeCloseTo(10);
    expect(classifyCoopQuality(sample)).toBe("poor");
  });

  it("calls a guest link good when nothing is lost", () => {
    const sample = readGuestQuality({ packetsReceived: 300, packetsLost: 0 }, { packetsReceived: 100, packetsLost: 0 }, 25);

    expect(sample.lossPercent).toBe(0);
    expect(classifyCoopQuality(sample)).toBe("good");
  });

  it("reads the host's own link from its stream numbers", () => {
    expect(coopQualityFromStream({ rttMs: 0, packetLossPercent: 0 })).toBeNull();
    expect(coopQualityFromStream({ rttMs: 20, packetLossPercent: 0 })).toBe("good");
    expect(coopQualityFromStream({ rttMs: 40, packetLossPercent: 2.5 })).toBe("fair");
    expect(coopQualityFromStream({ rttMs: 0, packetLossPercent: 6 })).toBe("poor");
  });

  it("warns the host only after the link stays bad for a while", () => {
    const first = trackCoopPoorLink(EMPTY_POOR_TRACKER, "poor", 1_000, 8_000);

    expect(first.warnNow).toBe(false);
    expect(first.tracker).toEqual({ since: 1_000, warned: false });

    const soon = trackCoopPoorLink(first.tracker, "poor", 5_000, 8_000);

    expect(soon.warnNow).toBe(false);
    expect(soon.tracker.warned).toBe(false);

    const due = trackCoopPoorLink(soon.tracker, "poor", 9_000, 8_000);

    expect(due.warnNow).toBe(true);
    expect(due.tracker.warned).toBe(true);
  });

  it("warns once per bad stretch", () => {
    const due = trackCoopPoorLink({ since: 1_000, warned: false }, "poor", 9_000, 8_000);
    const again = trackCoopPoorLink(due.tracker, "poor", 12_000, 8_000);

    expect(again.warnNow).toBe(false);
    expect(again.tracker.warned).toBe(true);
  });

  it("clears the warning when the link recovers", () => {
    const recovered = trackCoopPoorLink({ since: 1_000, warned: true }, "good", 20_000, 8_000);

    expect(recovered.warnNow).toBe(false);
    expect(recovered.tracker).toEqual(EMPTY_POOR_TRACKER);
  });

  it("reports no loss when nothing was sent yet", () => {
    const sample = readCoopQuality({ packetsSent: 0, packetsLost: 3 });

    expect(sample.lossPercent).toBe(0);
    expect(sample.rttMs).toBe(0);
    expect(classifyCoopQuality(sample)).toBe("good");
  });
});
