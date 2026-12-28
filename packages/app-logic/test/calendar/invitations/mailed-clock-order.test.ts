/**
 * MAILED INVITATIONS FOLLOW THE REAL CLOCK WHEN THE CLOCKS GO BACK: two letters the same night in October, the
 * second one after the switch. Ordered by the reader's local minutes, the later letter would come first, because
 * the earlier one falls into the hour that repeats.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import { letterInvitations } from "../../../src/calendar/invitations/index.js";
import { compareInvitations, invitationsInWindow } from "../../../src/calendar/invitations/model.js";
import { OWN, ZURICH, calendarOf, connection, invitation } from "./fixtures.js";

const zones = intlZones();

const mailed = (id: string, uid: string, startsAt: string, start: string) => ({
  id,
  mailboxId: "box",
  subject: id,
  folder: "INBOX",
  from: { address: "mila@studio.test", name: "Mila" },
  invitation: {
    method: "REQUEST" as const,
    uid,
    recurrenceId: "",
    sequence: 0,
    start,
    startsAt,
    organizer: "mila@studio.test",
    invitedAddress: OWN,
    answer: null,
    answeredAt: null,
  },
});

const early = mailed("A", "uid-a", "2026-10-25T00:45:00.000Z", "20261025T004500Z");
const late = mailed("B", "uid-b", "2026-10-25T01:15:00.000Z", "20261025T011500Z");

const mailedRows = () =>
  letterInvitations({
    letters: [early, late],
    events: [],
    ownAddresses: [OWN],
    todayKey: "2026-10-24",
    zone: ZURICH,
    zones,
  });

describe("mailed invitations when the clocks go back", () => {
  it("keeps the letters in the order of their real moments, not of the repeated local minutes", () => {
    const rows = mailedRows();
    expect(rows.map((row) => row.title)).toEqual(["A", "B"]);
    expect(rows.map((row) => row.when?.startMinute)).toEqual([165, 135]);
    expect(rows.map((row) => row.orderMs)).toEqual([
      Date.parse("2026-10-25T00:45:00.000Z"),
      Date.parse("2026-10-25T01:15:00.000Z"),
    ]);
  });

  it("places the letters among calendar rows of the same day with one comparator", () => {
    const conn = connection();
    const groups = invitationsInWindow({
      events: [
        {
          record: invitation("all-day", "20261025", {
            start: { kind: "date", value: "20261025" },
            end: { kind: "date", value: "20261026" },
          }),
          waiting: null,
          refusal: null,
          refusedWriteId: null,
        },
        {
          record: invitation("timed", "20261025"),
          waiting: null,
          refusal: null,
          refusedWriteId: null,
        },
      ],
      calendars: [calendarOf()],
      connections: new Map([[conn.id, conn]]),
      ownAddresses: [OWN],
      todayKey: "2026-10-24",
      daysAhead: 7,
      zone: ZURICH,
      zones,
    });
    expect(groups).not.toBeNull();
    expect(groups?.toAnswer.map((row) => row.title)).toEqual(["all-day", "timed"]);
    const mixed = [...(groups?.toAnswer ?? []), ...mailedRows()].sort(compareInvitations);
    expect(mixed.map((row) => row.title)).toEqual(["all-day", "A", "B", "timed"]);
  });
});
