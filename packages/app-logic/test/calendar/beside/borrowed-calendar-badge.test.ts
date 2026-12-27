/**
 * THE "TO ANSWER" BADGE ON A BORROWED CALENDAR: a reader calendar holds someone else's copy, so the account can give
 * no answer; the badge stays only where the account can answer, an owner calendar.
 */
import { describe, expect, it } from "vitest";
import { intlZones } from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord } from "@ohmail/wire";
import { dayOfIso, occurrencesIn } from "../../../src/calendar/index.js";
import { comingUpOf, todayRowsOf } from "../../../src/calendar/beside/index.js";
import { ZURICH, calendarOf, invitation } from "../invitations/fixtures.js";

const ZONES = intlZones();
const ORGANIZER = "marco@elsewhere.test";
/** Eight in the morning, Zurich: before the fixture's nine o'clock event. */
const now = { day: "2026-11-16", minute: 480, zone: ZURICH, zones: ZONES };

function shown(records: readonly CalendarEventRecord[], access: "owner" | "reader") {
  const events: EventWithWrites[] = records.map((record) => ({
    record,
    waiting: null,
    refusal: null,
    refusedWriteId: null,
  }));
  return occurrencesIn({
    events,
    calendars: [calendarOf({ access })],
    query: { from: dayOfIso("2026-11-16")!, to: dayOfIso("2026-11-16")! },
    zone: ZURICH,
    zones: ZONES,
  }).shown;
}

describe("the to-answer badge on a borrowed calendar", () => {
  it("holds the event without the badge on a reader calendar", () => {
    const occurrences = shown([invitation("kiln", "20261116")], "reader");
    const today = todayRowsOf(occurrences, now);
    expect(today).toHaveLength(1);
    expect(today[0]?.toAnswer).toBe(false);
    const coming = comingUpOf(occurrences, ORGANIZER, 3, now);
    expect(coming).toHaveLength(1);
    expect(coming[0]?.toAnswer).toBe(false);
  });

  it("keeps the badge on the same invitation on an owner calendar", () => {
    const occurrences = shown([invitation("kiln", "20261116")], "owner");
    const today = todayRowsOf(occurrences, now);
    expect(today).toHaveLength(1);
    expect(today[0]?.toAnswer).toBe(true);
    const coming = comingUpOf(occurrences, ORGANIZER, 3, now);
    expect(coming).toHaveLength(1);
    expect(coming[0]?.toAnswer).toBe(true);
  });
});
