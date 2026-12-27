import { describe, expect, it } from "vitest";
import { dateStamp } from "../src/stamp.js";
import {
  formattedFields, zonedDayNumber, zonedFields, zonedInstant, zonedWeekday,
} from "../src/zone.js";

/**
 * Imported letters carry dates in the early years, and `Date.UTC` remaps integer years 0-99 to
 * 1900+year: a stamp read at UTC noon said "1 Jan 1901" for year one and "31 Dec 1999" for year
 * ninety-nine. The wall clock must read the year that was imported.
 */

describe("imported letter dates in the early years", () => {
  it("the first of January in year one stamps as 1 Jan 1", () => {
    const d = new Date("0001-01-01T12:00:00Z");
    expect(dateStamp(d, "UTC", "en")).toBe("1 Jan 1");
  });

  it("the last of December in year ninety-nine keeps its year, day number and weekday", () => {
    const d = new Date("0099-12-31T12:00:00Z");
    expect(dateStamp(d, "UTC", "en")).toBe("31 Dec 99");
    expect(zonedDayNumber(d, "UTC")).toBe(-683004);
    expect(zonedWeekday(d, "UTC")).toBe(4);
  });

  for (const iso of ["0099-12-31T12:00:00Z", "2026-12-26T12:00:00Z"]) {
    it(`${iso} reads as the platform reads it and mints back to itself`, () => {
      const d = new Date(iso);
      const f = zonedFields(d, "UTC");
      expect(f).toEqual(formattedFields(d, "UTC"));
      const back = zonedInstant(
        { year: f.year, month: f.month, day: f.day, hour: f.hour, minute: f.minute, second: f.second },
        "UTC",
      );
      expect(back.getTime()).toBe(d.getTime());
    });
  }
});