/**
 * A booking with a date start and a duration whose exact part covers a partial last day: the last
 * occupied day must stay in the window, a whole-day duration must not.
 */
import { describe, expect, it } from "vitest";
import { plainDate } from "../src/time/types.js";
import { DEFAULT_LIMITS, expandAll, readCalendar, seriesOf } from "../src/index.js";
import { oneEvent } from "./support.js";

const zones = { offsetAt: () => 0 };

const occurrencesInLastDay = (duration: string) => {
  const read = readCalendar(
    oneEvent(["DTSTART;VALUE=DATE:20260307", `DURATION:${duration}`]),
    DEFAULT_LIMITS,
  );
  if (!read.ok) throw new Error(`not read: ${read.reason}`);
  return expandAll(
    seriesOf(read.calendar.events, zones),
    { viewerZone: "UTC", startMs: Date.UTC(2026, 2, 8), endMs: Date.UTC(2026, 2, 9) },
    zones,
  ).occurrences;
};

describe("a date start with a duration over a partial last day", () => {
  it("keeps the booking through a day and a half", () => {
    const found = occurrencesInLastDay(`PT${36}H`);
    expect(found.length).toBe(1);
    expect(found[0]!.end).toEqual(plainDate(2026, 3, 9));
  });

  it("keeps the booking through one nominal day and a half", () => {
    const found = occurrencesInLastDay(`P${1}DT${12}H`);
    expect(found.length).toBe(1);
    expect(found[0]!.end).toEqual(plainDate(2026, 3, 9));
  });

  it("drops a duration of exactly one day", () => {
    expect(occurrencesInLastDay(`PT${24}H`).length).toBe(0);
  });
});
