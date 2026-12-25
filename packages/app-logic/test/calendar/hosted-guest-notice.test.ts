/**
 * A meeting hosted under a calendar alias the mail addresses do not list: with the alias verified as
 * organizer (`ownOrganizer`), the sample must still see the guests' answers, and the alias's own
 * seat counts no guest.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarSample } from "@ohmail/wire";
import { calendarSampleOf } from "../../src/calendar/alerts/index.js";
import { OWN, ZURICH, calendarOf, event } from "./invitations/fixtures.js";

const zones = intlZones();
const ALIAS = "meetings@studio.test";
const GUEST = "guest-one@elsewhere.test";

const held = (record: CalendarEventRecord): EventWithWrites => ({
  record,
  waiting: null,
  refusal: null,
  refusedWriteId: null,
});

function sampleOf(
  records: readonly CalendarEventRecord[],
  before: CalendarSample | null = null,
): ReturnType<typeof calendarSampleOf> {
  return calendarSampleOf(
    {
      events: records.map(held),
      calendars: [calendarOf()],
      suggestions: [],
      ownAddresses: [OWN],
      zone: ZURICH,
      zones,
    },
    before,
  );
}

const seat = (address: string, answer: "none" | "accepted" | "tentative") => ({
  address,
  name: null,
  role: "required" as const,
  answer,
});

const hosted = (over: Partial<CalendarEventRecord> = {}) =>
  event("hosted-meeting", "20261116", {
    organizer: { address: ALIAS, name: null },
    myAnswer: null,
    writes: [],
    ...over,
  });

describe("a meeting hosted under a calendar alias", () => {
  it("counts guest answers once the alias organizer is verified, over two turns", () => {
    const record = hosted({
      ownOrganizer: true,
      invitees: [seat(ALIAS, "accepted"), seat(GUEST, "none")],
    });
    const first = sampleOf([record]);
    expect(first.invitations.size).toBe(0);
    expect(first.answers.get(record.id)).toEqual([0, 0, 0]);

    const answered = hosted({
      ownOrganizer: true,
      invitees: [seat(ALIAS, "accepted"), seat(GUEST, "accepted")],
    });
    const second = sampleOf([answered], first);
    expect(second.invitations.size).toBe(0);
    expect(second.answers.get(record.id)).toEqual([1, 0, 0]);
  });

  it("keeps answers empty while the alias is unverified, and counts a guest of the mail identity", () => {
    const unverified = sampleOf([hosted({ invitees: [seat(ALIAS, "accepted"), seat(GUEST, "none")] })]);
    expect(unverified.answers.size).toBe(0);

    const mailHosted = sampleOf([
      event("mail-meeting", "20261116", {
        organizer: { address: OWN, name: null },
        myAnswer: null,
        writes: [],
        invitees: [seat("guest-one@elsewhere.test", "tentative")],
      }),
    ]);
    expect(mailHosted.answers.get("mail-meeting")).toEqual([0, 1, 0]);
  });
});
