import { afterAll, describe, expect, it, vi } from "vitest";
import { retryAfterMsOf } from "../src/adapters/retrying-read.js";

/** The clock is fixed so the wait is measured from a known instant. */
const now = vi.spyOn(Date, "now");

function responseWithRetryAfter(value: string): Response {
  return new Response(null, { headers: { "retry-after": value } });
}

afterAll(() => {
  now.mockRestore();
});

describe("a bare HTTP asctime Retry-After", () => {
  it("reads a space-padded day as UTC, not as local time", () => {
    now.mockReturnValue(Date.UTC(2026, 11, 6, 8, 49, 30));
    const res = responseWithRetryAfter("Sun Dec  6 08:49:37 2026");
    expect(retryAfterMsOf(res)).toBe(7000);
  });

  it("still reads the full GMT form", () => {
    now.mockReturnValue(Date.UTC(2026, 11, 6, 8, 49, 30));
    const res = responseWithRetryAfter("Sun, 06 Dec 2026 08:49:37 GMT");
    expect(retryAfterMsOf(res)).toBe(7000);
  });
});