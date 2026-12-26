/** A calendar that pads the VALUE word must not lose the extra appointment it writes. */
import { describe, expect, it } from "vitest";
import { parseComponents } from "../src/ical/component.js";
import { eventOf } from "../src/ical/event.js";
import { formatContentLine } from "../src/ical/lines.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import type { EventTime } from "../src/time/types.js";

const PERIOD_VALUE = "20260110T100000Z/PT2H";

/** One event with one RDATE line, as written. */
function eventWithRdate(rdateLine: string) {
  const text =
    ["BEGIN:VEVENT", "UID:fringe-one", "DTSTART:20260101T100000Z", rdateLine, "END:VEVENT"].join("\r\n") +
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

describe("an extra appointment survives a padded period line", () => {
  it("reads the padded period as a start with its length, like the plain form", () => {
    const padded = `RDATE;VALUE= period :${PERIOD_VALUE}`;
    const { event, view } = eventWithRdate(padded);
    expect(view.added).toHaveLength(1);
    const first = view.added[0]!;
    expect(instantMs(first.start)).toBe(Date.UTC(2026, 0, 10, 10));
    expect(first.duration?.hours).toBe(2);
    const plain = eventWithRdate(`RDATE;VALUE=PERIOD:${PERIOD_VALUE}`);
    expect(plain.view.added).toEqual(view.added);
    const prop = event.properties.find((p) => p.name === "RDATE")!;
    expect(formatContentLine(prop)).toBe(padded);
  });

  it("keeps both starts of a mixed padded list in order, the plain one last", () => {
    const line = `RDATE;VALUE= period :${PERIOD_VALUE},20260111T100000Z`;
    const { view } = eventWithRdate(line);
    expect(view.added).toHaveLength(2);
    const [first, second] = view.added as const;
    expect(instantMs(first.start)).toBe(Date.UTC(2026, 0, 10, 10));
    expect(first.duration?.hours).toBe(2);
    expect(instantMs(second.start)).toBe(Date.UTC(2026, 0, 11, 10));
    expect(second.end).toBeNull();
    expect(second.duration).toBeNull();
  });
});
