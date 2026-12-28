/**
 * A reminder whose action reads only after a blank placeholder action line.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

function read(alarmLines: string[]) {
  const lines = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:birch",
    "DTSTART:20261228T100000Z",
    "BEGIN:VALARM",
    ...alarmLines,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  const result = readCalendar(lines.join("\r\n"), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar.events[0]!;
}

describe("a reminder with a blank action placeholder", () => {
  it("reads the action after an empty line", () => {
    const event = read(["ACTION:", "ACTION:DISPLAY", "TRIGGER:-PT15M"]);
    const [alarm] = event.alarms;
    expect(event.alarms).toHaveLength(1);
    expect(alarm!.action).toBe("DISPLAY");
    expect(alarm!.trigger).toMatchObject({ kind: "relative", to: "START" });
    expect(alarm!.trigger).toMatchObject({ duration: { negative: true, minutes: 15 } });
    expect(alarm!.component.properties.filter((p) => p.name.toUpperCase() === "ACTION")).toHaveLength(2);
  });

  it("reads a lowercase word after two spaces as the first value", () => {
    const event = read(["ACTION:  ", "ACTION:none", "TRIGGER:-PT15M"]);
    const [alarm] = event.alarms;
    expect(alarm!.action).toBe("NONE");
  });

  it("keeps the first readable action when it is the real one", () => {
    const event = read(["ACTION:AUDIO", "ACTION:DISPLAY", "TRIGGER:-PT15M"]);
    const [alarm] = event.alarms;
    expect(alarm!.action).toBe("AUDIO");
  });
});
