/**
 * The overnight invitation across a spring-forward night: the end date it shows must carry the end's
 * own clock reading, not the wrapped 1440 marker the list would read as 00:00.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarRecord } from "@ohmail/wire";
import { dayOfIso, occurrencesIn } from "../../../src/calendar/index.js";
import { invitationsOf } from "../../../src/calendar/invitations/index.js";
import { OWN, calendarOf, connection, invitation } from "./fixtures.js";

const zones = intlZones();
const TODAY = "2026-09-05";
const SANTIAGO = "America/Santiago";

function groupsOf(records: readonly CalendarEventRecord[]) {
  const calendars: readonly CalendarRecord[] = [calendarOf()];
  const conn = connection();
  const events = records.map((record): EventWithWrites => ({
    record,
    waiting: null,
    refusal: null,
    refusedWriteId: null,
  }));
  const occurrences = occurrencesIn({
    events,
    calendars,
    query: { from: dayOfIso(TODAY)!, to: dayOfIso("2026-09-12")! },
    zone: SANTIAGO,
    zones,
  }).shown;
  return invitationsOf({
    occurrences,
    connections: new Map([[conn.id, conn]]),
    ownAddresses: [OWN],
    todayKey: TODAY,
    zone: SANTIAGO,
    zones,
  });
}

const nightInvitation = (end: string) =>
  invitation("night", "20260905", {
    start: { kind: "instant", value: "20260906T020000Z" },
    end: { kind: "instant", value: end },
  });

describe("the overnight invitation's finish", () => {
  it("pairs the end date with the end's own clock reading", () => {
    const g = groupsOf([nightInvitation("20260906T040000Z")]);
    expect(g.toAnswer[0]!.when).toMatchObject({
      first: "2026-09-05",
      last: "2026-09-05",
      startMinute: 1320,
      endDay: "2026-09-06",
      endMinute: 60,
    });
  });

  it("keeps one minute past the hour on the morning after", () => {
    const g = groupsOf([nightInvitation("20260906T040100Z")]);
    const when = g.toAnswer[0]!.when!;
    expect(when.last).toBe("2026-09-06");
    expect(when.endDay).toBe("2026-09-06");
    expect(when.endMinute).toBe(61);
  });
});
