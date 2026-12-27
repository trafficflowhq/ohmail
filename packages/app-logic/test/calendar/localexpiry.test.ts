/**
 * An invitation's end as the gate reads it: the written end, else what the start and a length say on the reader's
 * own days and clock, so a reminder lasts until the meeting ends where the reader sits.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { calendarLookOf } from "../../src/calendar/alerts/index.js";
import { invitation } from "./invitations/fixtures.js";

const zones = intlZones();
const NEW_YORK = "America/New_York";

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

/** One look over a single held record, drawn on the reader's clock. */
function lookOf(record: CalendarEventRecord) {
  return calendarLookOf({
    events: [held(record)],
    suggestions: [],
    zone: NEW_YORK,
    zones,
    nowMs: Date.UTC(2026, 10, 18, 12, 0),
  });
}

describe("an invitation's end on the reader's clock", () => {
  it("a clock with no zone plus a length runs by elapsed hours across a clock change", () => {
    // 01:30 on the night the clocks go forward: two elapsed hours end at 04:30 local, not 03:30.
    const record = invitation("dawn", "20261118", {
      start: { kind: "floating", value: "20260308T013000" },
      end: null,
      duration: "PT2H",
      endsAt: "2026-03-08T03:30:00Z",
    });
    expect(lookOf(record).invitationEndMs?.("dawn")).toBe(Date.UTC(2026, 2, 8, 8, 30));
  });

  it("a whole day with no length ends at the reader's midnight of the next day", () => {
    const record = invitation("fullday", "20261118", {
      start: { kind: "date", value: "20261118" },
      end: null,
      duration: null,
      endsAt: "2026-11-19T00:00:00Z",
    });
    expect(lookOf(record).invitationEndMs?.("fullday")).toBe(Date.UTC(2026, 10, 19, 5, 0));
  });

  it("a clock with no zone plus a length ends at the elapsed end in the reader's zone", () => {
    const record = invitation("long", "20261118", {
      start: { kind: "floating", value: "20261118T090000" },
      end: null,
      duration: "PT8H",
      endsAt: "2026-11-18T17:00:00Z",
    });
    expect(lookOf(record).invitationEndMs?.("long")).toBe(Date.UTC(2026, 10, 18, 22, 0));
  });

  it("a later-half-of-series record stays without an end when nothing is stored", () => {
    const record = invitation("open", "20261118", {
      start: { kind: "floating", value: "20261118T090000" },
      end: null,
      duration: "PT1H",
      thisAndFuture: true,
      endsAt: null,
    });
    expect(lookOf(record).invitationEndMs?.("open")).toBeNull();
  });
});
