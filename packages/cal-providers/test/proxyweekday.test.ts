/**
 * A proxy in front of an older calendar may write the pause date in a shorter or looser spelling:
 * the weekday field and the date after it must still join, whatever the case or spacing.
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

describe("weekday and date in looser spellings joined to a seconds pause", () => {
  it("takes the longest when the joined date reads at either side", () => {
    expect(retryAfterMs(answered("600, Sat, 14-Nov-26 08:05:00 GMT"), clock)).toBe(600_000);
    expect(retryAfterMs(answered("Sat, 14-Nov-26 08:05:00 GMT, 600"), clock)).toBe(600_000);
    expect(retryAfterMs(answered("600, sat, 14 nov 2026 08:05:00 GMT"), clock)).toBe(600_000);
    expect(retryAfterMs(answered("sat, 14 nov 2026 08:05:00 GMT, 600"), clock)).toBe(600_000);
  });

  it("keeps the short spelling read alone as it was read", () => {
    expect(retryAfterMs(answered("Sat, 14-Nov-26 08:05:00 GMT"), clock)).toBe(300_000);
  });
});
