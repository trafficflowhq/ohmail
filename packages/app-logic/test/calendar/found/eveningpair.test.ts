/**
 * MEETINGS THAT START AT THE SAME MOMENT KEEP A STEADY ORDER: when two suggestions share the same sort stamp
 * (a floating evening and an instant that show at it), the row id decides, in ascending code-unit order, so
 * the same records come back in the same order whatever order the mirror handed them in.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarSuggestionRecord } from "@ohmail/wire";
import { foundOf, type FoundRow } from "../../../src/calendar/found/index.js";
import { ZURICH, calendarOf, suggestion } from "../invitations/fixtures.js";

const zones = intlZones();

function rowsOf(suggestions: readonly CalendarSuggestionRecord[]): FoundRow[] {
  return foundOf({
    suggestions,
    events: [],
    calendars: [calendarOf()],
    todayKey: "2026-11-16",
    zone: ZURICH,
    zones,
  });
}

const floatingAtSeven = (id: string) =>
  suggestion(id, "calendar", {
    proposed: {
      title: id,
      start: { kind: "floating", value: "20261120T190000" },
      end: null,
      place: null,
    },
  });

const instantAtSevenUtc = (id: string) =>
  suggestion(id, "calendar", {
    proposed: { title: id, start: { kind: "instant", value: "20261120T180000Z" }, end: null, place: null },
  });

const instantAtSixUtc = (id: string) =>
  suggestion(id, "calendar", {
    proposed: { title: id, start: { kind: "instant", value: "20261120T170000Z" }, end: null, place: null },
  });

describe("suggestions that start at the same moment keep a steady order", () => {
  it("orders the pair by id whichever way the mirror returned it", () => {
    const floating = floatingAtSeven("a");
    const instant = instantAtSevenUtc("z");
    expect(rowsOf([instant, floating]).map((r) => r.id)).toEqual(["a", "z"]);
    expect(rowsOf([floating, instant]).map((r) => r.id)).toEqual(["a", "z"]);
  });

  it("keeps an earlier meeting first although a later id sorts first", () => {
    const earlier = instantAtSixUtc("b");
    const floating = floatingAtSeven("a");
    const instant = instantAtSevenUtc("z");
    expect(rowsOf([instant, earlier, floating]).map((r) => r.id)).toEqual(["b", "a", "z"]);
  });
});
