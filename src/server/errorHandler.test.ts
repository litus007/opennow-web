import { describe, expect, it } from "vitest";

import { SessionError } from "./gfn/errorCodes";
import { errorPayload, httpStatusForError } from "./errorHandler";

function sessionError(overrides: Partial<ConstructorParameters<typeof SessionError>[0]> = {}): SessionError {
  return new SessionError({
    httpStatus: 200,
    statusCode: 3,
    gfnErrorCode: 3237093635,
    title: "Server Error",
    description: "A server error occurred. Please try again later.",
    ...overrides,
  });
}

describe("httpStatusForError", () => {
  it("maps a GFN session error to a valid HTTP status instead of 500", () => {
    const error = sessionError();
    const status = httpStatusForError(error);

    expect(status).not.toBe(500);
    expect(status).toBe(502);
    // The numeric code NVIDIA uses must never reach response.status().
    expect(error.statusCode).toBe(3);
    expect(status).toBeGreaterThanOrEqual(400);
    expect(status).toBeLessThan(600);
  });

  it("keeps a real HTTP status coming from CloudMatch", () => {
    expect(httpStatusForError(sessionError({ httpStatus: 429, statusCode: 0 }))).toBe(429);
  });

  it("asks for a fresh login when NVIDIA rejected the token", () => {
    expect(httpStatusForError(sessionError({ httpStatus: 200, gfnErrorCode: 3237093646 }))).toBe(401);
  });

  it("ignores a status code that is not an HTTP status", () => {
    expect(httpStatusForError(Object.assign(new Error("boom"), { statusCode: 3 }))).toBe(500);
    expect(httpStatusForError(Object.assign(new Error("nope"), { statusCode: 403 }))).toBe(403);
  });

  it("reports the upstream reason and code to the client", () => {
    expect(errorPayload(sessionError())).toEqual({
      error: "A server error occurred. Please try again later.",
      title: "Server Error",
      code: 3237093635,
    });
  });
});
