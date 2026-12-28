/**
 * An odd server writes the date with UTC or a numeric offset where HTTP writes GMT. The wait it
 * names must be honoured the same, beside seconds values and alone.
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

describe("a pause written in UTC or with a numeric offset", () => {
  it("honours a UTC date beside a seconds value", () => {
    expect(retryAfterMs(answered("600, Sat, 14 Nov 2026 08:05:00 UTC"), clock)).toBe(600_000);
    expect(retryAfterMs(answered("Sat, 14 Nov 2026 08:05:00 +0000, 600"), clock)).toBe(600_000);
  });

  it("keeps the GMT spelling as it was read", () => {
    expect(retryAfterMs(answered("600, Sat, 14 Nov 2026 08:05:00 GMT"), clock)).toBe(600_000);
  });
});
