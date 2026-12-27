/**
 * An all-day invitation over several days stays answerable through its last day: while a day inside the span is
 * still today, the invitation stands; once the whole span has gone by, nothing is left to answer.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarEventRecord } from "@ohmail/wire";
import { invitationsInWindow } from "../../../src/calendar/invitations/index.js";
import { OWN, ZURICH, calendarOf, connection, invitation } from "./fixtures.js";

const zones = intlZones();
const conn = connection();

/** The all-day invitation from the 15th of November through the 17th, the end written as the 18th (exclusive). */
const trip: CalendarEventRecord = invitation("trip", "20261115", {
  start: { kind: "date", value: "20261115" },
  end: { kind: "date", value: "20261118" },
  endsAt: null,
});

function groupsToday(record: CalendarEventRecord, todayKey: string) {
  return invitationsInWindow({
    events: [{ record, waiting: null, refusal: null, refusedWriteId: null }],
    calendars: [calendarOf()],
    connections: new Map([[conn.id, conn]]),
    ownAddresses: [OWN],
    todayKey,
    zone: ZURICH,
    zones,
    daysAhead: 7,
  })!;
}

describe("a multi-day all-day invitation through the days it stands on", () => {
  it("stays to answer on every day the span still covers", () => {
    for (const todayKey of ["2026-11-16", "2026-11-17"]) {
      const groups = groupsToday(trip, todayKey);
      expect(groups.toAnswer.length, todayKey).toBe(1);
      expect(groups.waiting, todayKey).toBe(1);
      const row = groups.toAnswer[0]!;
      expect(row.recordId, todayKey).toBe("trip");
      expect(row.when?.first, todayKey).toBe("2026-11-15");
      expect(row.when?.last, todayKey).toBe("2026-11-17");
    }
  });

  it("leaves nothing to answer once the last day has gone by", () => {
    const groups = groupsToday(trip, "2026-11-18");
    expect(groups.toAnswer).toEqual([]);
    expect(groups.waiting).toBe(0);
  });
});
