/**
 * A stay that starts on a floating clock at an hour and ends on a day keeps its days until that
 * day's midnight, so it still reaches the days between.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, expandAll, intlZones, readCalendar, seriesOf } from "../src/index.js";
import { oneEvent } from "./support.js";

const occurrenceEnd = (endLine: string) => {
  const read = readCalendar(oneEvent(["DTSTART:20270601T180000", endLine]), DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`not read: ${read.reason}`);
  const zones = intlZones();
  const expansion = expandAll(
    seriesOf(read.calendar.events, zones),
    { viewerZone: "UTC", startMs: Date.UTC(2027, 5, 3), endMs: Date.UTC(2027, 5, 4) },
    zones,
  );
  expect(expansion.occurrences.length).toBe(1);
  return expansion.occurrences[0]!.end;
};

describe("a floating arrival with a day end", () => {
  it("keeps the stay until the day's midnight", () => {
    expect(occurrenceEnd("DTEND;VALUE=DATE:20270605")).toEqual({
      kind: "floating",
      wall: { year: 2027, month: 6, day: 5, hour: 0, minute: 0, second: 0 },
    });
  });

  it("reads a midnight clock end the same", () => {
    expect(occurrenceEnd("DTEND:20270605T000000")).toEqual({
      kind: "floating",
      wall: { year: 2027, month: 6, day: 5, hour: 0, minute: 0, second: 0 },
    });
  });
});
