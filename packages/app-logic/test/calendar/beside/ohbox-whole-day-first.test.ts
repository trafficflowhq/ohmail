/**
 * AN OVERNIGHT APPOINTMENT BESIDE MAIL: a whole-day entry keeps its first place even when an appointment
 * that began the day before lasts into today. What comes up with one person stays chronological.
 */
import { describe, expect, it } from "vitest";
import { intlZones, plainDate } from "@ohmail/cal-core";
import { calendarOf, invitation, ZURICH } from "../invitations/fixtures.js";
import { occurrencesIn } from "../../../src/calendar/window.js";
import { comingUpOf, todayRowsOf } from "../../../src/calendar/beside/today.js";

const zones = intlZones();
const wrap = (record: ReturnType<typeof invitation>) => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

const allDay = (id: string, day: string, endDay: string) =>
  invitation(id, day, {
    start: { kind: "date", value: day },
    end: { kind: "date", value: endDay },
  });

const night = invitation("night", "20261115", {
  start: { kind: "zoned", value: "20261115T220000", zone: ZURICH },
  end: { kind: "zoned", value: "20261116T110000", zone: ZURICH },
});
const whole = allDay("whole", "20261116", "20261117");
const tomorrow = allDay("tomorrow", "20261117", "20261118");

const shown = occurrencesIn({
  events: [wrap(night), wrap(whole), wrap(tomorrow)],
  calendars: [calendarOf()],
  query: { from: plainDate(2026, 11, 15), to: plainDate(2026, 11, 17) },
  zone: ZURICH,
  zones,
}).shown;

const readerNow = { day: "2026-11-16", minute: 540, zone: ZURICH, zones };

describe("a whole-day entry beside an overnight appointment", () => {
  it("keeps the whole day first of the rest of today, with the overnight one still on now", () => {
    const rows = todayRowsOf(shown, readerNow);
    expect(rows.map((r) => r.id)).toEqual(["whole", "night"]);
    expect(rows.find((r) => r.id === "night")!.now).toBe(true);
  });

  it("keeps what comes up with one person in the order of the days", () => {
    const rows = comingUpOf(shown, night.organizer!.address, 3, readerNow);
    expect(rows.map((r) => r.id)).toEqual(["night", "whole", "tomorrow"]);
  });
});
