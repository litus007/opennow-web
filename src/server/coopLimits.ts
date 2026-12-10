/**
 * Small limits for the co-op relay. A room code is short, so the relay must not
 * let one machine open rooms without end or guess codes without end. Everything
 * lives in memory and resets with the process.
 */
export interface CoopLimiter {
  /** True when this hit is inside the limit. Every call counts as a hit. */
  allow(key: string): boolean;
  /** Hits left in the current window. */
  remaining(key: string): number;
  /** How long until a hit is forgotten, so a refusal can say the real wait. */
  retryAfterMs(key: string): number;
}

export interface CoopLimiterOptions {
  limit: number;
  windowMs: number;
  now?: () => number;
}

/** Sliding window: forgets a hit when it is older than the window. */
export function createWindowLimiter(options: CoopLimiterOptions): CoopLimiter {
  const limit = Math.max(1, Math.floor(options.limit));
  const windowMs = Math.max(1, Math.floor(options.windowMs));
  const now = options.now ?? (() => Date.now());
  const hits = new Map<string, number[]>();

  const recent = (key: string): number[] => {
    const current = now();
    const kept = (hits.get(key) ?? []).filter((at) => current - at < windowMs);
    if (kept.length === 0) hits.delete(key);
    else hits.set(key, kept);
    return kept;
  };

  return {
    allow(key) {
      // Keep the map bounded when many addresses come and go.
      if (hits.size > 5_000) {
        for (const other of [...hits.keys()]) recent(other);
      }
      const kept = recent(key);
      if (kept.length >= limit) return false;
      kept.push(now());
      hits.set(key, kept);
      return true;
    },
    remaining(key) {
      return Math.max(0, limit - recent(key).length);
    },
    retryAfterMs(key) {
      const kept = recent(key);
      // Only a full window makes the caller wait; one more hit fits otherwise.
      if (kept.length < limit) return 0;
      // Hits are in order, so the oldest one frees the first slot.
      return Math.max(0, kept[0] + windowMs - now());
    },
  };
}

export interface CoopCounter {
  /** True when the slot was free and is now taken. */
  add(key: string): boolean;
  remove(key: string): void;
  count(key: string): number;
}

/** Counts open sockets per key, so one address cannot hold every slot. */
export function createCounter(limit: number): CoopCounter {
  const max = Math.max(1, Math.floor(limit));
  const counts = new Map<string, number>();

  return {
    add(key) {
      const current = counts.get(key) ?? 0;
      if (current >= max) return false;
      counts.set(key, current + 1);
      return true;
    },
    remove(key) {
      const current = counts.get(key) ?? 0;
      if (current <= 1) counts.delete(key);
      else counts.set(key, current - 1);
    },
    count(key) {
      return counts.get(key) ?? 0;
    },
  };
}

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const IPV6 = /^[0-9a-f:]+$/i;

function cleanAddress(raw: string | string[] | undefined): string | null {
  let value = (Array.isArray(raw) ? raw[0] : raw ?? "").trim();
  if (!value) return null;
  if (value.startsWith("[")) {
    const end = value.indexOf("]");
    value = end === -1 ? value.slice(1) : value.slice(1, end);
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(value)) {
    value = value.slice(0, value.lastIndexOf(":"));
  } else {
    value = value.replace(/^::ffff:/, "");
  }
  if (IPV4.test(value)) {
    const parts = value.split(".").map(Number);
    return parts.every((part) => part <= 255) ? value : null;
  }
  return value.includes(":") && IPV6.test(value) ? value : null;
}

/**
 * The address of the visitor. A client can write any `X-Forwarded-For` it
 * likes and Render only appends to it, so that header proves nothing. Behind
 * Render, Cloudflare sets `CF-Connecting-IP` and Render sets `True-Client-IP`;
 * both replace what the client sent. Without either, trust only the socket:
 * every visitor shares no address and gets its own limits.
 */
export function forwardedClientIp(headers: Record<string, string | string[] | undefined>, remote?: string): string {
  return (
    cleanAddress(headers["cf-connecting-ip"])
    ?? cleanAddress(headers["true-client-ip"])
    ?? cleanAddress(remote)
    ?? "unknown"
  );
}
