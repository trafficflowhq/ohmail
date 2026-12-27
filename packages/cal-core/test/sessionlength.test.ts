/**
 * A blank DURATION line before the real one must not blind the reader: the first duration that
 * reads wins, as it already does for DTSTART and DTEND.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, readCalendar } from "../src/index.js";
import { endOf, lengthOf } from "../src/recur/span.js";
import { oneEvent } from "./support.js";

const zones = { offsetAt: () => 0 };

const firstOccurrenceEnd = (eventLines: readonly string[]): unknown => {
  const read = readCalendar(oneEvent(eventLines), DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`not read: ${read.reason}`);
  const e = read.calendar.events[0]!;
  return endOf(e.start!, lengthOf(e, zones), e.end, zones);
};

describe("a blank duration before the real one", () => {
  it("ends the occurrence at the duration that reads", () => {
    expect(firstOccurrenceEnd(["DTSTART:20270101T003000Z", "DURATION:", "DURATION:PT45M"])).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2027, 0, 1, 1, 15),
    });
  });

  it("lets the first duration that reads win", () => {
    expect(firstOccurrenceEnd(["DTSTART:20270101T003000Z", "DURATION:PT20M", "DURATION:PT45M"])).toEqual({
      kind: "instant",
      epochMs: Date.UTC(2027, 0, 1, 0, 50),
    });
  });
});
