/**
 * A pending time change keeps the correct instant: the local overlay resolves a zoned time through the
 * same composition the horizons use, so a clock that happens twice books the earlier reading and a
 * skipped clock books the instant it jumps to. An unknown zone still reads as UTC.
 */
import { describe, expect, it } from "vitest";
import type { CalendarEventRecord, CalendarTime } from "@ohmail/wire";
import { withCalendarFields } from "../src/calendar-acts.js";

const BASE = "2026-11-15T09:00:00.000Z";

function row(): CalendarEventRecord {
  return {
    id: "fold-row", calendarId: "cal-1", uid: "fold-row@example.test", recurrenceId: "", thisAndFuture: false, sequence: 0, status: "confirmed",
    title: "Studio review", notes: null, place: null, callLink: null,
    start: { kind: "instant", value: "20261118T090000Z" }, end: { kind: "instant", value: "20261118T100000Z" }, duration: null,
    startsAt: "2026-11-18T09:00:00.000Z", endsAt: "2026-11-18T10:00:00.000Z", occurrenceAt: null, repeat: null, busy: true, private: false,
    organizer: null, myAnswer: null, heldBack: false, invitees: [], alarms: [], cut: false, writes: [], updatedAt: BASE,
  };
}

const zoned = (value: string, zone: string): CalendarTime => ({ kind: "zoned", value, zone });

function applied(start: CalendarTime, end: CalendarTime): CalendarEventRecord {
  return withCalendarFields(row(), { start, end });
}

describe("the local overlay across a clock change", () => {
  it("books the earlier of two on a night the clock happens twice", () => {
    const next = applied(zoned("20261025T023015", "Europe/Zurich"), zoned("20261025T024515", "Europe/Zurich"));
    expect(next.startsAt).toBe("2026-10-25T00:30:15.000Z");
    expect(next.endsAt).toBe("2026-10-25T00:45:15.000Z");
  });

  it("books the instant the clock jumps to when the reading is skipped", () => {
    const next = applied(zoned("20260308T023015", "America/New_York"), zoned("20260308T024515", "America/New_York"));
    expect(next.startsAt).toBe("2026-03-08T07:30:15.000Z");
    expect(next.endsAt).toBe("2026-03-08T07:45:15.000Z");
  });

  it("reads an unknown zone as UTC and keeps the written times whole", () => {
    const start = zoned("20260308T023015", "Missing/Clock");
    const end = zoned("20260308T024515", "Missing/Clock");
    const next = applied(start, end);
    expect(next.startsAt).toBe("2026-03-08T02:30:15.000Z");
    expect(next.endsAt).toBe("2026-03-08T02:45:15.000Z");
    expect(next.start).toEqual(start);
    expect(next.end).toEqual(end);
  });
});