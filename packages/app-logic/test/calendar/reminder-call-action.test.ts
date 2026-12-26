/**
 * A reminder offers join only where the meeting link can open: a link the URL reader accepts but the verified
 * reader refuses (one holding a space, for instance) never earns the join act, whatever acts the surface carries.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { NoticeAct, NoticeAhead } from "@ohmail/client-engine";
import { alertsAhead } from "../../src/calendar/alerts/index.js";
import { ZURICH, calendarOf, invitation } from "./invitations/fixtures.js";

const zones = intlZones();
/** Sunday 15 November 2026, 13:00 in Zurich. */
const NOW = Date.UTC(2026, 10, 15, 12, 0);
const ACTS: readonly NoticeAct[] = ["join", "again"];

const alerts = (callLink: string): NoticeAhead[] =>
  alertsAhead({
    events: [
      {
        record: invitation("standup", "20261116", {
          myAnswer: "accepted",
          alarms: [{ minutesBefore: 10, method: "notice" }],
          callLink,
        }),
        waiting: null,
        refusal: null,
        refusedWriteId: null,
      },
    ],
    calendars: [calendarOf()],
    zone: ZURICH,
    zones,
    nowMs: NOW,
    showTitles: true,
    acts: ACTS,
  });

describe("join on a reminder only where the meeting link can open", () => {
  it("a link holding a space rings with the other acts, join left out", () => {
    const found = alerts("https://calls.example/a b");
    expect(found).toHaveLength(1);
    expect(found[0]!.atMs).toBe(Date.UTC(2026, 10, 16, 7, 50));
    expect(found[0]!.acts).toEqual(["again"]);
  });

  it("the same address percent-encoded opens: join stays, in order", () => {
    const found = alerts("https://calls.example/a%20b");
    expect(found).toHaveLength(1);
    expect(found[0]!.atMs).toBe(Date.UTC(2026, 10, 16, 7, 50));
    expect(found[0]!.acts).toEqual(["join", "again"]);
  });
});
