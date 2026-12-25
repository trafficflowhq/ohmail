/**
 * A folded summary full of punctuation survives a round trip through a written file, while the
 * rest of the event keeps its values. The text is drawn by a fixed-seed walk, so a failure names
 * its seed.
 */
import { describe, expect, it } from "vitest";
import { readCalendar, withEvent, writeCalendar } from "../src/ical/calendar.js";
import { withText } from "../src/ical/event.js";
import { DEFAULT_LIMITS } from "../src/limits.js";
import { oneEvent, textOf } from "./support.js";

const POOL = ["a", "ö", "界", "😀", ",", ";", "\\", "\n"] as const;

const read = (source: string) => {
  const result = readCalendar(source, DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar;
};

describe("a folded summary survives writing and reading a file", () => {
  it.each(Array.from({ length: 24 }, (_, i) => i + 1))("seed %i", (seed) => {
    let x = seed;
    const draw = (n: number): number => {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      return (x >>> 8) % n;
    };

    const start = read(
      oneEvent(["DTSTART:20261225T100000Z", "SUMMARY:Before", "LOCATION:Hall", "X-ROOM:west"]),
    );
    expect(start.events).toHaveLength(1);
    expect(start.events[0]!.summary).toBe("Before");

    let replacement = "Room ";
    for (let i = 0; i < 90; i++) replacement += POOL[draw(POOL.length)]!;
    replacement += " end";

    const old = start.events[0]!;
    const edited = withEvent(start, old, withText(old, "SUMMARY", replacement));
    const written = textOf(writeCalendar(edited));

    const reopened = read(written);
    expect(reopened.events).toHaveLength(1);
    expect(reopened.events[0]!.summary).toBe(replacement);
    expect(reopened.events[0]!.uid).toBe(old.uid);
    expect(reopened.events[0]!.start).toStrictEqual(old.start);
    expect(reopened.events[0]!.location).toBe(old.location);
    expect(old.summary).toBe("Before");

    expect(written).toContain("\r\n ");
    const encoder = new TextEncoder();
    for (const line of written.split("\r\n")) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(written).toContain("X-ROOM:west");

    const again = read(textOf(writeCalendar(reopened)));
    expect(again.events[0]!.summary).toBe(replacement);
    expect(again.events[0]!.uid).toBe(old.uid);
    expect(again.events[0]!.start).toStrictEqual(old.start);
    expect(again.events[0]!.location).toBe(old.location);
  });
});
