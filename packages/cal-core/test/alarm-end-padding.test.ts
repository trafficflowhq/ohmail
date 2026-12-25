/** A reminder whose RELATED parameter carries spaces around its word still counts to the end of the meeting. */
import { describe, expect, it } from "vitest";
import { parseComponents } from "../src/ical/component.js";
import { eventOf } from "../src/ical/event.js";
import { formatContentLine, parseContentLine } from "../src/ical/lines.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

/** Ten minutes, as the probe line writes it. */
const TEN_MINUTES = `-PT${10}M`;

/** One event with one alarm holding the one trigger line. */
function eventWithAlarm(triggerLine: string) {
  const text =
    [
      "BEGIN:VEVENT",
      "UID:pad-one",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      triggerLine,
      "END:VALARM",
      "END:VEVENT",
    ].join("\r\n") + "\r\n";
  const parsed = parseComponents(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error(`the text was refused: ${parsed.reason}`);
  expect(parsed.dropped).toEqual([]);
  const event = parsed.components[0]!;
  expect(event.components).toHaveLength(1);
  return { event, view: eventOf(event) };
}

/** The trigger the event's alarm read, asserted to be a length before or after. */
function relativeOf(triggerLine: string) {
  const { view } = eventWithAlarm(triggerLine);
  const trigger = view.alarms[0]!.trigger;
  expect(trigger).not.toBeNull();
  if (trigger === null) throw new Error("unreachable");
  expect(trigger.kind).toBe("relative");
  return trigger;
}

describe("an imported reminder keeps its end", () => {
  it("reads a padded end as the end", () => {
    const probe = `TRIGGER;RELATED= END :${TEN_MINUTES}`;
    const lowered = `TRIGGER;RELATED= end :${TEN_MINUTES}`;
    for (const line of [probe, lowered]) {
      const trigger = relativeOf(line);
      expect(trigger.to).toBe("END");
      expect(trigger.duration.negative).toBe(true);
      expect(trigger.duration.minutes).toBe(10);
    }
  });

  it("keeps the trigger line as it was written", () => {
    const line = `TRIGGER;RELATED= END :${TEN_MINUTES}`;
    const { event } = eventWithAlarm(line);
    const prop = event.components[0]!.properties.find((p) => p.name === "TRIGGER")!;
    expect(formatContentLine(prop)).toBe(line);
    expect(formatContentLine(parseContentLine(line)!)).toBe(line);
  });

  it("reads a plain or weekend trigger as the start", () => {
    const plain = relativeOf(`TRIGGER:${TEN_MINUTES}`);
    expect(plain.to).toBe("START");
    const weekend = relativeOf(`TRIGGER;RELATED=WEEKEND:${TEN_MINUTES}`);
    expect(weekend.to).toBe("START");
  });

  it("keeps a moment trigger absolute", () => {
    const { view } = eventWithAlarm("TRIGGER;VALUE=DATE-TIME:19791128T090000Z");
    const trigger = view.alarms[0]!.trigger;
    expect(trigger?.kind).toBe("absolute");
  });
});
