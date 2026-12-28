import { describe, expect, it } from "vitest";
import { listedRetryMs } from "../src/drain-policy.js";

const now = Date.UTC(2026, 10, 14, 8);
const secondsMs = (s: string): number | null => (/^\d+$/.test(s) ? Number(s) * 1000 : null);

describe("listed Retry-After with a colon in the numeric offset", () => {
  it("reads the seconds beside a date whose offset carries a colon, in both orders", () => {
    const date = "Sat, 14 Nov 2026 09:05:00 +01:00";
    expect(listedRetryMs(`600, ${date}`, now, secondsMs)).toBe(600_000);
    expect(listedRetryMs(`${date}, 600`, now, secondsMs)).toBe(600_000);
  });

  it("still reads the plain GMT spelling beside a listed delay", () => {
    expect(listedRetryMs("600, Sat, 14 Nov 2026 08:05:00 GMT", now, secondsMs)).toBe(600_000);
  });
});