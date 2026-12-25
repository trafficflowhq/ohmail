/**
 * A zone name may carry a bar (Studio|West). The stored key joins zone, clock and `false` with bars
 * between; reading it back must take the zone up to the anchored clock suffix, embedded bars and all,
 * and the guards that refuse an unknown zone or a wrong clock stay.
 */
import { describe, expect, it } from "vitest";
import { keyTimeOf, namesOccurrence, recurrenceKeyOf, recurrenceKeyString } from "../src/recur/key.js";
import { wall, zoned } from "../src/time/types.js";
import { intlZones } from "../src/time/zones.js";

const ZURICH = "Europe/Zurich";
const BARRED = "Studio|West";

describe("a recurrence key whose zone carries a bar", () => {
  it("writes, reads back and matches a barred zone", () => {
    const zones = intlZones();
    const key = recurrenceKeyString(recurrenceKeyOf(zoned(wall(2026, 11, 20, 9, 30), BARRED), zones));
    expect(key).toBe(`${BARRED}|20261120T0930|false`);
    expect(keyTimeOf(key, null)).toEqual({ kind: "zoned", wall: wall(2026, 11, 20, 9, 30), tzid: BARRED });
    // A half past eight in the morning UTC is a half past nine in Zurich.
    expect(namesOccurrence(key, String(Date.UTC(2026, 10, 20, 8, 30)), ZURICH, zones)).toBe(true);
  });

  it("a barred-zone key still misses the wrong clock", () => {
    const zones = intlZones();
    const key = `${BARRED}|20261120T0930|false`;
    expect(namesOccurrence(key, String(Date.UTC(2026, 10, 20, 9, 30)), ZURICH, zones)).toBe(false);
  });

  it("a plain zone without a bar round-trips as before", () => {
    const zones = intlZones();
    const key = recurrenceKeyString(recurrenceKeyOf(zoned(wall(2026, 11, 20, 9, 30), "Studio West"), zones));
    expect(key).toBe("Studio West|20261120T0930|false");
    expect(keyTimeOf(key, null)).toEqual({
      kind: "zoned",
      wall: wall(2026, 11, 20, 9, 30),
      tzid: "Studio West",
    });
  });
});
