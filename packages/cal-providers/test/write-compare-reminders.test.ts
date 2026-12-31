/**
 * A reminder by mail is not the device's own reminder: when a write was refused for its version and
 * the object is read again, an alarm whose action is EMAIL does not stand for a DISPLAY the person
 * asked for, and an alarm that never rings (action NONE) is not held either. Only reminders that
 * ring on the screen or by sound, at whole minutes before the start, count.
 */
import { DEFAULT_LIMITS, intlZones, readCalendar } from "@ohmail/cal-core";
import { describe, expect, it } from "vitest";
import type { EventChange } from "../src/port.js";
import { alreadyHolds } from "../src/write-compare.js";

const ZONES = intlZones();

/** One reminder block of a calendar text: its action and its trigger, as written. */
const ring = (action: string, trigger: string): readonly string[] => [
  "BEGIN:VALARM",
  `ACTION:${action}`,
  `TRIGGER:${trigger}`,
  "END:VALARM",
];

/** The event the member holds, with the reminder blocks written into it. */
function holding(blocks: readonly (readonly string[])[]): ReturnType<typeof readCalendar> {
  const read = readCalendar(
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//x//EN",
      "BEGIN:VEVENT",
      "UID:kiln@x.test",
      "DTSTAMP:20261101T000000Z",
      "DTSTART:20261118T090000Z",
      "DTEND:20261118T100000Z",
      "SUMMARY:Glaze firing",
      ...blocks.flatMap((block) => block),
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n"),
    DEFAULT_LIMITS,
  );
  if (!read.ok) throw new Error(read.reason);
  return read;
}

const eventHolding = (blocks: readonly (readonly string[])[]) => {
  const read = holding(blocks);
  const first = read.calendar?.events[0];
  if (first === undefined) throw new Error("the reader kept no event");
  return first;
};

describe("a reminder held by the event, as the person's reminder", () => {
  it("takes a screen reminder at fifteen minutes", () => {
    const event = eventHolding([ring("DISPLAY", "-PT15M")]);
    const change: EventChange = { alarms: [15] };
    expect(alreadyHolds(change, event, ZONES)).toBe(true);
  });

  it("does not take a reminder by mail at the same fifteen minutes", () => {
    const event = eventHolding([ring("EMAIL", "-PT15M")]);
    const change: EventChange = { alarms: [15] };
    expect(alreadyHolds(change, event, ZONES)).toBe(false);
  });

  it("does not take a screen reminder once a mail reminder shares its minutes", () => {
    const event = eventHolding([ring("DISPLAY", "-PT15M"), ring("EMAIL", "-PT15M")]);
    const change: EventChange = { alarms: [15] };
    expect(alreadyHolds(change, event, ZONES)).toBe(false);
  });

  it("lets a silent alarm beside the screen reminder, wherever its trigger points", () => {
    const event = eventHolding([ring("DISPLAY", "-PT15M"), ring("NONE", "20261118T084500Z")]);
    const change: EventChange = { alarms: [15] };
    expect(alreadyHolds(change, event, ZONES)).toBe(true);
  });

  it("does not take fifteen minutes and thirty seconds for fifteen minutes", () => {
    const event = eventHolding([ring("DISPLAY", "-PT15M30S")]);
    const change: EventChange = { alarms: [15] };
    expect(alreadyHolds(change, event, ZONES)).toBe(false);
  });

  it("takes fifteen minutes written as nine hundred seconds", () => {
    const event = eventHolding([ring("DISPLAY", "-PT900S")]);
    const change: EventChange = { alarms: [15] };
    expect(alreadyHolds(change, event, ZONES)).toBe(true);
  });

  it("takes a sound reminder at fifteen minutes", () => {
    const event = eventHolding([ring("AUDIO", "-PT15M")]);
    const change: EventChange = { alarms: [15] };
    expect(alreadyHolds(change, event, ZONES)).toBe(true);
  });

  it("takes no reminder at all where only a silent alarm is held", () => {
    const event = eventHolding([ring("NONE", "-PT15M")]);
    const change: EventChange = { alarms: [] };
    expect(alreadyHolds(change, event, ZONES)).toBe(true);
  });

  it("takes no reminder at all where only a mail reminder is held", () => {
    const event = eventHolding([ring("EMAIL", "-PT15M")]);
    const change: EventChange = { alarms: [] };
    expect(alreadyHolds(change, event, ZONES)).toBe(false);
  });

  it("compares the minutes in no order", () => {
    const event = eventHolding([ring("DISPLAY", "-PT60M"), ring("DISPLAY", "-PT15M")]);
    const change: EventChange = { alarms: [60, 15] };
    expect(alreadyHolds(change, event, ZONES)).toBe(true);
  });
});
