import { describe, expect, it } from "vitest";
import { daySpanOf, readerZones } from "@ohmail/app-logic/calendar";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import { changeFromDrag, changedTimes } from "../../src/calendar/event-time-change.js";

const zones = readerZones();
const instant = (stamp: string) => ({ kind: "instant" as const, epochMs: Date.parse(stamp) });

function faceOf(start: string, end: string, title: string): CalendarEventFace {
  return {
    id: "night-1",
    recordId: "night-1",
    ref: { event: "night-1", occurrence: null, day: "2026-12-01" },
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

type Dragged = NonNullable<ReturnType<typeof moveOf>>;

/** The stored pair a successful change writes, as the wire would hold it. */
function pairOf(face: CalendarEventFace, change: Dragged) {
  const times = changedTimes(change, face, "UTC", zones);
  if (!times) throw new Error("the stored pair must be there");
  return [times.start.value, times.end.value];
}

describe("an overnight drag lands on the chosen quarter hour", () => {
  it("snaps to the quarter the drag points at and stores the rest of the seconds moved", () => {
    const face = faceOf("2026-12-01T20:05:30Z", "2026-12-02T08:05:30Z", "Night watch");
    const move = moveOf(face);
    const down = move(1, 10);
    const up = move(1, -10);
    expect(down).toEqual({ kind: "time", days: 1, minutes: 9.5 });
    expect(up).toEqual({ kind: "time", days: 1, minutes: -5.5 });
    if (!down || !up) throw new Error("both drags must give a change");
    expect(pairOf(face, down)).toEqual(["20261202T201500Z", "20261203T081500Z"]);
    expect(pairOf(face, up)).toEqual(["20261202T200000Z", "20261203T080000Z"]);
  });

  it("keeps both seconds and shifts just the day when the drag is horizontal", () => {
    const face = faceOf("2026-12-01T20:05:30Z", "2026-12-02T08:05:30Z", "Night watch");
    const change = moveOf(face)(1, 0);
    expect(change).toEqual({ kind: "time", days: 1, minutes: 0 });
    if (!change) throw new Error("a day shift must give a change");
    expect(pairOf(face, change)).toEqual(["20261202T200530Z", "20261203T080530Z"]);
  });
});
