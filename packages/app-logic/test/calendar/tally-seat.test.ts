/**
 * The notice gate reads addresses under one key, as the cards do: with the account on the
 * encoded spelling of a host, an event organized on the Unicode spelling is still the
 * account's own, and the account's own seat is still not a guest answer.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarAnswer, CalendarEventRecord } from "@ohmail/wire";
import { calendarSampleOf } from "../../src/calendar/alerts/index.js";
import { ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
const ownAddress = ["host", "xn--bcher-kva.example"].join("@");
const unicodeHost = ["host", "bücher.example"].join("@");
const unicodeVisitor = ["visitor", "bücher.example"].join("@");
const encodedVisitor = ["visitor", "xn--bcher-kva.example"].join("@");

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

const meeting = (organizer: string, invitees: readonly CalendarEventRecord["invitees"]) =>
  event("host-meeting", "20261116", {
    organizer: { address: organizer, name: null },
    ownOrganizer: false,
    myAnswer: null,
    writes: [],
    invitees,
  });

describe("the notice gate on two spellings of one host", () => {
  it("keeps the tally when the account lives on the encoded host and the organizer arrives in Unicode", () => {
    const record = meeting(unicodeHost, [seat(unicodeHost, "accepted"), seat(unicodeVisitor, "declined")]);
    expect(sampleOf([record]).answers.get(record.id)).toEqual([0, 0, 1]);
  });

  it("counts each guest once whatever the spelling of organizer and seats", () => {
    const unicodeOrganizer = meeting(unicodeHost, [
      seat(ownAddress, "accepted"),
      seat(encodedVisitor, "declined"),
    ]);
    expect(sampleOf([unicodeOrganizer]).answers.get(unicodeOrganizer.id)).toEqual([0, 0, 1]);

    const unicodeSeats = meeting(ownAddress, [
      seat(unicodeHost, "accepted"),
      seat(unicodeVisitor, "declined"),
    ]);
    expect(sampleOf([unicodeSeats]).answers.get(unicodeSeats.id)).toEqual([0, 0, 1]);

    const control = meeting(ownAddress, [seat(ownAddress, "accepted"), seat(encodedVisitor, "declined")]);
    expect(sampleOf([control]).answers.get(control.id)).toEqual([0, 0, 1]);
  });
});
