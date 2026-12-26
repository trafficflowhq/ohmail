/**
 * THE INVITATIONS PANEL'S DESTINATION: after a series changes from one day onward, each later day names its own key,
 * so the panel opens the day the reader picked instead of the changed day's own key every time.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import { invitationsInWindow } from "../../../src/calendar/invitations/model.js";
import { OWN, ZURICH, calendarOf, connection, invitation } from "./fixtures.js";

const zones = intlZones();
const wrap = (record: ReturnType<typeof invitation>) => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

const dayKey = (day: number) => String(Date.UTC(2026, 10, day, 8));

function groupsOf(todayKey: string) {
  const master = invitation("oak", "20261116", {
    endsAt: null,
    repeat: { rules: ["FREQ=DAILY;COUNT=4"], added: [], excluded: [] },
  });
  const branch = invitation("oak-later", "20261117", {
    uid: master.uid,
    recurrenceId: dayKey(17),
    thisAndFuture: true,
    start: { kind: "zoned", value: "20261117T100000", zone: ZURICH },
    end: { kind: "zoned", value: "20261117T103000", zone: ZURICH },
  });
  const conn = connection();
  return invitationsInWindow({
    events: [wrap(master), wrap(branch)],
    calendars: [calendarOf()],
    connections: new Map([[conn.id, conn]]),
    ownAddresses: [OWN],
    todayKey,
    zone: ZURICH,
    zones,
    daysAhead: 3,
  });
}

describe("the invitations panel's destination", () => {
  it("names a later day of a series changed from one day on by its own key", () => {
    for (const [todayKey, day] of [
      ["2026-11-18", 18],
      ["2026-11-19", 19],
    ] as const) {
      const g = groupsOf(todayKey);
      expect(g).not.toBeNull();
      expect(g!.toAnswer).toHaveLength(1);
      const row = g!.toAnswer[0]!;
      expect(row.recordId).toBe("oak-later");
      expect(row.ref).toEqual({ event: "oak", occurrence: dayKey(day), day: todayKey });
    }
  });

  it("keeps the changed day's own key when today is that day", () => {
    const g = groupsOf("2026-11-17");
    expect(g).not.toBeNull();
    expect(g!.toAnswer[0]!.ref.occurrence).toBe(dayKey(17));
  });
});
