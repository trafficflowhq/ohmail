/**
 * How long an answer asks to be left alone, when the server pads the number: leading zeros, more
 * digits than the old reading allowed, and a run of nines past any ceiling. The sister file covers
 * the ordinary readings; here only the padded and overflowing shapes, on the same stand-in answer
 * and clock.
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

describe("a padded retry delay", () => {
  it("reads every run of digits as seconds, leading zeros and overflow alike", () => {
    expect(retryAfterMs(answered("  0000000120  "), clock)).toBe(120_000);
    expect(retryAfterMs(answered("0000000000"), clock)).toBe(0);
    expect(retryAfterMs(answered("9999999999"), clock)).toBe(86_400_000);
    expect(retryAfterMs(answered("9".repeat(400)), clock, 5000)).toBe(5000);
  });

  it("keeps dates, nothing and unreadable words on the paths they were on", () => {
    expect(retryAfterMs(answered("Sat, 14 Nov 2026 08:05:00 GMT"), clock)).toBe(300_000);
    expect(retryAfterMs(answered("Sat, 14 Nov 2026 07:00:00 GMT"), clock)).toBe(0);
    expect(retryAfterMs(answered(null), clock)).toBeNull();
    expect(retryAfterMs(answered("soon"), clock)).toBeNull();
  });
});
