import { describe, expect, it } from "vitest";
import { readLetterInvitation } from "../src/invitation-mail.js";
import { parseIcsEvent, type CalendarPartText } from "../src/ics.js";

/**
 * THE INVITATION A LETTER CARRIES, read the same from a CR-only calendar text (an older mail
 * program) and from the CRLF one: both readers — the letter's walk and the card's parse — must
 * agree on the same text. The folded line " ning" makes the UID "planning" once unfolding
 * works — the fold drops the break and the one leading space.
 */

const LINES = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "METHOD:REQUEST",
  "BEGIN:VEVENT",
  "UID:plan",
  " ning",
  "SEQUENCE:2",
  "SUMMARY:Lunch",
  "DTSTART:20261228T120000Z",
  "END:VEVENT",
  "END:VCALENDAR",
];

const part = (text: string): CalendarPartText => ({ id: "1", contentType: "text/calendar", text });
const joined = (end: string) => LINES.map((l) => `${l}${end}`).join("");

describe("one text, CR-only and CRLF, one invitation", () => {
  it("a CR-only text keeps a row: the folded UID, the method, the sequence and the start", () => {
    const crOnly = joined("\r");
    const got = readLetterInvitation([part(crOnly)]);
    expect(got).toBeDefined();
    expect(got?.uid).toBe("planning");
    expect(got?.method).toBe("REQUEST");
    expect(got?.sequence).toBe(2);
    expect(got?.startRaw).toBe("20261228T120000Z");
  });

  it("the card's parse reads the same CR-only text", () => {
    const got = parseIcsEvent(joined("\r"));
    expect(got?.uid).toBe("planning");
    expect(got?.method).toBe("REQUEST");
    expect(got?.sequence).toBe(2);
    expect(got?.start.utc).toBe(true);
    expect(got?.start.epochMs).toBe(Date.UTC(2026, 11, 28, 12));
  });

  it("the CRLF text gives the whole same invitation object", () => {
    const crOnly = readLetterInvitation([part(joined("\r"))]);
    expect(crOnly).toBeDefined();
    const crlf = readLetterInvitation([part(joined("\r\n"))]);
    expect(crlf).toEqual(crOnly);
    expect(crlf?.uid).toBe("planning");
  });
});