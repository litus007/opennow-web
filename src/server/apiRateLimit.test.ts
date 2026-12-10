import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";

import { apiRateLimitFromEnv, createApiRateLimit, type ApiRateLimitOptions } from "./apiRateLimit";

function request(path: string, address = "203.0.113.5", method = "GET", headers: Record<string, string> = {}): Request {
  return {
    method,
    path,
    headers,
    socket: { remoteAddress: address },
  } as unknown as Request;
}

function response(): Response & { statusCode: number; body: unknown; headers: Record<string, string> } {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    setHeader(name: string, value: string) {
      res.headers[name.toLowerCase()] = value;
      return res;
    },
    json(payload: unknown) {
      res.body = payload;
      return res;
    },
  };
  return res as unknown as Response & { statusCode: number; body: unknown; headers: Record<string, string> };
}

function run(handler: ReturnType<typeof createApiRateLimit>, req: Request) {
  const res = response();
  const next = vi.fn();
  handler(req, res, next);
  return { res, next };
}

const tight: ApiRateLimitOptions = {
  general: { limit: 3, windowMs: 60_000 },
  groups: { auth: { limit: 1, windowMs: 60_000 } },
  exempt: ["/health"],
};

describe("api rate limit", () => {
  it("lets requests through until the budget is spent", () => {
    const handler = createApiRateLimit(tight);

    expect(run(handler, request("/library")).next).toHaveBeenCalledTimes(1);
    expect(run(handler, request("/library")).next).toHaveBeenCalledTimes(1);
    expect(run(handler, request("/library")).next).toHaveBeenCalledTimes(1);
  });

  it("answers 429 with a wait time once the budget is gone", () => {
    const handler = createApiRateLimit(tight);
    for (let index = 0; index < 3; index += 1) run(handler, request("/library"));

    const { res, next } = run(handler, request("/library"));

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(res.headers["retry-after"]).toBe("60");
    expect(res.body).toMatchObject({ retryAfterSeconds: 60 });
  });

  it("says only the time that is left in the window", () => {
    let now = 0;
    const handler = createApiRateLimit({
      general: { limit: 2, windowMs: 60_000 },
      now: () => now,
    });

    run(handler, request("/library"));
    now = 5_000;
    run(handler, request("/library"));
    now = 45_000;
    const { res, next } = run(handler, request("/library"));

    expect(next).not.toHaveBeenCalled();
    expect(res.headers["retry-after"]).toBe("15");
    expect(res.body).toMatchObject({ retryAfterSeconds: 15 });
  });

  it("keeps one budget for each address", () => {
    const handler = createApiRateLimit(tight);
    for (let index = 0; index < 3; index += 1) run(handler, request("/library", "198.51.100.9"));

    const { next } = run(handler, request("/library", "198.51.100.9"));
    const other = run(handler, request("/library", "203.0.113.5"));

    expect(next).not.toHaveBeenCalled();
    expect(other.next).toHaveBeenCalled();
  });

  it("uses the address the proxy sets, not a forged X-Forwarded-For", () => {
    const handler = createApiRateLimit(tight);
    for (let index = 0; index < 3; index += 1) run(handler, request("/library"));

    const forged = run(
      handler,
      request("/library", "203.0.113.5", "GET", { "x-forwarded-for": "10.0.0.7" }),
    );

    expect(forged.next).not.toHaveBeenCalled();
  });

  it("believes CF-Connecting-IP, which a client cannot choose", () => {
    const handler = createApiRateLimit(tight);
    for (let index = 0; index < 3; index += 1) run(handler, request("/library"));

    const other = run(handler, request("/library", "10.0.0.1", "GET", { "cf-connecting-ip": "198.51.100.77" }));

    expect(other.next).toHaveBeenCalled();
  });

  it("never counts a health check", () => {
    const handler = createApiRateLimit(tight);

    for (let index = 0; index < 10; index += 1) run(handler, request("/health"));
    const { next } = run(handler, request("/library"));

    expect(next).toHaveBeenCalled();
  });

  it("spends a tighter budget on auth and stream calls", () => {
    const handler = createApiRateLimit(tight);

    expect(run(handler, request("/auth/qr/start", "203.0.113.5", "POST")).next).toHaveBeenCalled();
    const second = run(handler, request("/auth/qr/start", "203.0.113.5", "POST"));

    expect(second.next).not.toHaveBeenCalled();
    expect(second.res.statusCode).toBe(429);
  });

  it("does not count a preflight request", () => {
    const handler = createApiRateLimit(tight);

    for (let index = 0; index < 10; index += 1) run(handler, request("/library", "203.0.113.5", "OPTIONS"));
    const { next } = run(handler, request("/library"));

    expect(next).toHaveBeenCalled();
  });

  it("forgets the budget when the window passes", () => {
    let now = 0;
    const handler = createApiRateLimit({ ...tight, general: { limit: 1, windowMs: 1_000 }, now: () => now });
    run(handler, request("/library"));
    expect(run(handler, request("/library")).next).not.toHaveBeenCalled();

    now += 1_001;
    expect(run(handler, request("/library")).next).toHaveBeenCalled();
  });

  it("can be turned off with a zero limit", () => {
    const handler = createApiRateLimit({ general: { limit: 0, windowMs: 60_000 } });

    for (let index = 0; index < 20; index += 1) {
      expect(run(handler, request("/library")).next).toHaveBeenCalled();
    }
  });

  it("keeps polling during a launch after the stream budget is spent", () => {
    const handler = createApiRateLimit({
      general: { limit: 1_000, windowMs: 60_000 },
      groups: { stream: { limit: 3, windowMs: 60_000 } },
      paths: { "/stream/poll": { limit: 120, windowMs: 60_000 } },
    });

    for (let index = 0; index < 3; index += 1) {
      expect(run(handler, request("/stream/create", "203.0.113.5", "POST")).next).toHaveBeenCalled();
    }
    expect(run(handler, request("/stream/create", "203.0.113.5", "POST")).next).not.toHaveBeenCalled();

    // A launch polls every couple of seconds; it must not be the next refusal.
    for (let index = 0; index < 60; index += 1) {
      expect(run(handler, request("/stream/poll", "203.0.113.5", "POST")).next).toHaveBeenCalled();
    }
  });

  it("gives the poll its own ceiling", () => {
    const handler = createApiRateLimit({
      general: { limit: 1_000, windowMs: 60_000 },
      paths: { "/stream/poll": { limit: 3, windowMs: 60_000 } },
    });

    for (let index = 0; index < 3; index += 1) {
      expect(run(handler, request("/stream/poll", "203.0.113.5", "POST")).next).toHaveBeenCalled();
    }
    const refused = run(handler, request("/stream/poll", "203.0.113.5", "POST"));

    expect(refused.next).not.toHaveBeenCalled();
    expect(refused.res.statusCode).toBe(429);
    // The rest of the stream calls still have their own budget.
    expect(run(handler, request("/stream/stop", "203.0.113.5", "POST")).next).toHaveBeenCalled();
  });

  it("reads the budgets from the environment", () => {
    const options = apiRateLimitFromEnv({
      LITSNOW_API_RATE_LIMIT: "300",
      LITSNOW_API_AUTH_LIMIT: "5",
      LITSNOW_API_STREAM_LIMIT: "2",
    } as NodeJS.ProcessEnv);

    expect(options.general?.limit).toBe(300);
    expect(options.groups?.auth.limit).toBe(5);
    expect(options.groups?.stream.limit).toBe(2);
    expect(options.paths?.["/stream/poll"].limit).toBe(120);
    expect(options.exempt).toContain("/health");
  });

  it("keeps the defaults when the environment says nothing", () => {
    const options = apiRateLimitFromEnv({} as NodeJS.ProcessEnv);

    expect(options.general?.limit).toBe(120);
    expect(options.groups?.auth.limit).toBe(30);
    expect(options.groups?.stream.limit).toBe(10);
    expect(options.paths?.["/stream/poll"].limit).toBe(120);
  });

  it("lets the poll budget be raised from the environment", () => {
    const options = apiRateLimitFromEnv({ LITSNOW_API_POLL_LIMIT: "300" } as NodeJS.ProcessEnv);

    expect(options.paths?.["/stream/poll"].limit).toBe(300);
  });
});
