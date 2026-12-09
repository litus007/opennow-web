import { afterEach, describe, expect, it, vi } from "vitest";

import { keepAliveFromEnv, pingHealth, startKeepAlive } from "./keepAlive";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("keep-alive settings", () => {
  it("stays off outside production and when switched off", () => {
    expect(keepAliveFromEnv({ NODE_ENV: "development", OPENNOW_ORIGIN: "https://web.example" })).toBeNull();
    expect(
      keepAliveFromEnv({
        NODE_ENV: "production",
        OPENNOW_ORIGIN: "https://web.example",
        LITSNOW_KEEPALIVE: "off",
      }),
    ).toBeNull();
    expect(keepAliveFromEnv({ NODE_ENV: "production" })).toBeNull();
  });

  it("uses the public origin and a 10-minute gap by default", () => {
    expect(keepAliveFromEnv({ NODE_ENV: "production", RENDER_EXTERNAL_URL: "https://web.example/" })).toEqual({
      origin: "https://web.example",
      intervalMs: 600_000,
    });
    expect(
      keepAliveFromEnv({
        NODE_ENV: "production",
        OPENNOW_ORIGIN: "https://visits.example",
        RENDER_EXTERNAL_URL: "https://web.example",
        LITSNOW_KEEPALIVE_INTERVAL_MS: "120000",
      }),
    ).toEqual({ origin: "https://visits.example", intervalMs: 120_000 });
  });

  it("ignores a gap too small to be useful", () => {
    expect(
      keepAliveFromEnv({
        NODE_ENV: "production",
        OPENNOW_ORIGIN: "https://web.example",
        LITSNOW_KEEPALIVE_INTERVAL_MS: "5",
      })?.intervalMs,
    ).toBe(600_000);
  });
});

describe("keep-alive touches", () => {
  it("reports a failed touch as a failure instead of throwing", async () => {
    const request = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });

    expect(await pingHealth("https://web.example", 1000, request as unknown as typeof fetch)).toBe(false);
    expect(request).toHaveBeenCalledWith(
      "https://web.example/api/health",
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it("keeps touching the site and stops when asked", async () => {
    const request = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", request);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const stop = startKeepAlive({ origin: "https://web.example", intervalMs: 10, timeoutMs: 500 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    stop();
    const calls = request.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(calls).toBeGreaterThan(1);
    expect(request.mock.calls.length).toBe(calls);
  });
});
