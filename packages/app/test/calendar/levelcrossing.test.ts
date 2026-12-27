import { describe, expect, it } from "vitest";
import { daySpanOf, readerZones } from "@ohmail/app-logic/calendar";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { changeFromDrag, changedTimes } from "../../src/calendar/event-time-change.js";

const zones = readerZones();
const instant = (stamp: string) => ({ kind: "instant" as const, epochMs: Date.parse(stamp) });

function faceOf(): CalendarEventFace {
  return {
    id: "dup-1",
    recordId: "dup-1",
    ref: { event: "dup-1", occurrence: null, day: "2026-12-01" },
    start: instant("2026-12-01T10:07:00Z"),
    end: instant("2026-12-01T11:07:00Z"),
    title: "Kiln check",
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

describe("dragging straight across the week keeps the meeting time", () => {
  it("carries an off-quarter start to the next day unchanged", () => {
    const face = faceOf();
    const move = moveOf(face);
    expect(move(0, 0)).toBeNull();
    const change = move(1, 0);
    expect(change).toEqual({ kind: "time", days: 1, minutes: 0 });
    if (change?.kind === "time") {
      expect(changedTimes(change, face, "UTC", zones)).toEqual({
        start: { kind: "instant", value: "20261202T100700Z" },
        end: { kind: "instant", value: "20261202T110700Z" },
      });
    } else {
      expect(change).not.toBeNull();
    }
  });

  it("still snaps a real vertical move to the quarter hour", () => {
    const face = faceOf();
    const move = moveOf(face);
    expect(move(1, 9)).toEqual({ kind: "time", days: 1, minutes: 8 });
  });
});
