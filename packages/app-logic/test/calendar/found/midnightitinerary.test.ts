/**
 * A WHOLE DAY BEFORE THE MIDNIGHT START ON THE SAME DAY: an invitation carries no moment, so it stands before
 * any timed meeting, even one that begins just after midnight.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import { foundOf } from "../../../src/calendar/found/index.js";
import { ZURICH, suggestion } from "../invitations/fixtures.js";

const zones = intlZones();

const mid = suggestion("mid", "calendar", {
  proposed: { title: "mid", start: { kind: "instant", value: "20261226T230000Z" }, end: null, place: null },
});
const day = suggestion("day", "calendar", {
  proposed: { title: "day", start: { kind: "date", value: "20261227" }, end: null, place: null },
});
const prior = suggestion("prior", "calendar", {
  proposed: {
    title: "prior",
    start: { kind: "floating", value: "20261226T190000" },
    end: null,
    place: null,
  },
});

function rowsOf(suggestions: readonly (typeof mid)[]) {
  return foundOf({
    suggestions,
    events: [],
    calendars: [],
    todayKey: "2026-12-26",
    zone: ZURICH,
    zones,
  });
}

describe("offers found in mail keep a whole day before midnight appointments", () => {
  it("places the whole day before the midnight start when the midnight one comes first", () => {
    expect(rowsOf([mid, day, prior]).map((r) => r.id)).toEqual(["prior", "day", "mid"]);
  });

  it("keeps the same order whatever the letters arrive in, and the start is untouched", () => {
    const rows = rowsOf([day, mid, prior]);
    expect(rows.map((r) => r.id)).toEqual(["prior", "day", "mid"]);
    expect(rows[2]!.fields.start).toEqual({ kind: "instant", value: "20261226T230000Z" });
  });
});
