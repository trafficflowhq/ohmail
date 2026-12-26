/**
 * A server and a proxy may each ask for a pause in one Retry-After line: seconds and whole dates
 * together, or date after date. When every field reads, the longest wait is taken; a single date
 * keeps the reading it had.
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

describe("seconds and dates together in one pause", () => {
  const date = "Sat, 14 Nov 2026 08:05:00 GMT";

  it("takes the longest across a seconds value and a date", () => {
    expect(retryAfterMs(answered(`600, ${date}`), clock)).toBe(600_000);
    expect(retryAfterMs(answered(`${date}, Sat, 14 Nov 2026 08:01:00 GMT`), clock)).toBe(300_000);
  });

  it("keeps a single date and a padded seconds list as they were read", () => {
    expect(retryAfterMs(answered(date), clock)).toBe(300_000);
    expect(retryAfterMs(answered("002, 8, 03"), clock, 5000)).toBe(5000);
  });
});
