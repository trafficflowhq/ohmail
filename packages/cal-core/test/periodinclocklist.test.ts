/** A list labelled DATE-TIME that mixes in a period must keep the shift. */
import { describe, expect, it } from "vitest";
import { parseComponents } from "../src/ical/component.js";
import { eventOf } from "../src/ical/event.js";
import { formatContentLine } from "../src/ical/lines.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import type { EventTime } from "../src/time/types.js";

function eventWithRdate(rdateLine: string) {
  const text =
    ["BEGIN:VEVENT", "UID:shifts", "DTSTART:20270101T120000", rdateLine, "END:VEVENT"].join("\r\n") + "\r\n";
  const parsed = parseComponents(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error(`the text was refused: ${parsed.reason}`);
  expect(parsed.dropped).toEqual([]);
  const event = parsed.components[0]!;
  return { event, view: eventOf(event) };
}

function wallDay(t: EventTime): { day: number; hour: number; kind: string; tzid?: string } {
  if (t.kind === "date") return { day: t.day, hour: -1, kind: t.kind };
  throw new Error(`not a wall time: ${t.kind}`);
}

describe("an added list that mixes a period into a date-time list", () => {
  it("keeps the shift of a floating line labelled DATE-TIME", () => {
    const line = "RDATE;VALUE=DATE-TIME:20270102T120000/PT2H,20270103T120000";
    const { event, view } = eventWithRdate(line);
    expect(view.added).toHaveLength(2);
    const [first, second] = view.added as const;
    expect(first.start.kind).toBe("floating");
    if (first.start.kind !== "floating") throw new Error("not floating");
    expect([first.start.wall.day, first.start.wall.hour]).toEqual([2, 12]);
    expect(first.duration?.hours).toBe(2);
    expect(second.start.kind).toBe("floating");
    if (second.start.kind !== "floating") throw new Error("not floating");
    expect([second.start.wall.day, second.start.wall.hour]).toEqual([3, 12]);
    expect(second.end).toBeNull();
    expect(second.duration).toBeNull();
    const prop = event.properties.find((p) => p.name === "RDATE")!;
    expect(formatContentLine(prop)).toBe(line);
  });

  it("keeps the shift of a zoned line labelled DATE-TIME", () => {
    const line = "RDATE;VALUE=DATE-TIME;TZID=Europe/Zurich:20270102T120000/PT2H,20270103T120000";
    const { event, view } = eventWithRdate(line);
    expect(view.added).toHaveLength(2);
    const [first, second] = view.added as const;
    if (first.start.kind !== "zoned") throw new Error("first not zoned");
    expect([first.start.tzid, first.start.wall.day, first.start.wall.hour]).toEqual(["Europe/Zurich", 2, 12]);
    expect(first.duration?.hours).toBe(2);
    if (second.start.kind !== "zoned") throw new Error("second not zoned");
    expect([second.start.tzid, second.start.wall.day, second.start.wall.hour]).toEqual([
      "Europe/Zurich",
      3,
      12,
    ]);
    expect(second.end).toBeNull();
    expect(second.duration).toBeNull();
    const prop = event.properties.find((p) => p.name === "RDATE")!;
    expect(formatContentLine(prop)).toBe(line);
  });

  it("still reads a date list without a slash as plain dates", () => {
    const { view } = eventWithRdate("RDATE;VALUE=DATE:20270102,20270103");
    expect(view.added).toHaveLength(2);
    const [first, second] = view.added as const;
    expect(wallDay(first.start)).toEqual({ day: 2, hour: -1, kind: "date" });
    expect(first.end).toBeNull();
    expect(first.duration).toBeNull();
    expect(wallDay(second.start)).toEqual({ day: 3, hour: -1, kind: "date" });
    expect(second.end).toBeNull();
    expect(second.duration).toBeNull();
  });
});
