/** A lowercase t or z in a date-time is still that clock: only the case of the two letters differs. */
import { describe, expect, it } from "vitest";
import { parseDateTime, parsePeriod } from "../src/ical/values.js";

describe("a lowercase clock in a date-time", () => {
  it("reads lowercase t and z like their uppercase twins", () => {
    const upper = parseDateTime("20261225T120000Z");
    expect(upper).not.toBeNull();
    for (const value of ["20261225t120000z", "20261225T120000z", "20261225t120000Z"]) {
      expect(parseDateTime(value)).toEqual(upper);
    }
    expect(parseDateTime("20261225t120000z")!.utc).toBe(true);
    expect(parseDateTime("20261225t120000z")!.wall.hour).toBe(12);
  });

  it("keeps the wall a clock with no zone, and rejects the wrong hour or trailing junk", () => {
    const floating = parseDateTime("20261225t120000");
    expect(floating).not.toBeNull();
    expect(floating!.utc).toBe(false);
    expect(floating!.wall).toEqual({ year: 2026, month: 12, day: 25, hour: 12, minute: 0, second: 0 });
    expect(parsePeriod("20261225t120000z/20261225t130000z")).toEqual(
      parsePeriod("20261225T120000Z/20261225T130000Z"),
    );
    expect(parseDateTime("20261225t250000")).toBeNull();
    expect(parseDateTime("20261225t120000zx")).toBeNull();
  });
});
