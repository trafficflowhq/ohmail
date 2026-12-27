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

function moveOf(face: CalendarEventFace) {
  return changeFromDrag(face, undefined, undefined, daySpanOf(face, "UTC", zones), "UTC", zones);
}

describe("a drag keeps a trip and its handles moving in the drag direction", () => {
  it("holds an overnight start when the vertical drag is smaller than the gap to the next quarter", () => {
    const face = faceOf("2026-12-01T20:05:00Z", "2026-12-02T08:05:00Z", "Overnight watch");
    const move = moveOf(face);
    expect(move(1, 2)).toEqual({ kind: "time", days: 1, minutes: 0 });
    expect(move(0, 2)).toBeNull();
    expect(move(1, 10)).toEqual({ kind: "time", days: 1, minutes: 10 });
  });

  it("never pulls a timed end back when the drag moves it forward", () => {
    const face = faceOf("2026-12-01T20:05:00Z", "2026-12-01T22:05:00Z", "Late review");
    const change = changeFromDrag(
      face,
      "end",
      { from: 1205, to: 1325 },
      daySpanOf(face, "UTC", zones),
      "UTC",
      zones,
    );
    expect(change(0, 2)).toBeNull();
    expect(change(0, 10)).toEqual({ kind: "resize-time", edge: "end", minutes: 10 });
  });
});
