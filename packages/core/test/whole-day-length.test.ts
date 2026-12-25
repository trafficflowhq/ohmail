import { describe, expect, it } from "vitest";
import { parseIcsEvent } from "../src/ics.js";

function calendarWith(...lines: string[]): string {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:trip", ...lines, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
}

describe("a whole-day duration keeps all of the days", () => {
  it("a three-day duration ends an all-day start three days later", () => {
    const event = parseIcsEvent(calendarWith("DTSTART;VALUE=DATE:20261225", `DURATION:P${3}D`));
    expect(event).not.toBeNull();
    expect(event!.end).not.toBeNull();
    expect(event!.end!.epochMs).toBe(Date.UTC(2026, 11, 28));
    expect(event!.end!.allDay).toBe(true);
  });

  it("a week token ends an all-day start one week later", () => {
    const event = parseIcsEvent(calendarWith("DTSTART;VALUE=DATE:20261225", `DURATION:P${1}W`));
    expect(event).not.toBeNull();
    expect(event!.end).not.toBeNull();
    expect(event!.end!.epochMs).toBe(Date.UTC(2027, 0, 1));
  });

  it("a duration crossing the month end rolls into next month", () => {
    const event = parseIcsEvent(calendarWith("DTSTART;VALUE=DATE:20240228", `DURATION:P${2}D`));
    expect(event).not.toBeNull();
    expect(event!.end).not.toBeNull();
    expect(event!.end!.epochMs).toBe(Date.UTC(2024, 2, 1));
  });

  it("an explicit all-day end wins over a duration", () => {
    const event = parseIcsEvent(
      calendarWith("DTSTART;VALUE=DATE:20261225", "DTEND;VALUE=DATE:20261226", `DURATION:P${3}D`)
    );
    expect(event).not.toBeNull();
    expect(event!.end).not.toBeNull();
    expect(event!.end!.epochMs).toBe(Date.UTC(2026, 11, 26));
  });

  it("no duration, a clock duration, a zero or negative one and an out-of-range one keep no end", () => {
    const noDuration = parseIcsEvent(calendarWith("DTSTART;VALUE=DATE:20261225"));
    expect(noDuration).not.toBeNull();
    expect(noDuration!.end).toBeNull();

    const clockHours = parseIcsEvent(calendarWith("DTSTART;VALUE=DATE:20261225", "DURATION:PT24H"));
    expect(clockHours).not.toBeNull();
    expect(clockHours!.end).toBeNull();

    const zeroDays = parseIcsEvent(calendarWith("DTSTART;VALUE=DATE:20261225", `DURATION:P${0}D`));
    expect(zeroDays).not.toBeNull();
    expect(zeroDays!.end).toBeNull();

    const negativeDays = parseIcsEvent(calendarWith("DTSTART;VALUE=DATE:20261225", `DURATION:-P${1}D`));
    expect(negativeDays).not.toBeNull();
    expect(negativeDays!.end).toBeNull();

    const hugeDays = parseIcsEvent(calendarWith("DTSTART;VALUE=DATE:20261225", "DURATION:P999999999D"));
    expect(hugeDays).not.toBeNull();
    expect(hugeDays!.end).toBeNull();
  });

  it("a timed start with an hours-and-minutes duration still ends at its instant", () => {
    const event = parseIcsEvent(calendarWith("DTSTART:20261225T100000Z", "DURATION:PT90M"));
    expect(event).not.toBeNull();
    expect(event!.end).not.toBeNull();
    expect(event!.end!.epochMs).toBe(Date.UTC(2026, 11, 25, 11, 30));
  });
});