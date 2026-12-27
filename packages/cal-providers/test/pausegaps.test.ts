/**
 * A proxy may leave an empty field between the delays it lists. An empty field is not a delay and
 * does not spoil the line: the listed waits still count, and one complete delay reads as such too.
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

describe("empty fields between the listed pauses", () => {
  it("reads the longest wait across empty fields", () => {
    expect(retryAfterMs(answered("5, , 60"), clock)).toBe(60_000);
    expect(retryAfterMs(answered("120, 30,"), clock)).toBe(120_000);
    expect(retryAfterMs(answered(", 9,"), clock)).toBe(9_000);
  });

  it("keeps the weekday pairing with the date that follows", () => {
    expect(retryAfterMs(answered("Sat, 14 Nov 2026 08:05:00 GMT, 30"), clock)).toBe(300_000);
  });

  it("accepts one complete delay among the empty fields", () => {
    expect(retryAfterMs(answered("600, , 30"), clock)).toBe(600_000);
  });
});
