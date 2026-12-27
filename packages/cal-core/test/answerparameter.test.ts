/** An invitee's answer read past a blank or bare status parameter, and the line written back unchanged. */
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, readCalendar, writeCalendar } from "../src/index.js";

const attendee = (params: string): string => `ATTENDEE;${params}:mailto:guest@example.test`;

function calendarWith(params: string) {
  const text = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:meet\r\nDTSTART:20270104T090000Z\r\n${attendee(params)}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  expect(new TextEncoder().encode(attendee(params)).length).toBeLessThanOrEqual(75);
  const read = readCalendar(text, DEFAULT_LIMITS);
  if (!read.ok) throw new Error(`refused: ${read.reason}`);
  return { calendar: read.calendar, text };
}

describe("an answer after an empty attendee status", () => {
  it("reads past an empty status to the accepted one after it", () => {
    const { calendar } = calendarWith("PARTSTAT=;PARTSTAT=ACCEPTED");
    expect(calendar.events[0]!.attendees[0]!.partstat).toBe("ACCEPTED");
  });

  it("reads past a bare status to the one written after it", () => {
    const { calendar } = calendarWith("PARTSTAT;partstat=DECLINED");
    expect(calendar.events[0]!.attendees[0]!.partstat).toBe("DECLINED");
  });

  it("keeps the first status when it is stated, even an unusual one", () => {
    const { calendar } = calendarWith("PARTSTAT=TENTATIVE;PARTSTAT=ACCEPTED");
    expect(calendar.events[0]!.attendees[0]!.partstat).toBe("TENTATIVE");
  });

  it("writes each calendar back exactly as it was read", () => {
    for (const params of [
      "PARTSTAT=;PARTSTAT=ACCEPTED",
      "PARTSTAT;partstat=DECLINED",
      "PARTSTAT=TENTATIVE;PARTSTAT=ACCEPTED",
    ]) {
      const { calendar, text } = calendarWith(params);
      const written = writeCalendar(calendar);
      expect(written.ok).toBe(true);
      if (written.ok) expect(written.text).toBe(text);
    }
  });
});
