/** The invitation rows name the organizer by their real name; a spaces-only name falls back to the address. */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarRecord } from "@ohmail/wire";
import { dayOfIso, occurrencesIn } from "../../../src/calendar/index.js";
import { invitationsOf } from "../../../src/calendar/invitations/index.js";
import { OWN, ZURICH, calendarOf, connection, invitation } from "./fixtures.js";

const zones = intlZones();
const TODAY = "2026-11-16";

function groupsOf(
  records: readonly CalendarEventRecord[],
  calendars: readonly CalendarRecord[] = [calendarOf()],
  waits: (r: CalendarEventRecord) => Partial<EventWithWrites> = () => ({}),
  conn = connection(),
) {
  const events = records.map((record): EventWithWrites => ({
    record,
    waiting: null,
    refusal: null,
    refusedWriteId: null,
    ...waits(record),
  }));
  const occurrences = occurrencesIn({
    events,
    calendars,
    query: { from: dayOfIso(TODAY)!, to: dayOfIso("2027-01-31")! },
    zone: ZURICH,
    zones,
  }).shown;
  return invitationsOf({
    occurrences,
    connections: new Map([[conn.id, conn]]),
    ownAddresses: [OWN],
    todayKey: TODAY,
    zone: ZURICH,
    zones,
  });
}

describe("the organizer as the invitation names it", () => {
  it("falls back to the address when the name is only spaces", () => {
    const g = groupsOf([
      invitation("desk", "20261116", { organizer: { address: "host@example.test", name: "   " } }),
    ]);
    expect(g.toAnswer[0]!.organizer).toBe("host@example.test");
  });

  it("keeps a real name exactly as written, spaces included", () => {
    const g = groupsOf([
      invitation("desk", "20261116", { organizer: { address: "host@example.test", name: " Team " } }),
    ]);
    expect(g.toAnswer[0]!.organizer).toBe(" Team ");
  });
});
