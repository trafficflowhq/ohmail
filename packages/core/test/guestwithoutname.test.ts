import { describe, it, expect } from "vitest";
import { parseIcsEvent, icsPeople, icsKicker, type IcsEventPreview } from "../src/ics.js";

/** A REPLY whose answering guest carries no common name must not be credited to the organizer. */

const CRLF = "\r\n";

const reply = (attendee: string): IcsEventPreview => {
  const text = [
    "BEGIN:VCALENDAR",
    "METHOD:REPLY",
    "BEGIN:VEVENT",
    "DTSTART:20270308T100000Z",
    "ORGANIZER;CN=Host:urn:host",
    attendee,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(CRLF);
  const ev = parseIcsEvent(text);
  expect(ev, "the event was dropped").not.toBeNull();
  return ev!;
};

describe("an unnamed guest's decline is not credited to the organizer", () => {
  it("names no one when the answering guest carries no name", () => {
    const ev = reply("ATTENDEE;PARTSTAT=DECLINED:urn:uuid:2f2a8000-33c4-4250-b951-112233445566");
    expect(icsKicker(ev).key).toBe("declined");
    expect(icsPeople(ev)).toEqual({ who: null, invited: null });
  });

  it("names the guest once the guest carries a name", () => {
    const ev = reply("ATTENDEE;CN=Mira;PARTSTAT=DECLINED:urn:uuid:2f2a8000-33c4-4250-b951-112233445566");
    expect(icsPeople(ev)).toEqual({ who: "Mira", invited: null });
  });
});