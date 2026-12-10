import type { Request, RequestHandler, Response } from "express";

import { createWindowLimiter, forwardedClientIp, type CoopLimiter } from "./coopLimits";

/**
 * A budget of requests for one address in one window.
 */
export interface ApiRateLimitBudget {
  limit: number;
  windowMs: number;
}

export interface ApiRateLimitOptions {
  /** The budget every `/api` request spends. `limit: 0` turns the limit off. */
  general?: ApiRateLimitBudget;
  /**
   * Tighter budgets by first path segment: `auth` covers `/api/auth/...`,
   * `stream` covers `/api/stream/...`. A request that matches `paths` uses only
   * that budget, not the group one.
   */
  groups?: Record<string, ApiRateLimitBudget>;
  /**
   * Budgets for one exact path, e.g. `/stream/poll`. The launch screen polls it
   * every couple of seconds, so it needs more room than the rest of the stream
   * calls and must not use up their budget.
   */
  paths?: Record<string, ApiRateLimitBudget>;
  /** Paths that never count, e.g. `/health` for the hosting health check. */
  exempt?: string[];
  now?: () => number;
}

export const DEFAULT_API_RATE_LIMIT: ApiRateLimitBudget = { limit: 120, windowMs: 60_000 };
export const DEFAULT_AUTH_RATE_LIMIT: ApiRateLimitBudget = { limit: 30, windowMs: 60_000 };
export const DEFAULT_STREAM_RATE_LIMIT: ApiRateLimitBudget = { limit: 10, windowMs: 60_000 };
/** A launch polls every two seconds or so, and waits in a queue for minutes. */
export const DEFAULT_POLL_RATE_LIMIT: ApiRateLimitBudget = { limit: 120, windowMs: 60_000 };

/** Health is polled by the host and by the keep-alive ping; it must always answer. */
const EXEMPT_PATHS = ["/health", "/health/store"];

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/**
 * Reads the limits from the environment, so a busy day can be tuned without a
 * code change. `LITSNOW_API_RATE_LIMIT=0` turns the general limit off.
 */
export function apiRateLimitFromEnv(env: NodeJS.ProcessEnv = process.env): ApiRateLimitOptions {
  return {
    general: {
      limit: positiveInteger(env.LITSNOW_API_RATE_LIMIT, DEFAULT_API_RATE_LIMIT.limit),
      windowMs: 60_000,
    },
    groups: {
      auth: {
        limit: positiveInteger(env.LITSNOW_API_AUTH_LIMIT, DEFAULT_AUTH_RATE_LIMIT.limit),
        windowMs: 60_000,
      },
      stream: {
        limit: positiveInteger(env.LITSNOW_API_STREAM_LIMIT, DEFAULT_STREAM_RATE_LIMIT.limit),
        windowMs: 60_000,
      },
    },
    paths: {
      "/stream/poll": {
        limit: positiveInteger(env.LITSNOW_API_POLL_LIMIT, DEFAULT_POLL_RATE_LIMIT.limit),
        windowMs: 60_000,
      },
    },
    exempt: EXEMPT_PATHS,
  };
}

function firstSegment(path: string): string {
  return path.split("/").filter(Boolean)[0] ?? "";
}

/**
 * How long this address must wait: the time until the oldest spent hit leaves
 * the window, which is often much less than the whole window.
 */
function waitSeconds(limiter: CoopLimiter, address: string, budget: ApiRateLimitBudget): number {
  const remainingMs = limiter.retryAfterMs(address);
  return Math.max(1, Math.ceil((remainingMs > 0 ? remainingMs : budget.windowMs) / 1000));
}

function refuse(response: Response, retryAfterSeconds: number): void {
  response.setHeader("Retry-After", String(retryAfterSeconds));
  response.status(429).json({
    error: `Too many requests. Try again in ${retryAfterSeconds} seconds.`,
    retryAfterSeconds,
  });
}

/**
 * Stops one address from flooding `/api`. Every request costs a token from its
 * group budget (auth, stream) and from the general one. The address comes from
 * the same trusted headers the co-op relay uses, because `X-Forwarded-For` can
 * be forged.
 */
export function createApiRateLimit(options: ApiRateLimitOptions = {}): RequestHandler {
  const general = options.general ?? DEFAULT_API_RATE_LIMIT;
  const groups = options.groups ?? {};
  const paths = options.paths ?? {};
  const exempt = new Set(options.exempt ?? EXEMPT_PATHS);
  const generalLimiter: CoopLimiter = createWindowLimiter({ ...general, now: options.now });
  const groupLimiters = new Map<string, CoopLimiter>();

  const limiterFor = (name: string, budget: ApiRateLimitBudget): CoopLimiter => {
    const existing = groupLimiters.get(name);
    if (existing) return existing;
    const created = createWindowLimiter({ ...budget, now: options.now });
    groupLimiters.set(name, created);
    return created;
  };

  return (request: Request, response: Response, next): void => {
    // A preflight request carries no work; it must not spend the budget.
    if (request.method === "OPTIONS" || general.limit <= 0) {
      next();
      return;
    }
    const path = request.path || "/";
    if (exempt.has(path)) {
      next();
      return;
    }

    const address = forwardedClientIp(
      request.headers as Record<string, string | string[] | undefined>,
      request.socket?.remoteAddress,
    );
    // An exact path wins: a poll is frequent by design and has its own budget.
    const pathBudget = paths[path];
    if (pathBudget) {
      const limiter = pathBudget.limit > 0 ? limiterFor(`path:${path}`, pathBudget) : null;
      if (limiter && !limiter.allow(address)) {
        refuse(response, waitSeconds(limiter, address, pathBudget));
        return;
      }
    } else {
      const groupName = firstSegment(path);
      const groupBudget = groups[groupName];
      const limiter = groupBudget && groupBudget.limit > 0 ? limiterFor(groupName, groupBudget) : null;
      if (limiter && groupBudget && !limiter.allow(address)) {
        refuse(response, waitSeconds(limiter, address, groupBudget));
        return;
      }
    }
    if (general.limit > 0 && !generalLimiter.allow(address)) {
      refuse(response, waitSeconds(generalLimiter, address, general));
      return;
    }
    next();
  };
}
