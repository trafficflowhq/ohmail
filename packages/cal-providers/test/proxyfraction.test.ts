/**
 * A busy calendar server may name a pause in fractional seconds (Retry-After like "1.5" or
 * "3.125"). Those must be read as a fraction of a second, not as a date, and a joined list must
 * keep its longest wait.
 */
import { describe, expect, it } from "vitest";
import { retryAfterMs, type HttpResponse } from "../src/request/index.js";

const answered = (value: string | null): HttpResponse => ({
  arrived: true,
  status: 429,
  header: (name) => (name.toLowerCase() === "retry-after" ? value : null),
  body: new Uint8Array(),
  location: null,
  url: "https://feeds.example.test/",
  hops: 0,
});
const clock = { now: () => Date.parse("2026-11-14T08:00:00Z") };

describe("fractional seconds in a pause", () => {
  it("reads a fractional delay as milliseconds of a second", () => {
    expect(retryAfterMs(answered("1.5"), clock)).toBe(1500);
    expect(retryAfterMs(answered("0.250"), clock)).toBe(250);
    expect(retryAfterMs(answered("2"), clock)).toBe(2000);
    expect(retryAfterMs(answered("3.125"), clock)).toBe(3125);
    expect(retryAfterMs(answered("0.0005"), clock)).toBe(1);
  });

  it("keeps whole seconds and dates as they were, and takes the longest in a list", () => {
    const date = "Sat, 14 Nov 2026 08:05:00 GMT";
    expect(retryAfterMs(answered("600"), clock)).toBe(600_000);
    expect(retryAfterMs(answered(`600, ${date}`), clock)).toBe(600_000);
    expect(retryAfterMs(answered("2, 3.125"), clock)).toBe(3125);
  });
});
