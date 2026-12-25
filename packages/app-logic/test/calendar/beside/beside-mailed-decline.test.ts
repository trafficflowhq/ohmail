/**
 * AN ANSWER SENT BY MAIL, as the provider reports it on a personal copy: a mailed decline counts as declined, so the
 * rest of today and the coming up list leave the event out, and what the reader answered themselves wins.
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

function shown(records: readonly CalendarEventRecord[]) {
  const events: EventWithWrites[] = records.map((record) => ({
    record,
    waiting: null,
    refusal: null,
    refusedWriteId: null,
  }));
  return occurrencesIn({
    events,
    calendars: [calendarOf()],
    query: { from: dayOfIso("2026-11-16")!, to: dayOfIso("2026-11-16")! },
    zone: ZURICH,
    zones: ZONES,
  }).shown;
}

describe("an invitation declined by mail", () => {
  it("leaves out an event with no provider answer that was declined by mail", () => {
    const occurrences = shown([invitation("kiln", "20261116", { myAnswer: null, mailAnswer: "declined" })]);
    expect(occurrences).toHaveLength(1);
    expect(todayRowsOf(occurrences, now)).toEqual([]);
    expect(comingUpOf(occurrences, ORGANIZER, 3, now)).toEqual([]);
  });

  it("leaves out an event awaiting an answer that was declined by mail", () => {
    const occurrences = shown([invitation("clay", "20261116", { mailAnswer: "declined" })]);
    expect(occurrences).toHaveLength(1);
    expect(todayRowsOf(occurrences, now)).toEqual([]);
    expect(comingUpOf(occurrences, ORGANIZER, 3, now)).toEqual([]);
  });
});

describe("the reader's own answer against a mailed one", () => {
  it("keeps an accepted event with a mailed decline, no longer waiting", () => {
    const occurrences = shown([
      invitation("glaze", "20261116", { myAnswer: "accepted", mailAnswer: "declined" }),
    ]);
    const today = todayRowsOf(occurrences, now);
    expect(today).toHaveLength(1);
    expect(today[0]?.toAnswer).toBe(false);
    expect(comingUpOf(occurrences, ORGANIZER, 3, now)).toHaveLength(1);
  });

  it("leaves out an event the reader declined that mail accepted", () => {
    const occurrences = shown([
      invitation("firing", "20261116", { myAnswer: "declined", mailAnswer: "accepted" }),
    ]);
    expect(todayRowsOf(occurrences, now)).toEqual([]);
    expect(comingUpOf(occurrences, ORGANIZER, 3, now)).toEqual([]);
  });

  it("keeps an unanswered event without a mailed answer as waiting for an answer", () => {
    const occurrences = shown([invitation("market", "20261116")]);
    const today = todayRowsOf(occurrences, now);
    expect(today).toHaveLength(1);
    expect(today[0]?.toAnswer).toBe(true);
    expect(comingUpOf(occurrences, ORGANIZER, 3, now)).toHaveLength(1);
  });
});
