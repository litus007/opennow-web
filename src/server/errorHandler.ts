/**
 * Turns whatever a route threw into a valid HTTP response.
 *
 * `SessionError` mirrors NVIDIA's payload, where `statusCode` is NVIDIA's own
 * code (3 = internal timeout, 4 = internal error...). Passing that number to
 * `response.status()` throws and every upstream hiccup surfaced as a bare 500,
 * so the mapping lives here and is covered by a test.
 */

import { SessionError } from "./gfn/errorCodes";

export interface ErrorPayload {
  error: string;
  title?: string;
  code?: number;
}

const isHttpStatus = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 400 && value < 600;

export function httpStatusForError(error: unknown): number {
  if (error instanceof SessionError) {
    if (error.needsReauth()) return 401;
    if (isHttpStatus(error.httpStatus)) return error.httpStatus;
    // CloudMatch answered with an error of its own, or with HTTP 200 and a
    // non-success requestStatus: that is a bad upstream, not our crash.
    return 502;
  }

  if (error && typeof error === "object" && "statusCode" in error) {
    const { statusCode } = error as { statusCode?: unknown };
    if (isHttpStatus(statusCode)) return statusCode;
  }

  return 500;
}

export function errorPayload(error: unknown): ErrorPayload {
  const message = error instanceof Error ? error.message : "Unexpected server error.";
  if (error instanceof SessionError) {
    return { error: message, title: error.title, code: error.gfnErrorCode };
  }
  return { error: message };
}
