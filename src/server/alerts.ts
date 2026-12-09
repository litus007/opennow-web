/**
 * Pushes a short message to a chat webhook when something breaks, so nobody
 * has to watch `/api/health` by hand. A webhook needs no account and no
 * dependency: one HTTPS POST with a JSON body (Discord, Slack and Google Chat
 * all accept one of the two fields below).
 */
export interface AlertOptions {
  /** Chat webhook URL, e.g. `https://discord.com/api/webhooks/…`. */
  webhook: string;
  /** How long the same message stays quiet after it went out once. */
  cooldownMs?: number;
  /** Name that starts every message, e.g. the public origin. */
  source?: string;
  timeoutMs?: number;
}

export interface Alerter {
  /** Sends a message once per key and message; something new goes out at once. */
  send(key: string, message: string): void;
}

const DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;
const MIN_COOLDOWN_MS = 60_000;

/** Settings from the environment, or null when no alert must be sent. */
export function alertOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): AlertOptions | null {
  const webhook = (env.LITSNOW_ALERT_WEBHOOK ?? "").trim();
  // HTTPS only, except a local receiver while developing.
  const local = /^http:\/\/(?:127\.0\.0\.1|localhost)[:/]/i.test(webhook);
  if (!local && !/^https:\/\//i.test(webhook)) return null;
  const requested = Number(env.LITSNOW_ALERT_COOLDOWN_MS);
  const cooldownMs =
    Number.isFinite(requested) && requested >= MIN_COOLDOWN_MS ? requested : DEFAULT_COOLDOWN_MS;
  const source = (env.OPENNOW_ORIGIN || env.RENDER_EXTERNAL_URL || "Litsnow Web").trim().replace(/\/+$/, "");
  return { webhook, cooldownMs, source };
}

export function createAlerter(options: AlertOptions, request: typeof fetch = fetch): Alerter {
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const last = new Map<string, { message: string; at: number }>();

  return {
    send(key, message) {
      const now = Date.now();
      const previous = last.get(key);
      if (previous && previous.message === message && now - previous.at < cooldownMs) return;
      last.set(key, { message, at: now });

      const text = `[${options.source ?? "Litsnow Web"}] ${message}`;
      void request(options.webhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Discord reads `content`; Slack and Google Chat read `text`.
        body: JSON.stringify({ content: text, text }),
        signal: AbortSignal.timeout(timeoutMs),
      })
        .then((response) => {
          if (!response.ok) {
            console.warn(`[Alert] The webhook answered ${response.status}; the alert was not delivered.`);
          }
        })
        .catch((error: unknown) => {
          console.warn("[Alert] Could not reach the webhook.", error instanceof Error ? error.message : error);
        });
    },
  };
}

/** The process-wide alerter. It does nothing when no webhook is configured. */
export const alerts: Alerter = (() => {
  const options = alertOptionsFromEnv();
  if (!options) return { send() {} };
  console.log(
    `[Alert] Failures go to the configured webhook, repeated at most every ${Math.round((options.cooldownMs ?? DEFAULT_COOLDOWN_MS) / 60_000)} min.`,
  );
  return createAlerter(options);
})();
