/**
 * A reminder kept when an empty or broken trigger line stands before its real one.
 */
import { describe, expect, it } from "vitest";
import { readCalendar } from "../src/ical/calendar.js";
import { DEFAULT_LIMITS } from "../src/limits.js";

function read(alarms: string[]) {
  const lines = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:oak",
    "DTSTART:20261228T100000Z",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    ...alarms,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  const result = readCalendar(lines.join("\r\n"), DEFAULT_LIMITS);
  if (!result.ok) throw new Error(`not read: ${result.reason}`);
  return result.calendar.events[0]!;
}

describe("a reminder whose first trigger line does not read", () => {
  it("keeps the first readable trigger after an empty line", () => {
    const event = read(["TRIGGER:", "TRIGGER:-PT15M"]);
    const [alarm] = event.alarms;
    expect(event.alarms).toHaveLength(1);
    expect(alarm!.trigger).toMatchObject({ kind: "relative", to: "START" });
    expect(alarm!.trigger).toMatchObject({ duration: { negative: true, minutes: 15 } });
    expect(alarm!.action).toBe("DISPLAY");
    const held = alarm!.component.properties;
    expect(held.some((p) => p.name.toUpperCase() === "ACTION")).toBe(true);
    expect(held.filter((p) => p.name.toUpperCase() === "TRIGGER")).toHaveLength(2);
  });

  it("keeps the first readable trigger after a broken line", () => {
    const event = read(["TRIGGER:bad", "trigger:-PT10M"]);
    const [alarm] = event.alarms;
    expect(event.alarms).toHaveLength(1);
    expect(alarm!.trigger).toMatchObject({ kind: "relative", to: "START" });
    expect(alarm!.trigger).toMatchObject({ duration: { negative: true, minutes: 10 } });
    expect(alarm!.action).toBe("DISPLAY");
    const held = alarm!.component.properties;
    expect(held.some((p) => p.name.toUpperCase() === "ACTION")).toBe(true);
    expect(held.filter((p) => p.name.toUpperCase() === "TRIGGER")).toHaveLength(2);
  });

  it("keeps the first valid trigger when it is the readable one", () => {
    const event = read(["TRIGGER;RELATED=END:-PT5M", "TRIGGER:-PT15M"]);
    const [alarm] = event.alarms;
    expect(event.alarms).toHaveLength(1);
    expect(alarm!.trigger).toMatchObject({ kind: "relative", to: "END" });
    expect(alarm!.trigger).toMatchObject({ duration: { negative: true, minutes: 5 } });
  });
});
