/**
 * A zoneless invitation stands at its written hour on the viewer's own clock. Viewed in Zurich, an early 08:30 stands
 * before a zoned 09:00 Zurich; viewed in UTC the 09:00 Zurich is 08:00 UTC, so it stands first.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { invitationsInWindow } from "../../../src/calendar/invitations/model.js";
import { OWN, ZURICH, calendarOf, connection, invitation } from "./fixtures.js";

const zones = intlZones();
const TODAY = "2026-11-16";

function groupsOf(records: readonly CalendarEventRecord[], zone: string) {
  const conn = connection();
  return invitationsInWindow({
    events: records.map((record): EventWithWrites => ({
      record,
      waiting: null,
      refusal: null,
      refusedWriteId: null,
    })),
    calendars: [calendarOf()],
    daysAhead: 3,
    connections: new Map([[conn.id, conn]]),
    ownAddresses: [OWN],
    todayKey: TODAY,
    zone,
    zones,
  });
}

const records = () => [
  invitation("nine", "20261117"),
  invitation("early", "20261117", {
    start: { kind: "floating", value: "20261117T083000" },
    end: { kind: "floating", value: "20261117T084500" },
  }),
];

describe("a zoneless invitation on the reader's clock", () => {
  it("puts an early 08:30 before a 09:00 Zurich when read in Zurich", () => {
    const g = groupsOf(records(), ZURICH);
    expect(g?.toAnswer.map((r) => r.title)).toEqual(["early", "nine"]);
    expect(g?.waiting).toBe(2);
  });

  it("puts the 09:00 Zurich (08:00 UTC) before the floating 08:30 when read in UTC", () => {
    const g = groupsOf(records(), "UTC");
    expect(g?.toAnswer.map((r) => r.title)).toEqual(["nine", "early"]);
  });
});
