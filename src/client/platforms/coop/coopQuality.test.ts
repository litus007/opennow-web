import { describe, expect, it } from "vitest";

import { classifyCoopQuality, readCoopQuality } from "./coopQuality";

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

  it("reports no loss when nothing was sent yet", () => {
    const sample = readCoopQuality({ packetsSent: 0, packetsLost: 3 });

    expect(sample.lossPercent).toBe(0);
    expect(sample.rttMs).toBe(0);
    expect(classifyCoopQuality(sample)).toBe("good");
  });
});
