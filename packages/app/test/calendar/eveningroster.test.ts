/**
 * WHEN AN INVITATION NAMES ITS OWN EVENING OCCURRENCE: after the answer, the face the day opens must
 * stand on that named occurrence — the evening shift — not on the morning one the events hold first,
 * and not a sibling substituted for the named occurrence.
 */
import { describe, expect, it } from "vitest";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { openFace } from "../../src/calendar/open-face.js";

const shiftAt = (hour: number): CalendarEventFace => {
  const epochMs = Date.UTC(2026, 11, 14, hour);
  return {
    id: `shift@${epochMs}`,
    recordId: "shift",
    start: { kind: "instant", epochMs },
    ref: { day: "2026-12-14", occurrence: String(epochMs) },
  } as unknown as CalendarEventFace;
};

function openOn() {
  const pending = {
    id: "invitation-m",
    waits: false,
    ref: { day: "2026-12-14" },
    invitation: {
      invitation: { calendarEventId: "shift", recurrenceId: String(Date.UTC(2026, 11, 14, 17)) },
    },
  } as unknown as CalendarEventFace;
  return {
    route: { open: "invitation-m", words: { invitation: "invitation-m" } },
    pending,
    morning: shiftAt(9),
    evening: shiftAt(17),
  };
}

describe("an invitation naming its own occurrence", () => {
  it("keeps the waiting face when the day holds only the morning shift", () => {
    const { route, pending, morning } = openOn();
    expect(openFace(route, [morning], [], pending)).toBe(pending);
  });

  it("finds the named occurrence when only it sits beside the canvas", () => {
    const { route, pending, morning, evening } = openOn();
    expect(openFace(route, [morning], [evening], pending)).toBe(evening);
  });

  it("keeps the main face over a twin standing beside", () => {
    const { route, pending, evening } = openOn();
    const twin: CalendarEventFace = { ...evening };
    expect(openFace(route, [evening], [twin], pending)).toBe(evening);
  });

  it("opens the entry saved on its own for that day, which names no occurrence", () => {
    const { route, pending, evening } = openOn();
    const own = { ...evening, ref: { ...evening.ref, occurrence: null } } as CalendarEventFace;
    expect(openFace(route, [own], [], pending)).toBe(own);
  });
});
