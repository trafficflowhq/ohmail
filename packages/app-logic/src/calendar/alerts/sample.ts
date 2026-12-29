/**
 * THE CALENDAR AS THE NOTICES' GATE COMPARES IT, AND WHAT THE GATE LOOKS UP TO NAME AN EVENT. The sample holds ids,
 * instants and closed words, never a title; the look is read only to make a notice the gate has decided on.
 *
 * Read from the presented calendar (the person's waiting writes laid over), so it is what the person sees. NEVER THE
 * PERSON'S OWN CHANGE: an event with a write of this device's that waits, or that the calendar has refused, keeps its
 * place in `invitations` as the sample before had it, and is left out of `standing` and `answers` until the write has
 * gone through. Left out, not carried: the provider's echo of the person's own move then meets no entry to compare
 * with, and the next real change is compared with the event as the echo left it.
 */
import {
  addDays,
  addDuration,
  dayNumber,
  eventTimeOf,
  parseDuration,
  type EventTime,
  type ZoneSource,
} from "@ohmail/cal-core";
import type { CalendarLook, CalendarSample, CalendarStanding } from "@ohmail/client-engine";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type {
  CalendarAnswer,
  CalendarEventRecord,
  CalendarRecord,
  CalendarSuggestionRecord,
} from "@ohmail/wire";
import { noticeClockOf, startMsOf } from "./ahead.js";
import { asWritten } from "../window.js";
import { keyOf as addressOf } from "../beside/today.js";
import { nowIn } from "../grid/days.js";
import { shownAnswerOf } from "../invitations/model.js";

export interface CalendarSampleInput {
  /** The presented calendar: each event with this device's waiting writes laid over (`port.events()`). */
  readonly events: readonly EventWithWrites[];
  readonly calendars: readonly CalendarRecord[];
  /** What letters seem to propose, not yet decided. */
  readonly suggestions: readonly CalendarSuggestionRecord[];
  /** The account's own addresses: an event one of them organizes is the person's own. */
  readonly ownAddresses: readonly string[];
  /** The reader's zone, by its name: where a whole day or a clock with no zone starts. */
  readonly zone: string;
  readonly zones: ZoneSource;
}

/** The invitee answers a sample counts, in the order the gate names them: yes, maybe, no. */
const COUNTED: readonly CalendarAnswer[] = ["accepted", "tentative", "declined"];

function startOf(record: CalendarEventRecord, zone: string, zones: ZoneSource): number | null {
  const start = eventTimeOf(record.start);
  return start === null ? null : startMsOf(start, zone, zones);
}

/**
 * A single event's written end: the written end when given, else what the start and a length say on the reader's own
 * clock — a day to its next midnight, a clock with no zone plus a length read as elapsed hours.
 */
function writtenEndOf(record: CalendarEventRecord, zone: string, zones: ZoneSource): EventTime | null {
  if (record.repeat !== null || record.thisAndFuture) return null;
  if (record.end !== null) return eventTimeOf(record.end);
  const start = eventTimeOf(record.start);
  if (start === null || (start.kind !== "date" && start.kind !== "floating")) return null;
  const given = record.duration === null ? null : parseDuration(record.duration);
  const length = given !== null && !given.negative ? given : null;
  if (length === null) return start.kind === "date" ? addDays(start, 1) : start;
  return start.kind === "date"
    ? addDuration(start, length, zones)
    : addDuration({ kind: "zoned", wall: start.wall, tzid: zone }, length, zones, "occurrence");
}

