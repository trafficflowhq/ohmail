/**
 * THE ORDER OF THE LIST: on one day, an all-day invitation comes before a timed one that starts just after
 * midnight, whatever the letters or the mail add.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { CalendarEventRecord } from "@ohmail/wire";
import { invitationsInWindow } from "../../../src/calendar/invitations/model.js";
import { OWN, ZURICH, calendarOf, connection, invitation } from "./fixtures.js";

const zones = intlZones();
const conn = connection();

const ALL_DAY_FIRST = {
  start: { kind: "date" as const, value: "20261118" },
  end: { kind: "date" as const, value: "20261119" },
};

const EARLY = {
  start: { kind: "zoned" as const, value: "20261118T003000", zone: ZURICH },
  end: { kind: "zoned" as const, value: "20261118T004500", zone: ZURICH },
};

function groupsOf(records: readonly CalendarEventRecord[]) {
  return invitationsInWindow({
    events: records.map((record) => ({ record, waiting: null, refusal: null, refusedWriteId: null })),
    calendars: [calendarOf()],
    connections: new Map([[conn.id, conn]]),
    ownAddresses: [OWN],
    todayKey: "2026-11-16",
    daysAhead: 7,
    zone: ZURICH,
    zones,
  });
}

const titles = (g: ReturnType<typeof groupsOf>) => g?.toAnswer.map((r) => r.title) ?? [];

describe("the day's order of invitations", () => {
  it("keeps an all-day invitation before a timed one starting just after midnight on the same day", () => {
    const g = groupsOf([
      invitation("nine", "20261118"),
      invitation("all", "20261118", ALL_DAY_FIRST),
      invitation("early", "20261118", EARLY),
    ]);
    expect(titles(g)).toEqual(["all", "early", "nine"]);
    expect(g?.waiting).toBe(3);
  });

  it("orders by the day itself, so the whole day wins its place on its own day", () => {
    const g = groupsOf([
      invitation("nine", "20261118"),
      invitation("all", "20261119", {
        start: { kind: "date", value: "20261119" },
        end: { kind: "date", value: "20261120" },
      }),
      invitation("early", "20261118", EARLY),
    ]);
    expect(titles(g)).toEqual(["early", "nine", "all"]);
  });
});
