/**
 * A provider may ask for a pause as a pair of numbers, seconds after a comma. Both waits are
 * honoured: the longer of the two is taken, however the pair is ordered or padded. Dates and
 * single values keep the reading they had.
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

describe("a pair of delays in one answer", () => {
  it("takes the longer of two seconds values", () => {
    expect(retryAfterMs(answered("5, 10"), clock)).toBe(10_000);
    expect(retryAfterMs(answered("120, 30"), clock)).toBe(120_000);
    expect(retryAfterMs(answered("30, 120"), clock)).toBe(120_000);
  });

  it("takes the longer of three values, padded, and holds it at a ceiling", () => {
    expect(retryAfterMs(answered(" 002, 8, 03 "), clock, 5000)).toBe(5000);
  });

  it("keeps a date out of the pair reading", () => {
    expect(retryAfterMs(answered("Sat, 14 Nov 2026 08:05:00 GMT"), clock)).toBe(300_000);
  });
});
