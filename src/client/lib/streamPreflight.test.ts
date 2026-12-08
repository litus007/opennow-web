import { describe, expect, it } from "vitest";

import {
  formatResolution,
  isLowerProfile,
  LAUNCH_WARNING_PATH_RTT_MS,
  PREFLIGHT_PROFILES,
  profileIdForLatency,
  recommendProfile,
  shouldWarnAboutLatency,
} from "./streamPreflight";

describe("profileIdForLatency", () => {
  it("keeps the top profile up to its limit", () => {
    expect(profileIdForLatency(6)).toBe("high");
    expect(profileIdForLatency(45)).toBe("high");
  });

  it("drops exactly one step past each limit", () => {
    expect(profileIdForLatency(46)).toBe("balanced");
    expect(profileIdForLatency(80)).toBe("balanced");
    expect(profileIdForLatency(81)).toBe("light");
    expect(profileIdForLatency(130)).toBe("light");
    expect(profileIdForLatency(131)).toBe("minimal");
  });

  it("treats an unknown latency as the floor", () => {
    expect(profileIdForLatency(null)).toBe("minimal");
  });
});

describe("recommendProfile", () => {
  it("needs the bandwidth as well as the latency", () => {
    expect(recommendProfile(30, 100).id).toBe("high");
    expect(recommendProfile(30, 20).id).toBe("balanced");
    expect(recommendProfile(30, 10).id).toBe("light");
    expect(recommendProfile(30, 3).id).toBe("minimal");
  });

  it("never offers more than the latency allows", () => {
    expect(recommendProfile(200, 100).id).toBe("minimal");
    expect(recommendProfile(null, 100).id).toBe("minimal");
    expect(recommendProfile(90, 100).id).toBe("light");
  });

  it("is monotonic: a slower path never gets a better profile", () => {
    const order = ["high", "balanced", "light", "minimal"];
    let previous = -1;
    for (const rtt of [10, 46, 81, 131, 300]) {
      const index = order.indexOf(recommendProfile(rtt, 100).id);
      expect(index).toBeGreaterThanOrEqual(previous);
      previous = index;
    }
  });
});

describe("isLowerProfile", () => {
  it("only says yes when the candidate really is lower", () => {
    expect(isLowerProfile("light", "high")).toBe(true);
    expect(isLowerProfile("high", "high")).toBe(false);
    expect(isLowerProfile("high", "light")).toBe(false);
  });
});

describe("shouldWarnAboutLatency", () => {
  it("starts at the threshold, not before", () => {
    expect(LAUNCH_WARNING_PATH_RTT_MS).toBe(90);
    expect(shouldWarnAboutLatency(LAUNCH_WARNING_PATH_RTT_MS - 1, false)).toBe(false);
    expect(shouldWarnAboutLatency(LAUNCH_WARNING_PATH_RTT_MS, false)).toBe(true);
    expect(shouldWarnAboutLatency(240, false)).toBe(true);
  });

  it("stays quiet without a measurement or after a dismissal", () => {
    expect(shouldWarnAboutLatency(null, false)).toBe(false);
    expect(shouldWarnAboutLatency(Number.POSITIVE_INFINITY, false)).toBe(false);
    expect(shouldWarnAboutLatency(240, true)).toBe(false);
  });
});

describe("PREFLIGHT_PROFILES", () => {
  it("lowers quality as it moves down the ladder", () => {
    const ladder = ["high", "balanced", "light", "minimal"] as const;
    for (let index = 1; index < ladder.length; index += 1) {
      const previous = PREFLIGHT_PROFILES[ladder[index - 1]!];
      const current = PREFLIGHT_PROFILES[ladder[index]!];
      expect(current.maxBitrateMbps).toBeLessThan(previous.maxBitrateMbps);
      const previousPixels = previous.resolution.split("x").reduce((total, part) => total * Number(part), 1);
      const currentPixels = current.resolution.split("x").reduce((total, part) => total * Number(part), 1);
      expect(currentPixels).toBeLessThanOrEqual(previousPixels);
    }
  });

  it("formats a resolution with the multiplication sign", () => {
    expect(formatResolution("3840x2160")).toBe("3840×2160");
  });
});
