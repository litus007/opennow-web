import { afterEach, describe, expect, it, vi } from "vitest";

import { api, isRetryableRequestError, RateLimitError, rateLimitWaitSeconds } from "./api";
import { t } from "./i18n";
import { toLaunchErrorState } from "./lib/sessionState";

function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
    json: async () => body,
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api rate limit answers", () => {
  it("says how long to wait, with the seconds of the answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(429, {
      error: "Too many requests. Try again in 7 seconds.",
      retryAfterSeconds: 7,
    })));

    const error = await api("/api/stream/poll", { method: "POST" }).catch((caught) => caught);

    expect(error).toBeInstanceOf(RateLimitError);
    expect(error.status).toBe(429);
    expect(error.message).toBe("Too many requests. Wait 7 seconds and try again.");
    expect(rateLimitWaitSeconds(error)).toBe(7);
  });

  it("reads the Retry-After header when the body has no seconds", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(429, { error: "Too many requests." }, { "retry-after": "45" })));

    const error = await api("/api/stream/poll", { method: "POST" }).catch((caught) => caught);

    expect(error.message).toBe("Too many requests. Wait 45 seconds and try again.");
    expect(rateLimitWaitSeconds(error)).toBe(45);
  });

  it("falls back to a minute when nothing says how long", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(429, {})));

    const error = await api("/api/stream/poll", { method: "POST" }).catch((caught) => caught);

    expect(rateLimitWaitSeconds(error)).toBe(60);
  });

  it("does not report a rate limit for another error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(502, { error: "Upstream timeout." })));

    const error = await api("/api/bootstrap").catch((caught) => caught);

    expect(error).not.toBeInstanceOf(RateLimitError);
    expect(error.message).toBe("Upstream timeout.");
    expect(rateLimitWaitSeconds(error)).toBeNull();
    expect(isRetryableRequestError(error)).toBe(true);
  });

  it("treats a rate limit as a pause, not as a retryable glitch", () => {
    expect(isRetryableRequestError(new RateLimitError(10))).toBe(false);
  });

  it("shows the wait on the launch screen instead of a generic error", () => {
    const state = toLaunchErrorState(t, new RateLimitError(12), "queue");

    expect(state.title).toBe("Too many requests");
    expect(state.description).toBe("Too many requests. Wait 12 seconds and try again.");
  });
});
