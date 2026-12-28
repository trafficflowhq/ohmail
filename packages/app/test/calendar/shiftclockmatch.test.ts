/**
 * WHEN TWO SHIFTS OF ONE RECORD START ON THE SAME DAY, morning and evening: after the invitation was
 * answered, the face the day opens must stand on the invitation's own occurrence, not on whichever
 * shift the events happen to hold first.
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
    start: { kind: "instant", epochMs: Date.UTC(2026, 11, 14, 17) },
    invitation: { invitation: { calendarEventId: "shift", recurrenceId: "" } },
  } as unknown as CalendarEventFace;
  return {
    route: { open: "invitation-m", words: { invitation: "invitation-m" } },
    pending,
    morning: shiftAt(9),
    evening: shiftAt(17),
  };
}

describe("two starts of one record on the same day", () => {
  it("opens the occurrence the invitation stands on, in either order", () => {
    const { route, pending, morning, evening } = openOn();
    expect(openFace(route, [morning, evening], [], pending)).toBe(evening);
    expect(openFace(route, [evening, morning], [], pending)).toBe(evening);
  });

  it("keeps the waiting face when its new time still waits for an answer", () => {
    const { route, morning, evening } = openOn();
    const waits = { ...openOn().pending, waits: true } as CalendarEventFace;
    expect(openFace(route, [morning, evening], [], waits)).toBe(waits);
  });
});
