import { describe, expect, it } from "vitest";
import { readLetterInvitation } from "../src/invitation-mail.js";
import type { CalendarPartText } from "../src/ics.js";

/**
 * A REQUEST with an empty or cut DTSTAMP followed by a complete one must keep that stamp: the walk
 * keeps the first DTSTAMP it can read, as it does for DTSTART. A parsed stamp is never replaced.
 */

const part = (text: string): CalendarPartText => ({ id: "p", contentType: "text/calendar", text });

const invitation = (stamps: readonly string[]): string =>
  ["BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:visit", "DTSTART:20270103T120000Z",
    ...stamps, "END:VEVENT", "END:VCALENDAR"].map((l) => `${l}\r\n`).join("");

describe("a first DTSTAMP that cannot be read", () => {
  it("an empty first DTSTAMP keeps the complete stamp after it", () => {
    const got = readLetterInvitation([part(invitation(["DTSTAMP:", "DTSTAMP:20261224T140302Z"]))]);
    expect(got?.stampedAt?.toISOString()).toBe("2026-12-24T14:03:02.000Z");
  });

  it("a cut first DTSTAMP keeps the complete stamp after it", () => {
    const got = readLetterInvitation([part(invitation(["DTSTAMP:202612", "DTSTAMP:20261224T140302Z"]))]);
    expect(got?.stampedAt?.toISOString()).toBe("2026-12-24T14:03:02.000Z");
  });

  it("a first DTSTAMP that reads keeps its own date, not the later one", () => {
    const got = readLetterInvitation([part(invitation(["DTSTAMP:20261220T120000Z", "DTSTAMP:20261224T140302Z"]))]);
    expect(got?.stampedAt?.toISOString()).toBe("2026-12-20T12:00:00.000Z");
  });
});