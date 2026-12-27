/** A period without a VALUE word must keep its added dates. */
import { describe, expect, it } from "vitest";
import { parseComponents } from "../src/ical/component.js";
import { eventOf } from "../src/ical/event.js";
import { formatContentLine } from "../src/ical/lines.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import type { EventTime } from "../src/time/types.js";

const MIXED = "RDATE:20260110T100000Z/PT2H,20260111T100000Z";
const ZURICH = "RDATE;TZID=Europe/Zurich:20260110T100000/20260110T113000";

function eventWithRdate(rdateLine: string) {
  const text =
    ["BEGIN:VEVENT", "UID:opening-one", "DTSTART:20260101T100000Z", rdateLine, "END:VEVENT"].join("\r\n") +
    "\r\n";
  const parsed = parseComponents(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error(`the text was refused: ${parsed.reason}`);
  expect(parsed.dropped).toEqual([]);
  const event = parsed.components[0]!;
  return { event, view: eventOf(event) };
}

function instantMs(t: EventTime): number {
  if (t.kind !== "instant") throw new Error("not an instant");
  return t.epochMs;
}

describe("an added period without the label keeps its dates", () => {
  it("keeps the starts of a mixed line with no word at all", () => {
    const { view } = eventWithRdate(MIXED);
    expect(view.added).toHaveLength(2);
    const [first, second] = view.added as const;
    expect(instantMs(first.start)).toBe(Date.UTC(2026, 0, 10, 10));
    expect(first.duration?.hours).toBe(2);
    expect(instantMs(second.start)).toBe(Date.UTC(2026, 0, 11, 10));
    expect(second.end).toBeNull();
    expect(second.duration).toBeNull();
  });

  it("reads a period whose value carries no word, both bounds zoned", () => {
    const { event, view } = eventWithRdate(ZURICH);
    expect(view.added).toHaveLength(1);
    const [only] = view.added as const;
    expect(only.start.kind).toBe("zoned");
    if (only.start.kind !== "zoned") throw new Error("not zoned");
    expect(only.start.tzid).toBe("Europe/Zurich");
    expect(only.start.wall.hour).toBe(10);
    expect(only.end?.kind).toBe("zoned");
    if (only.end?.kind !== "zoned") throw new Error("end not zoned");
    expect(only.end.tzid).toBe("Europe/Zurich");
    expect(only.end.wall.hour).toBe(11);
    expect(only.end.wall.minute).toBe(30);
    const prop = event.properties.find((p) => p.name === "RDATE")!;
    expect(formatContentLine(prop)).toBe(ZURICH);
  });

  it("still reads a date list without a slash as plain dates", () => {
    const { view } = eventWithRdate("RDATE;VALUE=DATE:20260111");
    expect(view.added).toHaveLength(1);
    const [only] = view.added as const;
    expect(only.start.kind).toBe("date");
    if (only.start.kind !== "date") throw new Error("not a date");
    expect([only.start.year, only.start.month, only.start.day]).toEqual([2026, 1, 11]);
    expect(only.end).toBeNull();
    expect(only.duration).toBeNull();
  });
});
