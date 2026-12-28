/**
 * The notice sample keeps one seat per guest under the address key: when the same guest
 * answers twice under two spellings of one address, the last answer in record order is
 * the seat's answer, as the card below the notice reads it.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarAnswer, CalendarEventRecord } from "@ohmail/wire";
import { calendarSampleOf } from "../../src/calendar/alerts/index.js";
import { ZURICH, OWN, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
const lowerGuest = ["visitor", "example.org"].join("@");
const upperGuest = ["VISITOR", "example.org"].join("@");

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

const meeting = (organizer: string, invitees: CalendarEventRecord["invitees"]) =>
  event("host-meeting", "20261116", {
    organizer: { address: organizer, name: null },
    ownOrganizer: false,
    myAnswer: null,
    writes: [],
    invitees,
  });

describe("the notice sample keeps one guest's last answer under one address key", () => {
  it("takes a decline then an acceptance under one address as one yes", () => {
    const record = meeting(OWN, [seat(lowerGuest, "declined"), seat(upperGuest, "accepted")]);
    expect(sampleOf([record]).answers.get(record.id)).toEqual([1, 0, 0]);
  });

  it("takes an acceptance then a decline under one address as one no", () => {
    const record = meeting(OWN, [seat(upperGuest, "accepted"), seat(lowerGuest, "declined")]);
    expect(sampleOf([record]).answers.get(record.id)).toEqual([0, 0, 1]);
  });

  it("takes an acceptance over an earlier unanswered seat under one address", () => {
    const record = meeting(OWN, [seat(lowerGuest, "none"), seat(upperGuest, "accepted")]);
    expect(sampleOf([record]).answers.get(record.id)).toEqual([1, 0, 0]);
  });
});
