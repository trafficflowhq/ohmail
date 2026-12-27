/**
 * WHEN TWO SHIFTS SHARE A CALENDAR DAY: yesterday's night shift and this evening's stand both answer to the same record.
 * After the invitation was answered, the face the day opens must be the one standing on the invitation's own day,
 * not merely the first record match the events happen to hold.
 */
import { describe, expect, it } from "vitest";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { openFace } from "../../src/calendar/open-face.js";

const nightOn = (day: string): CalendarEventFace =>
  ({ id: `night@${day}`, recordId: "night", ref: { day } }) as unknown as CalendarEventFace;

function openOn() {
  const pending = {
    id: "invitation-m",
    waits: false,
    ref: { day: "2026-12-14" },
    invitation: { invitation: { calendarEventId: "night" } },
  } as unknown as CalendarEventFace;
  return {
    route: { open: "invitation-m", words: { invitation: "invitation-m" } },
    pending,
    yesterday: nightOn("2026-12-13"),
    evening: nightOn("2026-12-14"),
  };
}

describe("two shifts sharing one calendar day", () => {
  it("opens the record face standing on the invitation's day, in either order", () => {
    const { route, pending, yesterday, evening } = openOn();
    expect(openFace(route, [yesterday, evening], [], pending)).toBe(evening);
    expect(openFace(route, [evening, yesterday], [], pending)).toBe(evening);
  });

  it("keeps the sole record match when the invitation's day holds none", () => {
    const { route, pending, yesterday } = openOn();
    expect(openFace(route, [yesterday], [], pending)).toBe(yesterday);
  });

  it("keeps the waiting face when its new time still waits for an answer", () => {
    const { route, yesterday, evening } = openOn();
    const waits = { ...openOn().pending, waits: true } as CalendarEventFace;
    expect(openFace(route, [yesterday, evening], [], waits)).toBe(waits);
  });
});
