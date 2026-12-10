import { describe, expect, it } from "vitest";

import { createCounter, createWindowLimiter, forwardedClientIp } from "./coopLimits";

describe("co-op limits", () => {
  it("allows hits up to the limit and refuses the next one", () => {
    const limiter = createWindowLimiter({ limit: 3, windowMs: 1_000 });

    expect([limiter.allow("ip"), limiter.allow("ip"), limiter.allow("ip")]).toEqual([true, true, true]);
    expect(limiter.allow("ip")).toBe(false);
    expect(limiter.remaining("ip")).toBe(0);
  });

  it("counts each address apart", () => {
    const limiter = createWindowLimiter({ limit: 1, windowMs: 1_000 });

    expect(limiter.allow("one")).toBe(true);
    expect(limiter.allow("two")).toBe(true);
    expect(limiter.allow("one")).toBe(false);
  });

  it("forgets a hit once the window has passed", () => {
    let now = 0;
    const limiter = createWindowLimiter({ limit: 1, windowMs: 1_000, now: () => now });

    expect(limiter.allow("ip")).toBe(true);
    expect(limiter.allow("ip")).toBe(false);
    now += 1_001;
    expect(limiter.allow("ip")).toBe(true);
    expect(limiter.remaining("ip")).toBe(0);
  });

  it("says when the oldest hit leaves the window", () => {
    let now = 0;
    const limiter = createWindowLimiter({ limit: 2, windowMs: 60_000, now: () => now });

    expect(limiter.retryAfterMs("ip")).toBe(0);
    limiter.allow("ip");
    expect(limiter.retryAfterMs("ip")).toBe(0);
    now = 10_000;
    limiter.allow("ip");
    expect(limiter.retryAfterMs("ip")).toBe(50_000);
    now = 20_000;
    expect(limiter.retryAfterMs("ip")).toBe(40_000);
  });

  it("holds open sockets per address and gives the slot back", () => {
    const counter = createCounter(2);

    expect(counter.add("ip")).toBe(true);
    expect(counter.add("ip")).toBe(true);
    expect(counter.add("ip")).toBe(false);
    expect(counter.count("ip")).toBe(2);

    counter.remove("ip");
    expect(counter.count("ip")).toBe(1);
    expect(counter.add("ip")).toBe(true);

    counter.remove("ip");
    counter.remove("ip");
    expect(counter.count("ip")).toBe(0);
  });

  it("reads the address Cloudflare sets, not a client header", () => {
    expect(forwardedClientIp({ "cf-connecting-ip": "203.0.113.5" }, "10.0.0.1")).toBe("203.0.113.5");
    expect(forwardedClientIp({ "true-client-ip": "198.51.100.7" }, "10.0.0.1")).toBe("198.51.100.7");
    expect(forwardedClientIp({ "cf-connecting-ip": "203.0.113.5", "true-client-ip": "198.51.100.7" })).toBe("203.0.113.5");
  });

  it("ignores a forged X-Forwarded-For", () => {
    expect(forwardedClientIp({ "x-forwarded-for": "1.2.3.4, 203.0.113.5" }, "10.0.0.1")).toBe("10.0.0.1");
  });

  it("falls back to the socket and rejects a value that is not an address", () => {
    expect(forwardedClientIp({}, "127.0.0.1")).toBe("127.0.0.1");
    expect(forwardedClientIp({ "cf-connecting-ip": "not-an-address" }, "[::1]:4432")).toBe("::1");
    expect(forwardedClientIp({})).toBe("unknown");
  });
});
