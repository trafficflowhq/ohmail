/**
 * A booked room answers like a guest, but its answer is not an invitee answer: the sample
 * must count only the people. A room accepting alone must not move the tally.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarAnswer, CalendarEventRecord } from "@ohmail/wire";
import { calendarSampleOf } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
const GUEST = "guest-one@elsewhere.test";
const ROOM = "room-cedar@studio.test";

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

const seat = (address: string, answer: CalendarAnswer, resource?: true) => ({
  address,
  name: null,
  role: "required" as const,
  answer,
  ...(resource === true ? { resource } : {}),
});

const booked = (over: Partial<CalendarEventRecord> = {}) =>
  event("room-booking", "20261116", {
    organizer: { address: OWN, name: null },
    myAnswer: null,
    writes: [],
    ...over,
  });

describe("a booked room among the invitees", () => {
  it("keeps the tally unchanged while the room alone accepts", () => {
    const record = booked({
      invitees: [seat(GUEST, "tentative"), seat(ROOM, "none", true)],
    });
    const first = sampleOf([record]);
    expect(first.answers.get(record.id)).toEqual([0, 1, 0]);

    const roomAccepted = booked({
      invitees: [seat(GUEST, "tentative"), seat(ROOM, "accepted", true)],
    });
    const second = sampleOf([roomAccepted]);
    expect(second.answers.get(record.id)).toEqual([0, 1, 0]);
  });

  it("counts the person once, whether the room answered or carries no resource flag", () => {
    const withRoom = booked({
      invitees: [seat(GUEST, "accepted"), seat(ROOM, "accepted", true)],
    });
    expect(sampleOf([withRoom]).answers.get(withRoom.id)).toEqual([1, 0, 0]);

    const personOnly = booked({ invitees: [seat(GUEST, "accepted")] });
    expect(sampleOf([personOnly]).answers.get(personOnly.id)).toEqual([1, 0, 0]);
  });
});
