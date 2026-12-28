/**
 * Two ATTENDEE lines with the same mail address: the name is not lost when it stands on a later
 * line than the first mention of the address.
 */
import { DEFAULT_LIMITS, eventOf, intlZones, readCalendar } from "@ohmail/cal-core";
import type { ChangeItem } from "@ohmail/cal-providers";
import { describe, expect, it } from "vitest";
import { rowsOfObject } from "../src/calendar/index.js";

const zones = intlZones();
const GUEST = ["petra", "example.test"].join("@");

function inviteesOf(text: string) {
  const parsed = readCalendar(text, DEFAULT_LIMITS);
  if (!parsed.ok) throw new Error("unreadable");
  const item: Extract<ChangeItem, { kind: "upsert" }> = {
    kind: "upsert",
    id: "e.ics",
    version: '"1"',
    event: eventOf(parsed.calendar.events[0]!.component),
    text,
  };
  const mapped = rowsOfObject([item], { zones, ownAddresses: new Set() });
  if (!mapped.ok) throw new Error(mapped.reason);
  return mapped.rows[0]!.invitees;
}

describe("a guest named on a second ATTENDEE line", () => {
  it("keeps the name written on the later line of the two", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:r",
      "DTSTART:20261228T120000Z",
      `ATTENDEE;PARTSTAT=ACCEPTED:mailto:${GUEST}`,
      `ATTENDEE;CN=Petra;ROLE=OPT-PARTICIPANT:mailto:${GUEST}`,
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");
    expect(inviteesOf(text)).toEqual([
      { address: GUEST, name: "Petra", role: "required", answer: "accepted" },
    ]);
  });

  it("keeps the first name when the first line already carries one", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:r",
      "DTSTART:20261228T120000Z",
      `ATTENDEE;CN=Ada;PARTSTAT=ACCEPTED:mailto:${GUEST}`,
      `ATTENDEE;CN=Petra;ROLE=OPT-PARTICIPANT:mailto:${GUEST}`,
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");
    expect(inviteesOf(text)).toEqual([{ address: GUEST, name: "Ada", role: "required", answer: "accepted" }]);
  });
});
