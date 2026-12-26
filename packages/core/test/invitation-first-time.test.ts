import { describe, expect, it } from "vitest";
import { readLetterInvitation } from "../src/invitation-mail.js";
import { parseIcsEvent, type CalendarPartText } from "../src/ics.js";

/**
 * A broken first DTSTART — empty, or out of range — must not cost the invitation its start: the
 * walk keeps the first DTSTART it can parse, as the card's parse does. A start that parses but has
 * no honest instant (floating) still wins over a later one.
 */

const part = (text: string): CalendarPartText => ({ id: "1", contentType: "text/calendar", text });

const invitation = (startLines: readonly string[]): string =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:lunch", "SUMMARY:Lunch",
    ...startLines, "END:VEVENT", "END:VCALENDAR"].map((l) => `${l}\r\n`).join("");

describe("a broken first DTSTART", () => {
  it("an empty first DTSTART keeps the valid UTC start after it", () => {
    const text = invitation(["DTSTART:", "DTSTART:20261228T120000Z"]);
    const got = readLetterInvitation([part(text)]);
    const card = parseIcsEvent(text);
    expect(got?.startRaw).toBe("20261228T120000Z");
    expect(got?.startsAt?.getTime()).toBe(Date.UTC(2026, 11, 28, 12));
    expect(got?.startsAt?.getTime()).toBe(card?.start.epochMs);
  });

  it("an out-of-range first DTSTART keeps the valid UTC start after it", () => {
    const text = invitation(["DTSTART:20261332T090000", "DTSTART:20261228T120000Z"]);
    const got = readLetterInvitation([part(text)]);
    const card = parseIcsEvent(text);
    expect(got?.startRaw).toBe("20261228T120000Z");
    expect(got?.startsAt?.getTime()).toBe(Date.UTC(2026, 11, 28, 12));
    expect(got?.startsAt?.getTime()).toBe(card?.start.epochMs);
  });

  it("a floating start that parses keeps the row, with no instant, against a later valid one", () => {
    const text = invitation(["DTSTART:20261201T090000", "DTSTART:20261228T120000Z"]);
    const got = readLetterInvitation([part(text)]);
    expect(got?.startRaw).toBe("20261201T090000");
    expect(got?.startsAt).toBeNull();
  });
});