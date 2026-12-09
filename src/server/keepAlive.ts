/**
 * Render's free plan stops a web service after 15 minutes without traffic, and
 * the next visitor waits for the whole boot (about 30-60 seconds). While the
 * process runs, this touches its own public `/api/health` often enough that
 * the idle timer never fires, so the site answers at once.
 *
 * It cannot wake a service that already stopped: nothing runs then. If Render
 * still stops it, add an external monitor (see RENDER.md), which also alerts.
 */
import { alerts } from "./alerts";

export interface KeepAliveOptions {
  /** Public origin, e.g. `https://litsnow-web.onrender.com`. */
  origin: string;
  /** Gap between two touches; must stay under the host's idle timeout. */
  intervalMs: number;
  /** How long one touch may take. */
  timeoutMs?: number;
}

/** One touch every 10 minutes, safely under Render's 15-minute idle timeout. */
const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;
const MIN_INTERVAL_MS = 30_000;

/** Settings from the environment, or null when the keep-alive must stay off. */
export function keepAliveFromEnv(env: NodeJS.ProcessEnv = process.env): KeepAliveOptions | null {
  if (env.NODE_ENV !== "production") return null;
  if ((env.LITSNOW_KEEPALIVE ?? "").trim().toLowerCase() === "off") return null;
  const origin = (env.OPENNOW_ORIGIN || env.RENDER_EXTERNAL_URL || "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(origin)) return null;
  const requested = Number(env.LITSNOW_KEEPALIVE_INTERVAL_MS);
  const intervalMs =
    Number.isFinite(requested) && requested >= MIN_INTERVAL_MS ? requested : DEFAULT_INTERVAL_MS;
  return { origin, intervalMs };
}

/** True when `/api/health` answered 2xx. Any failure counts as "not awake". */
export async function pingHealth(
  origin: string,
  timeoutMs = 20_000,
  request: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await request(`${origin}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Touches the site now, then on every interval. Returns the stop function. */
export function startKeepAlive(options: KeepAliveOptions): () => void {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const minutes = Math.round(options.intervalMs / 60_000);
  let lastAnswer: boolean | null = null;

  const touch = async (): Promise<void> => {
    const ok = await pingHealth(options.origin, timeoutMs);
    const previous = lastAnswer;
    if (ok === previous) return;
    lastAnswer = ok;
    if (ok) console.log(`[KeepAlive] ${options.origin}/api/health answered; the instance stays awake.`);
    else console.warn(`[KeepAlive] ${options.origin}/api/health did not answer.`);
    // A healthy first touch is normal; only a change of state is worth a message.
    if (!ok) alerts.send("keepalive", `The site cannot reach itself at ${options.origin}/api/health, so it may fall asleep.`);
    else if (previous === false) alerts.send("keepalive", `The site reaches itself again at ${options.origin}/api/health.`);
  };

  void touch();
  const timer = setInterval(() => void touch(), options.intervalMs);
  timer.unref?.();
  console.log(`[KeepAlive] Touching ${options.origin}/api/health every ${minutes} min so the free instance never idles out.`);
  return () => clearInterval(timer);
}
