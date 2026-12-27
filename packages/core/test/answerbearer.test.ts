import { describe, it, expect } from "vitest";
import { icsKicker, icsPeople, parseIcsEvent, type IcsEventPreview } from "../src/ics.js";

/**
 * A REPLY with several guests: the card must name the guest whose PARTSTAT answered — not the
 * first guest on the roster — including when the answerer sits past the retained attendee cap.
 */

const CRLF = "\r\n";

const calendar = (method: string, guests: string[]): IcsEventPreview => {
  const text = [
    "BEGIN:VCALENDAR",
    `METHOD:${method}`,
    "BEGIN:VEVENT",
    "DTSTART:20270308T100000Z",
    "ORGANIZER;CN=Host:urn:host",
    ...guests,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join(CRLF);
  const ev = parseIcsEvent(text);
  expect(ev, "the event was dropped").not.toBeNull();
  return ev!;
};

const PAIR = [
  "ATTENDEE;CN=Lee;PARTSTAT=NEEDS-ACTION:urn:lee",
  "ATTENDEE;CN=Mira;PARTSTAT=DECLINED:urn:mira",
];

describe("a reply with several guests names the one who answered", () => {
  it("names the guest whose PARTSTAT answered, not the first guest", () => {
    const ev = calendar("REPLY", PAIR);
    expect(icsKicker(ev).key).toBe("declined");
    expect(icsPeople(ev)).toEqual({ who: "Mira", invited: null });
    expect(ev.attendees[0]?.name).toBe("Lee"); // the roster's order stays as written
  });

  it("names the answerer even past the retained cap, counting every guest", () => {
    const waiting = Array.from({ length: 8 }, () => "ATTENDEE;CN=Waiting;PARTSTAT=NEEDS-ACTION:urn:wait");
    const ev = calendar("REPLY", [...waiting, "ATTENDEE;CN=Mira;PARTSTAT=DECLINED:urn:mira"]);
    expect(icsPeople(ev)).toEqual({ who: "Mira", invited: null });
    expect(ev.attendees).toHaveLength(8);
    expect(ev.attendeeCount).toBe(9);
  });

  it("a request keeps the organizer and the count, with no answer named", () => {
    const ev = calendar("REQUEST", PAIR);
    expect(ev.replyStatus).toBeNull();
    expect(icsPeople(ev)).toEqual({ who: "Host", invited: 2 });
  });
});