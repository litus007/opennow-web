import { afterEach, describe, expect, it, vi } from "vitest";

import { alertOptionsFromEnv, createAlerter } from "./alerts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("alert settings", () => {
  it("stays off without an https webhook", () => {
    expect(alertOptionsFromEnv({})).toBeNull();
    expect(alertOptionsFromEnv({ LITSNOW_ALERT_WEBHOOK: "http://hooks.example/1" })).toBeNull();
    expect(
      alertOptionsFromEnv({
        LITSNOW_ALERT_WEBHOOK: "https://hooks.example/1",
        OPENNOW_ORIGIN: "https://web.example/",
      }),
    ).toEqual({ webhook: "https://hooks.example/1", cooldownMs: 1_800_000, source: "https://web.example" });
  });

  it("uses the service name when no origin is set", () => {
    expect(
      alertOptionsFromEnv({
        LITSNOW_ALERT_WEBHOOK: "https://hooks.example/1",
        RENDER_EXTERNAL_URL: "https://web.example",
      })?.source,
    ).toBe("https://web.example");
  });
});

describe("alerter", () => {
  it("posts one message that Discord, Slack and Google Chat can read", async () => {
    const request = vi.fn(async () => new Response("ok", { status: 200 }));
    const alerter = createAlerter(
      { webhook: "https://hooks.example/1", source: "https://web.example" },
      request as unknown as typeof fetch,
    );

    alerter.send("sessions", "Sessions are not saved: no permission on the table.");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://hooks.example/1");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      content: "[https://web.example] Sessions are not saved: no permission on the table.",
      text: "[https://web.example] Sessions are not saved: no permission on the table.",
    });
  });

  it("stays quiet on the same message, and tells when something new happens", async () => {
    const request = vi.fn(async () => new Response("ok", { status: 200 }));
    const alerter = createAlerter(
      { webhook: "https://hooks.example/1", cooldownMs: 60_000 },
      request as unknown as typeof fetch,
    );

    alerter.send("sessions", "Sessions are not saved: no permission on the table.");
    alerter.send("sessions", "Sessions are not saved: no permission on the table.");
    alerter.send("sessions", "Sessions are saved again.");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(request).toHaveBeenCalledTimes(2);
  });

  it("repeats a message once the cooldown is over", async () => {
    vi.useFakeTimers();
    const request = vi.fn(async () => new Response("ok", { status: 200 }));
    const alerter = createAlerter(
      { webhook: "https://hooks.example/1", cooldownMs: 60_000 },
      request as unknown as typeof fetch,
    );

    alerter.send("sessions", "Sessions are not saved.");
    vi.advanceTimersByTime(61_000);
    alerter.send("sessions", "Sessions are not saved.");
    await vi.advanceTimersByTimeAsync(0);

    expect(request).toHaveBeenCalledTimes(2);
  });

  it("reports a webhook that answers an error without throwing", async () => {
    const request = vi.fn(async () => new Response("no", { status: 404 }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const alerter = createAlerter(
      { webhook: "https://hooks.example/1" },
      request as unknown as typeof fetch,
    );

    alerter.send("sessions", "Sessions are not saved.");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(warn.mock.calls.some((call) => String(call[0]).includes("answered 404"))).toBe(true);
  });
});
