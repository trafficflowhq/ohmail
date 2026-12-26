/** A plain extra meeting must not vanish beside a longer one on the same RDATE line. */
import { describe, expect, it } from "vitest";
import { parseComponents } from "../src/ical/component.js";
import { eventOf } from "../src/ical/event.js";
import { formatContentLine } from "../src/ical/lines.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import type { EventTime } from "../src/time/types.js";

const PERIOD_VALUE = "20260110T100000Z/PT2H";
const PLAIN_MEMBER = "20260111T100000Z";

/** One event with one RDATE line, as written. */
function eventWithRdate(rdateLine: string) {
  const text =
    ["BEGIN:VEVENT", "UID:companion-one", "DTSTART:20260101T100000Z", rdateLine, "END:VEVENT"].join("\r\n") +
    "\r\n";
  const parsed = parseComponents(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error(`the text was refused: ${parsed.reason}`);
  expect(parsed.dropped).toEqual([]);
  const event = parsed.components[0]!;
  return { event, view: eventOf(event) };
}

/** The epoch the time holds, refused when it is not an instant. */
function instantMs(t: EventTime): number {
  if (t.kind !== "instant") throw new Error("not an instant");
  return t.epochMs;
}

describe("a plain extra meeting keeps its place beside a longer one", () => {
  it("reads both starts of a plain mixed period list in order", () => {
    const { view } = eventWithRdate(`RDATE;VALUE=PERIOD:${PERIOD_VALUE},${PLAIN_MEMBER}`);
    expect(view.added).toHaveLength(2);
    const [first, second] = view.added as const;
    expect(instantMs(first.start)).toBe(Date.UTC(2026, 0, 10, 10));
    expect(first.duration?.hours).toBe(2);
    expect(instantMs(second.start)).toBe(Date.UTC(2026, 0, 11, 10));
    expect(second.end).toBeNull();
    expect(second.duration).toBeNull();
  });

  it("reads the same two starts with a padded VALUE word, and the line stays as written", () => {
    const padded = `RDATE;VALUE= period :${PERIOD_VALUE},${PLAIN_MEMBER}`;
    const { event, view } = eventWithRdate(padded);
    expect(view.added).toHaveLength(2);
    const [first, second] = view.added as const;
    expect(instantMs(first.start)).toBe(Date.UTC(2026, 0, 10, 10));
    expect(first.duration?.hours).toBe(2);
    expect(instantMs(second.start)).toBe(Date.UTC(2026, 0, 11, 10));
    expect(second.end).toBeNull();
    expect(second.duration).toBeNull();
    const prop = event.properties.find((p) => p.name === "RDATE")!;
    expect(formatContentLine(prop)).toBe(padded);
  });
});