/** The calendar's part of a notice sample, with `before` the sample the caller compared last (or `null`). */
export function calendarSampleOf(input: CalendarSampleInput, before: CalendarSample | null): CalendarSample {
  const own = new Set(input.ownAddresses.map(addressOf));
  const shown = new Map(input.calendars.filter((c) => c.shown === true).map((c) => [c.id, c] as const));
  const invitations = new Set<string>();
  const standing = new Map<string, CalendarStanding>();
  const answers = new Map<string, readonly [number, number, number]>();
  for (const { record, waiting } of input.events) {
    // An invitation not shown yet, and anything on a calendar that is not shown, is in none of the four.
    const calendar = shown.get(record.calendarId);
    if (record.heldBack !== false || calendar === undefined) continue;
    const mine = waiting !== null || record.writes.length > 0;
    const organizer = record.organizer === null ? null : addressOf(record.organizer.address);
    if (
      record.sharedWithoutOrganizer !== true &&
      record.myAnswer !== null &&
      organizer !== null &&
      !record.ownOrganizer &&
      !own.has(organizer)
    ) {
      // Somebody else's event the person is in. On a shared calendar the account writes it asks for no answer.
      const asked = calendar.access !== "writer";
      const waits = asked && shownAnswerOf(record) === "none" && record.status !== "cancelled";
      if (asked && (mine ? (before === null ? waits : before.invitations.has(record.id)) : waits))
        invitations.add(record.id);
      if (mine) continue;
      // A zone nobody knows, once the server has read the calendar's zones: the written clock stands, so the
      // notice survives a reader who travels.
      const parsed = eventTimeOf(record.start);
      if (parsed !== null) {
        const start = asWritten(parsed, calendar, input.zones);
        const startMs = startMsOf(start, input.zone, input.zones);
        if (startMs !== null) {
          const { value } = record.start;
          const wall =
            start.kind === "date" || start.kind === "floating"
              ? { readerTime: { kind: start.kind, value } }
              : {};
          standing.set(record.id, { startMs, status: record.status, ...wall });
        }
      }
      continue;
    }
    const organizes =
      organizer === null ? record.myAnswer === null : own.has(organizer) || record.ownOrganizer === true;
    // A cancelled event announces no guest answers; the next active sample starts fresh.
    if (mine || !organizes || record.status === "cancelled") continue;
    // A verified alias organizer's own seat is not a guest answer, and a booked room is not a guest.
    // One seat per address key, set in record order, so the last eligible answer under a spelling
    // is the seat's answer, as the card under the notice reads it.
    const seats = new Map<string | null, CalendarAnswer>();
    for (const i of record.invitees) {
      if (i.resource === true) continue;
      const key = addressOf(i.address);
      if (own.has(key) || (record.ownOrganizer === true && organizer === key)) continue;
      seats.set(key, i.answer);
    }
    if (seats.size === 0) continue;
    const counts: [number, number, number] = [0, 0, 0];
    for (const answer of seats.values()) {
      const slot = COUNTED.indexOf(answer);
      if (slot !== -1) counts[slot]! += 1;
    }
    answers.set(record.id, counts);
  }
  return { invitations, standing, answers, found: new Set(input.suggestions.map((s) => s.id)) };
}

export interface CalendarLookInput {
  /** The presented calendar, as the sample read it. */
  readonly events: readonly EventWithWrites[];
  readonly suggestions: readonly CalendarSuggestionRecord[];
  readonly zone: string;
  readonly zones: ZoneSource;
  /** When the notice is drawn: what today and tomorrow are. */
  readonly nowMs: number;
}

/** What the gate looks up to make a calendar notice it has decided on. */
export function calendarLookOf(input: CalendarLookInput): CalendarLook {
  const events = new Map(input.events.map((e) => [e.record.id, e.record] as const));
  const proposed = new Map(input.suggestions.map((s) => [s.id, s] as const));
  // The reader's day once: a late sync must not announce a start on an earlier day, whatever UTC says.
  const shown = nowIn(input.nowMs, input.zone, input.zones);
  const today = shown === null ? null : dayNumber(shown.day);
  return {
    event(id) {
      const r = events.get(id);
      if (r === undefined) return null;
      return {
        noticed: { id: r.id, title: r.title, private: r.private, heldBack: r.heldBack },
        allDay: r.start.kind === "date",
      };
    },
    invitationEndMs(id) {
      const r = events.get(id);
      if (r === undefined) return undefined;
      const written = writtenEndOf(r, input.zone, input.zones);
      const end = written === null ? Date.parse(r.endsAt ?? "") : startMsOf(written, input.zone, input.zones);
      const start = startOf(r, input.zone, input.zones);
      return end !== null && start !== null && Number.isFinite(end) && end >= start ? end : null;
    },
    found(id) {
      const s = proposed.get(id);
      const start = s === undefined ? null : eventTimeOf(s.proposed.start);
      return start === null ? null : startMsOf(start, input.zone, input.zones);
    },
    beforeToday(startMs) {
      if (today === null) return false;
      const at = nowIn(startMs, input.zone, input.zones);
      return at !== null && dayNumber(at.day) < today;
    },
    clock(startMs, readerTime) {
      if (readerTime === undefined) return noticeClockOf(startMs, input.nowMs, input.zone, input.zones);
      const wall = eventTimeOf(readerTime);
      const instant = wall === null ? null : startMsOf(wall, input.zone, input.zones);
      return instant === null ? null : noticeClockOf(instant, input.nowMs, input.zone, input.zones);
    },
  };
}
