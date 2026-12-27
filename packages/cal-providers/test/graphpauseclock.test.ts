/**
 * A pause may name the time as a bare English date with no zone, the shape a server's asctime
 * leaves behind. That date is UTC; read as host local it turns a five-minute wait into hours.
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
const clockAt = (iso: string) => ({ now: () => Date.parse(iso) });
const saturdayInNovember = clockAt("2026-11-14T08:00:00Z");

describe("a pause naming an unzoned date", () => {
  it("reads a bare weekday date as UTC, not as the host's own zone", () => {
    expect(retryAfterMs(answered("Sat Nov 14 08:05:00 2026"), saturdayInNovember)).toBe(300_000);
  });

  it("takes the longest across a seconds value and a bare weekday date", () => {
    expect(retryAfterMs(answered("600, Sat Nov 14 08:05:00 2026"), saturdayInNovember)).toBe(600_000);
  });

  it("reads a space-padded day and keeps the zoned shape as before", () => {
    expect(retryAfterMs(answered("Sat Nov  7 08:05:00 2026"), clockAt("2026-11-07T08:00:00Z"))).toBe(300_000);
    expect(retryAfterMs(answered("Sat, 14 Nov 2026 08:05:00 GMT"), saturdayInNovember)).toBe(300_000);
  });
});
