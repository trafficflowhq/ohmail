import { describe, expect, it } from "vitest";
import { readLetterInvitation } from "../src/invitation-mail.js";

/**
 * A declined proposal is kept only with its stamp, and a stamp may name a fraction of a second:
 * the seconds and the fraction must reach the stored instant, not be dropped with the whole letter.
 */

/** One letter's calendar part: a declined proposal with the given DTSTAMP. */
function declined(stamp: string) {
  const text = [
    "BEGIN:VCALENDAR", "METHOD:DECLINECOUNTER", "BEGIN:VEVENT", "UID:lunch",
    `DTSTAMP:${stamp}`, "DTSTART:20261228T120000Z",
    "ORGANIZER:mailto:host@example.invalid", "ATTENDEE:mailto:guest@example.invalid",
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  return readLetterInvitation([{ id: "1", contentType: "text/calendar", text }]);
}

describe("a stamp with a fraction of a second", () => {
  it("zero milliseconds keep the declined proposal and its stamp", () => {
    const read = declined("20261214T093517.000Z");
    expect(read?.method).toBe("DECLINECOUNTER");
    expect(read?.stampedAt).toEqual(new Date("2026-12-14T09:35:17.000Z"));
  });

  it("a fractional stamp keeps the declined proposal and its milliseconds", () => {
    const read = declined("20261214T093517.453Z");
    expect(read?.method).toBe("DECLINECOUNTER");
    expect(read?.stampedAt).toEqual(new Date("2026-12-14T09:35:17.453Z"));
  });

  it("a whole second is still the same instant", () => {
    expect(declined("20261214T093517Z")?.stampedAt).toEqual(new Date("2026-12-14T09:35:17Z"));
  });
});