import { describe, expect, it } from "vitest";
import { parseIcsEvent } from "../src/ics.js";

function invite(organizerCn: string, attendeeCn: string): string {
  return [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART:20261228T090000Z",
    "SUMMARY:Team",
    `ORGANIZER;CN=${organizerCn}:mailto:jo@example.test`,
    `ATTENDEE;CN=${attendeeCn}:mailto:r@example.test`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

describe("RFC 6868 carets in invitation names", () => {
  it("decodes carets in the organizer and the attendee name, keeping both emails", () => {
    const ev = parseIcsEvent(invite("Jo ^'Joey^' A^^B", "R^^D"));
    expect(ev?.organizer?.name).toBe('Jo "Joey" A^B');
    expect(ev?.attendees[0]?.name).toBe("R^D");
    expect(ev?.organizer?.email).toBe("jo@example.test");
    expect(ev?.attendees[0]?.email).toBe("r@example.test");
  });

  it("maps a doubled caret, a caret-n and an unknown pair as the calendar reader does", () => {
    const ev = parseIcsEvent(invite("A^^nB^nC^x", "plain"));
    expect(ev?.organizer?.name).toBe("A^nB\nC^x");
  });

  it("leaves a plain name alone", () => {
    const ev = parseIcsEvent(invite("Jo", "plain"));
    expect(ev?.organizer?.name).toBe("Jo");
  });
});