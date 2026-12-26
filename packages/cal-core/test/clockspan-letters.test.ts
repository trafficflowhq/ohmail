/** A meeting imported with lower-case duration letters keeps its length and its reminder. */
import { describe, expect, it } from "vitest";
import { parseComponents } from "../src/ical/component.js";
import { eventOf } from "../src/ical/event.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

/** One CRLF event of a single hour: DURATION in the letters given, and a display alarm ten minutes before. */
function eventWith(durationLetters: string, triggerLetters: string) {
  const text =
    [
      "BEGIN:VEVENT",
      "UID:one",
      "DTSTART:20260101T100000Z",
      `DURATION:${durationLetters}`,
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `TRIGGER:${triggerLetters}`,
      "END:VALARM",
      "END:VEVENT",
    ].join("\r\n") + "\r\n";
  const parsed = parseComponents(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error(`the text was refused: ${parsed.reason}`);
  expect(parsed.dropped).toEqual([]);
  return eventOf(parsed.components[0]!);
}

/** The event of a one-hour meeting whose DURATION and alarm trigger carry the given letters. */
function imported(durationLetters: string, triggerLetters: string) {
  const view = eventWith(durationLetters, triggerLetters);
  expect(view.duration).not.toBeNull();
  const trigger = view.alarms[0]!.trigger;
  expect(trigger).not.toBeNull();
  if (trigger === null) throw new Error("unreachable");
  expect(trigger.kind).toBe("relative");
  return { view, trigger };
}

describe("lower-case duration letters import", () => {
  it("reads pt1H and -pt10m", () => {
    const { view, trigger } = imported("pt1H", "-pt10m");
    expect(view.duration!.hours).toBe(1);
    expect(view.duration!.negative).toBe(false);
    expect(trigger.to).toBe("START");
    expect(trigger.duration.negative).toBe(true);
    expect(trigger.duration.minutes).toBe(10);
  });

  it("reads PT1H and -PT10M", () => {
    const { view, trigger } = imported("PT1H", "-PT10M");
    expect(view.duration!.hours).toBe(1);
    expect(view.duration!.negative).toBe(false);
    expect(trigger.to).toBe("START");
    expect(trigger.duration.negative).toBe(true);
    expect(trigger.duration.minutes).toBe(10);
  });
});
