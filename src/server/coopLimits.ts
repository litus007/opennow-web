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

/**
 * The address of the visitor. Render and most proxies put the client address
 * first in `X-Forwarded-For`; a direct connection falls back to the socket.
 */
export function forwardedClientIp(headers: Record<string, string | string[] | undefined>, remote?: string): string {
  const raw = headers["x-forwarded-for"];
  const value = (Array.isArray(raw) ? raw[0] : raw ?? "").split(",")[0]?.trim();
  if (value) return value;
  return remote?.trim() || "unknown";
}
