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
   * `stream` covers `/api/stream/...`.
   */
  groups?: Record<string, ApiRateLimitBudget>;
  /** Paths that never count, e.g. `/health` for the hosting health check. */
  exempt?: string[];
  now?: () => number;
}

export const DEFAULT_API_RATE_LIMIT: ApiRateLimitBudget = { limit: 120, windowMs: 60_000 };
export const DEFAULT_AUTH_RATE_LIMIT: ApiRateLimitBudget = { limit: 30, windowMs: 60_000 };
export const DEFAULT_STREAM_RATE_LIMIT: ApiRateLimitBudget = { limit: 10, windowMs: 60_000 };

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
    exempt: EXEMPT_PATHS,
  };
}

function firstSegment(path: string): string {
  return path.split("/").filter(Boolean)[0] ?? "";
}

function refuse(response: Response, budget: ApiRateLimitBudget): void {
  const retryAfterSeconds = Math.max(1, Math.ceil(budget.windowMs / 1000));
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
    const groupName = firstSegment(path);
    const groupBudget = groups[groupName];
    if (groupBudget && groupBudget.limit > 0 && !limiterFor(groupName, groupBudget).allow(address)) {
      refuse(response, groupBudget);
      return;
    }
    if (general.limit > 0 && !generalLimiter.allow(address)) {
      refuse(response, general);
      return;
    }
    next();
  };
}
