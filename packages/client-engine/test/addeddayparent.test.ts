import { describe, expect, it } from "vitest";
import { calendarSpanVictims } from "../src/engine/calendar-span.js";
import type { CalendarWindow } from "@ohmail/wire";

/**
 * A master kept only by its added dates is a master like any other: the prune keeps it with the
 * moved exception that needs it, and evicts the far row first — whether the series speaks by rules
 * or by explicit dates.
 */

const NOW = new Date("2026-12-20T10:00:00.000Z");
const DAY = 86_400_000;
const HOUR = 3_600_000;
const day = (n: number): string => new Date(NOW.getTime() + n * DAY).toISOString();
const hourAfter = (at: string): string => new Date(Date.parse(at) + HOUR).toISOString();
const WINDOW: CalendarWindow = { daysBack: 10, daysAhead: 10, maxRows: 100 };

interface Repeat {
  readonly rules: string[];
  readonly excluded: unknown[];
  readonly added: unknown[];
}

/** Master, then its moved exception, then a plain row later — in that order. */
function rowsOf(repeat: Repeat) {
  return [
    { id: "master", seq: 1, entity: {
      uid: "kiln", calendarId: "cal", recurrenceId: "", repeat,
      startsAt: day(-80), endsAt: hourAfter(day(-79)) } },
    { id: "exception", seq: 1, entity: {
      uid: "kiln", calendarId: "cal", recurrenceId: String(Date.parse(day(-79))), occurrenceAt: day(-79),
      startsAt: day(1), endsAt: hourAfter(day(1)) } },
    { id: "later", seq: 1, entity: { startsAt: day(6), endsAt: hourAfter(day(6)) } },
  ];
}

const victims = (rows: ReturnType<typeof rowsOf>, maxRows: number): string[] =>
  calendarSpanVictims(rows, NOW.getTime(), { ...WINDOW, maxRows }, []).map((row) => row.id);

describe("a series kept only by its explicit dates", () => {
  const byDates: Repeat = { rules: [], excluded: [], added: [{ kind: "instant", value: "20261002T100000Z" }] };
  const byRules: Repeat = { rules: ["FREQ=DAILY;COUNT=2"], excluded: [], added: [] };

  it("holds the master with its moved exception and evicts the later row", () => {
    expect(victims(rowsOf(byDates), 2)).toEqual(["later"]);
    expect(victims(rowsOf(byDates), 1)).toEqual(["master", "exception"]);
  });

  it("gives the same answers when the series speaks by rules instead", () => {
    expect(victims(rowsOf(byRules), 2)).toEqual(["later"]);
    expect(victims(rowsOf(byRules), 1)).toEqual(["master", "exception"]);
  });
});