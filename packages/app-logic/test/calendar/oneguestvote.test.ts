/**
 * The notice sample tallies guest answers under one address key: a guest listed under
 * both the Unicode and the encoded spelling of one host is the same guest, counted once.
 * Two guests on that host with different local parts stay two.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarAnswer, CalendarEventRecord } from "@ohmail/wire";
import { calendarSampleOf } from "../../src/calendar/alerts/index.js";
import { ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
const ownAddress = ["host", "xn--bcher-kva.example"].join("@");
const unicodeVisitor = ["first-visitor", "bücher.example"].join("@");
const encodedVisitor = ["first-visitor", "xn--bcher-kva.example"].join("@");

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
      ownAddresses: [ownAddress],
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

describe("the notice sample counts one guest once across two spellings of a host", () => {
  it("counts a guest listed under both spellings once", () => {
    const record = meeting(ownAddress, [seat(unicodeVisitor, "accepted"), seat(encodedVisitor, "accepted")]);
    expect(sampleOf([record]).answers.get(record.id)).toEqual([1, 0, 0]);
  });

  it("counts two guests on that host with different local parts separately", () => {
    const other = ["second-visitor", "xn--bcher-kva.example"].join("@");
    const record = meeting(ownAddress, [seat(unicodeVisitor, "accepted"), seat(other, "accepted")]);
    expect(sampleOf([record]).answers.get(record.id)).toEqual([2, 0, 0]);
  });
});
