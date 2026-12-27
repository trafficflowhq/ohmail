/**
 * A meeting that changed to cancelled must not announce guest answers: the
 * cancelled event stays out of the tally so the next active sample starts fresh.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarAnswer, CalendarEventRecord } from "@ohmail/wire";
import { calendarSampleOf } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
const GUEST = "guest@example.test";

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

function sampleOf(records: readonly CalendarEventRecord[]): ReturnType<typeof calendarSampleOf> {
  return calendarSampleOf(
    {
      events: records.map(held),
      calendars: [calendarOf()],
      suggestions: [],
      ownAddresses: [OWN],
      zone: ZURICH,
      zones,
    },
    null,
  );
}

const seat = (address: string, answer: CalendarAnswer) => ({
  address,
  name: null,
  role: "required" as const,
  answer,
});

const booked = (over: Partial<CalendarEventRecord> = {}) =>
  event("lunch-gathering", "20261116", {
    organizer: { address: OWN, name: null },
    myAnswer: null,
    writes: [],
    ...over,
  });

describe("a cancelled lunch with a guest who accepted", () => {
  it("keeps the cancelled event out of the answers", () => {
    const record = booked({
      status: "cancelled",
      invitees: [seat(GUEST, "accepted")],
    });
    const sample = sampleOf([record]);
    expect(sample.answers.has(record.id)).toBe(false);
  });

  it("counts the guest when the same event is confirmed", () => {
    const record = booked({
      invitees: [seat(GUEST, "accepted")],
    });
    expect(sampleOf([record]).answers.get(record.id)).toEqual([1, 0, 0]);
  });
});
