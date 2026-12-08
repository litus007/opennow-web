import { afterEach, describe, expect, it, vi } from "vitest";

import { clearNvidiaLatencyCache, measureNvidiaLatency } from "./preflight";

afterEach(() => {
  clearNvidiaLatencyCache();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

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

  it("probes a region once and reuses the result, so a region sweep does not hammer NVIDIA", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const region = "https://cache-check-1.nvidiagrid.net/";
    const first = await measureNvidiaLatency(region);
    const second = await measureNvidiaLatency(region);

    expect(first.host).toBe("cache-check-1.nvidiagrid.net");
    expect(second).toEqual(first);
    // One warm-up plus three samples, not eight probes for two calls.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("shares one probe between callers that ask for the same region at once", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const region = "https://cache-check-2.nvidiagrid.net/";
    const [left, right] = await Promise.all([
      measureNvidiaLatency(region),
      measureNvidiaLatency(region),
    ]);

    expect(left).toEqual(right);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("measures a region again once the cached value is older than a minute", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers({ toFake: ["Date"] });

    const region = "https://cache-check-3.nvidiagrid.net/";
    vi.setSystemTime(new Date("2026-12-08T10:00:00.000Z"));
    await measureNvidiaLatency(region);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    vi.setSystemTime(new Date("2026-12-08T10:01:05.000Z"));
    await measureNvidiaLatency(region);
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });
});
