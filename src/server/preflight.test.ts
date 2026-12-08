import { describe, expect, it } from "vitest";

import { measureNvidiaLatency } from "./preflight";

describe("measureNvidiaLatency", () => {
  it("reports an unknown region host as unmeasured instead of probing the default", async () => {
    await expect(
      measureNvidiaLatency("https://example.com/", { allowDefaultFallback: false }),
    ).resolves.toEqual({ host: null, rttMs: null, samples: 0 });
  });

  it("rejects a non-https region URL the same way", async () => {
    await expect(
      measureNvidiaLatency("http://prod.cloudmatchbeta.nvidiagrid.net/", { allowDefaultFallback: false }),
    ).resolves.toEqual({ host: null, rttMs: null, samples: 0 });
  });
});
