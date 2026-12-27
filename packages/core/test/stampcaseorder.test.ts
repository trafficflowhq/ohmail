import { describe, expect, it } from "vitest";
import { readLetterInvitation } from "../src/invitation-mail.js";

/**
 * DTSTAMP is UTC, but its letters may arrive in either case; the seconds must survive either way,
 * so delivery order cannot replace the organizer's own update time.
 */

/** One letter's calendar part with the given DTSTAMP. */
function letter(stamp: string) {
  const text = [
    "BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:lunch",
    `DTSTAMP:${stamp}`, "DTSTART:20261228T120000Z", "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  return readLetterInvitation([{ id: "1", contentType: "text/calendar", text }]);
}

describe("a stamp's case", () => {
  it("lowercase letters and lowercase z still give the second", () => {
    expect(letter("20261214t093517z")?.stampedAt).toEqual(new Date("2026-12-14T09:35:17Z"));
    expect(letter("20261214T093517z")?.stampedAt).toEqual(new Date("2026-12-14T09:35:17Z"));
  });

  it("uppercase keeps the second; a floating stamp keeps the invitation with no stamp", () => {
    expect(letter("20261214T093517Z")?.stampedAt).toEqual(new Date("2026-12-14T09:35:17Z"));
    expect(letter("20261214T093517")).toMatchObject({ uid: "lunch", stampedAt: null });
  });
});