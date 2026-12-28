import { describe, expect, it } from "vitest";
import { daySpanOf, readerZones } from "@ohmail/app-logic/calendar";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { changeFromDrag } from "../../src/calendar/event-time-change.js";

const zones = readerZones();
const instant = (stamp: string) => ({ kind: "instant" as const, epochMs: Date.parse(stamp) });

function faceOf(start: string, end: string, title: string): CalendarEventFace {
  return {
    id: "grip-1",
    recordId: "grip-1",
    ref: { event: "grip-1", occurrence: null, day: "2026-12-01" },
    start: instant(start),
    end: instant(end),
    title,
    tone: "neutral",
    state: "plain",
    repeats: null,
    viewOnly: false,
    waits: false,
    status: null,
    second: null,
    people: [],
    notes: null,
  };
}

describe("a short meeting does not grow when a handle is dragged inward", () => {
  it("keeps an inward pull on the start from lengthening the meeting", () => {
    const face = faceOf("2026-12-01T09:05:00Z", "2026-12-01T09:10:00Z", "Short meeting");
    const change = changeFromDrag(
      face,
      "start",
      { from: 545, to: 550 },
      daySpanOf(face, "UTC", zones),
      "UTC",
      zones,
    );
    expect(change(0, 5)).toBeNull();
  });

  it("keeps an inward pull on the end from lengthening the meeting", () => {
    const face = faceOf("2026-12-01T09:05:00Z", "2026-12-01T09:10:00Z", "Short meeting");
    const change = changeFromDrag(
      face,
      "end",
      { from: 545, to: 550 },
      daySpanOf(face, "UTC", zones),
      "UTC",
      zones,
    );
    expect(change(0, -5)).toBeNull();
  });

  it("still lets an outward pull on the end grow the meeting", () => {
    const face = faceOf("2026-12-01T09:05:00Z", "2026-12-01T09:10:00Z", "Short meeting");
    const change = changeFromDrag(
      face,
      "end",
      { from: 545, to: 550 },
      daySpanOf(face, "UTC", zones),
      "UTC",
      zones,
    );
    expect(change(0, 5)).toEqual({ kind: "resize-time", edge: "end", minutes: 5 });
  });
});
