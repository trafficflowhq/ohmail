/**
 * A room or a resource on an event is stored apart from its guests (the `info` role), with its own
 * answer, whichever way the provider marks it: CalDAV's CUTYPE, Google's `resource`, Graph's type.
 */
import { DEFAULT_LIMITS, eventOf, intlZones, readCalendar } from "@ohmail/cal-core";
import type { ChangeItem } from "@ohmail/cal-providers";
import { describe, expect, it } from "vitest";
import { rowsOfObject } from "../src/calendar/index.js";
import { changeOf, draftOf } from "../src/calendar/write-request.js";

const zones = intlZones();
const ROOM = ["kiln-room", "rooms.example"].join("@");
const GUEST = ["petra", "makersfest.example"].join("@");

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
  return mapped.rows[0]!.invitees.map((i) => [i.address, i.role, i.answer]);
}

describe("rooms and resources", () => {
  it.each(["ROOM", "RESOURCE"])("keeps a CUTYPE=%s line apart from the guests, with its answer", (kind) => {
    const text = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//x//EN",
      "BEGIN:VEVENT",
      "UID:r@x.test",
      "DTSTAMP:20261114T100000Z",
      "DTSTART:20261119T080000Z",
      "DTEND:20261119T090000Z",
      "ORGANIZER:mailto:mila@lichtgrat.example",
      `ATTENDEE;CUTYPE=INDIVIDUAL;PARTSTAT=ACCEPTED:mailto:${GUEST}`,
      `ATTENDEE;CUTYPE=${kind};ROLE=REQ-PARTICIPANT;PARTSTAT=DECLINED:mailto:${ROOM}`,
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n");
    expect(inviteesOf(text)).toEqual([
      [GUEST, "required", "accepted"],
      [ROOM, "resource", "declined"],
    ]);
  });
});

describe("a room written back", () => {
  const people = [
    { address: GUEST, name: null, role: "required" as const },
    { address: ROOM, name: "Kiln room", role: "required" as const, resource: true as const },
  ];
  it("goes to the provider's writer as a resource, in a new event and in a change of its invitees", () => {
    const fields = {
      title: "Firing",
      start: { kind: "instant" as const, value: "20261119T080000Z" },
      end: { kind: "instant" as const, value: "20261119T090000Z" },
      notes: null,
      place: null,
      callLink: null,
      busy: true,
      private: false,
      repeat: null,
      invitees: people,
      alarms: [],
    };
    const wanted = [
      { email: GUEST, name: null, optional: false },
      { email: ROOM, name: "Kiln room", optional: false, resource: true },
    ];
    expect(draftOf(fields, "mila@lichtgrat.example")?.attendees).toEqual(wanted);
    expect(changeOf({ invitees: people }, "mila@lichtgrat.example")?.attendees).toEqual(wanted);
  });
});
