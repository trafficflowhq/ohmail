/**
 * A weekly series keeps all four of its Mondays when Outlook capitalizes the repeat types:
 * a capitalized pattern type, a capitalized range type, or both must read as the same rule
 * as the plain lower case pair.
 */
import { intlZones } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import { seriesOfRecord } from "../src/microsoft/convert.js";

const of = (patternType: string, rangeType: string) =>
  seriesOfRecord(
    {
      id: "team",
      type: "seriesMaster",
      originalStartTimeZone: "UTC",
      start: { dateTime: "2027-01-04T09:00:00", timeZone: "UTC" },
      end: { dateTime: "2027-01-04T10:00:00", timeZone: "UTC" },
      recurrence: {
        pattern: { type: patternType, daysOfWeek: ["Monday"] },
        range: { type: rangeType, numberOfOccurrences: 4 },
      },
    },
    intlZones(),
    Date.UTC(2027, 0, 1),
  );

const weekly = {
  item: {
    kind: "upsert",
    event: { rules: [{ rule: { freq: "WEEKLY", count: 4, byDay: [{ weekday: "MO" }] } }] },
  },
};

describe("the repeat types of a weekly series whatever their capital", () => {
  it("reads a capital pattern type", () => {
    expect(of("Weekly", "numbered")).toMatchObject(weekly);
  });

  it("reads a capital range type", () => {
    expect(of("weekly", "Numbered")).toMatchObject(weekly);
  });

  it("keeps the plain lower case pair equal to the same result", () => {
    expect(of("weekly", "numbered")).toMatchObject(weekly);
  });
});
