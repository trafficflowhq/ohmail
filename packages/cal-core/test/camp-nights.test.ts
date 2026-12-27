/**
 * A whole-day start expanded with an end that keeps a clock reading: the end still counts whole days,
 * midnight stays exclusive and a partial last day counts as a day.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, expandAll, readCalendar, seriesOf } from "../src/index.js";
import { oneEvent } from "./support.js";

const zones = { offsetAt: () => 0 };

const firstOccurrenceEnd = (endLine: string) => {
  const read = readCalendar(oneEvent(["DTSTART;VALUE=DATE:20270601", endLine]), DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`not read: ${read.reason}`);
  const expansion = expandAll(
    seriesOf(read.calendar.events, zones),
    { viewerZone: "UTC", startMs: Date.UTC(2027, 5, 3), endMs: Date.UTC(2027, 5, 4) },
    zones,
  );
  expect(expansion.occurrences.length).toBe(1);
  return expansion.occurrences[0]!.end;
};

describe("a whole-day start with a clock end", () => {
  it("keeps midnight exclusive", () => {
    expect(firstOccurrenceEnd("DTEND:20270605T000000")).toEqual({
      kind: "date",
      year: 2027,
      month: 6,
      day: 5,
    });
  });

  it("counts a partial last day", () => {
    expect(firstOccurrenceEnd("DTEND:20270605T120000")).toEqual({
      kind: "date",
      year: 2027,
      month: 6,
      day: 6,
    });
  });

  it("keeps a whole-day end the same", () => {
    expect(firstOccurrenceEnd("DTEND;VALUE=DATE:20270605")).toEqual({
      kind: "date",
      year: 2027,
      month: 6,
      day: 5,
    });
  });
});
