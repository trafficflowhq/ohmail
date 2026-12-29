/**
 * THE INVITATIONS, as groups worked out from the occurrences the calendar shows and kept by nobody. An
 * invitation is an event the account was asked to: it carries the account's own answer and an organizer who is none
 * of the account's addresses. Held-back records and hidden calendars are already left out of the occurrences.
 */
import { instantOfFloating, momentOrUtc, type EventTime, type ZoneSource } from "@ohmail/cal-core";
import type { CalendarConnectionRecord, CalendarEventRecord, CalendarRecord } from "@ohmail/wire";
import { calendarOffers, connectionAllowsCalendarWrites, viewOnlyOf } from "../offers.js";
import { dayOfIso } from "../grid/days.js";
import { addDays, boundariesOf, daySpanOf } from "../spans/days.js";
import { occurrencesIn, type OccurrenceInput, type ShownOccurrence } from "../window.js";
import { displayAddressee } from "../../text/idn.js";
import type { InvitationRow } from "./contract.js";

export interface InvitationsInput {
  /** The occurrences from today to the last day the device holds. */
  readonly occurrences: readonly ShownOccurrence[];
  readonly connections: ReadonlyMap<string, CalendarConnectionRecord>;
  /** The account's own addresses: an event one of them organizes is no invitation. */
  readonly ownAddresses: readonly string[];
  /** Today on the reader's clock, `YYYY-MM-DD`. */
  readonly todayKey: string;
  readonly zone: string;
  readonly zones: ZoneSource;
}

/** A row that also carries the moment it stands for, so the order survives a repeated local hour. */
export type TimedRow = InvitationRow & { readonly orderMs?: number };

export interface InvitationGroups {
  readonly toAnswer: readonly TimedRow[];
  /** Cancelled by its organizer: struck, with no answer to give. */
  readonly changed: readonly TimedRow[];
  readonly unsupported: readonly TimedRow[];
  readonly answered: readonly TimedRow[];
  /** How many wait for an answer. */
  readonly waiting: number;
}

/** The answer the provider has reported, including a mailed answer on a personal copy. */
export function shownAnswerOf(record: CalendarEventRecord): CalendarEventRecord["myAnswer"] {
  if (record.myAnswer !== null && record.myAnswer !== "none") return record.myAnswer;
  return record.mailAnswer ?? record.myAnswer;
}

export function invitedByOthers(
  record: CalendarEventRecord,
  own: ReadonlySet<string>,
  calendar: Pick<CalendarRecord, "access">,
): boolean {
  const { myAnswer, organizer } = record;
  return (
    calendar.access === "owner" &&
    record.sharedWithoutOrganizer !== true &&
    !record.ownOrganizer &&
    myAnswer !== null &&
    organizer !== null &&
    !own.has(organizer.address.trim().toLowerCase())
  );
}

export function repliesUnsupported(
  calendar: CalendarRecord,
  connection: CalendarConnectionRecord | undefined,
) {
  return connection?.provider === "caldav" && !calendarOffers(connection, calendar, "guests");
}

/**
 * The moment a start stands for, by the reader's clock. A zoneless clock stands at its written hour on the
 * reader's own clock, so it orders with zoned times by moment. A whole day has no moment: it stands before any
 * timed meeting, even one just after midnight.
 */
export function invitationMoment(start: EventTime, zone: string, zones: ZoneSource): number {
  if (start.kind === "date") return Number.MIN_SAFE_INTEGER;
  if (start.kind === "floating")
    return instantOfFloating(start, zone, zones)?.epochMs ?? momentOrUtc(start, zones);
  return momentOrUtc(start, zones);
}

/** Same day first; then by the real moment, so letters and calendar agree when an hour repeats. */
export function compareInvitations(a: TimedRow, b: TimedRow): number {
  if (a.day !== b.day) return a.day < b.day ? -1 : 1;
  if (a.orderMs !== undefined && b.orderMs !== undefined) return a.orderMs - b.orderMs;
  return (a.when?.startMinute ?? -1) - (b.when?.startMinute ?? -1);
}

function rowOf(o: ShownOccurrence, input: InvitationsInput): TimedRow {
  const { record, writes, calendar } = o;
  const connection = input.connections.get(calendar.connectionId);
  const viewOnly = viewOnlyOf(calendar, connection);
  const unsupported = !viewOnly && repliesUnsupported(calendar, connection);
  const span = daySpanOf(o.occurrence, input.zone, input.zones);
  const end = o.occurrence.end;
  const finish = span && !span.allDay ? daySpanOf({ start: end, end }, input.zone, input.zones) : null;
  // Where the zone's offset differs at the two ends — clocks back or springing forward — the end no
  // longer shows a true reading; the real length rides along, for the label to name.
  const between =
    span &&
    finish &&
    finish.first === span.first &&
    (o.occurrence.start.kind === "instant" || o.occurrence.start.kind === "zoned") &&
    (end.kind === "instant" || end.kind === "zoned")
      ? boundariesOf({ start: o.occurrence.start, end }, input.zone, input.zones)
      : null;
  const firstOffset = between === null ? null : input.zones.offsetAt(input.zone, between.first);
  const lastOffset = between === null ? null : input.zones.offsetAt(input.zone, between.last);
  const foldMinutes =
    between !== null && firstOffset !== null && lastOffset !== null && firstOffset !== lastOffset
      ? (between.last - between.first) / 60_000
      : undefined;
  return {
    orderMs: invitationMoment(o.occurrence.start, input.zone, input.zones),
    ref: { event: (o.series ?? record).id, occurrence: o.key, day: o.day },
    recordId: record.id,
    updatedAt: record.updatedAt,
    ...(o.series && o.series.id !== record.id && { seriesUpdatedAt: o.series.updatedAt }),
    title: record.title,
    day: o.day,
    organizer: record.organizer ? displayAddressee(record.organizer.name, record.organizer.address) : "",
    calendarId: calendar.id,
    answer: shownAnswerOf(record) ?? "none",
    cancelled: record.status === "cancelled",
    waiting: writes.waiting,
    ...(writes.replyUnconfirmed && { replyUnconfirmed: true }),
    refusal: writes.refusal,
    refusedWriteId: writes.refusedWriteId,
    viewOnly: viewOnly || unsupported,
    ...(unsupported && { repliesUnsupported: true }),
    connectionStopped: connection !== undefined && !connectionAllowsCalendarWrites(connection),
    // The end's own span pairs the shown end date with the true clock reading; the start span's
    // endMinute can be the wrapped 1440 marker a clock never passed through.
    when:
      span && finish && finish.first !== span.first
        ? { ...span, endDay: finish.first, endMinute: finish.startMinute ?? span.endMinute }
        : span && foldMinutes !== undefined
          ? { ...span, foldMinutes }
          : span,
    place: record.place,
  };
}

function ownSetOf(addresses: readonly string[]): ReadonlySet<string> {
  return new Set(addresses.map((a) => a.trim().toLowerCase()));
}

export function invitationsOf(input: InvitationsInput): InvitationGroups {
  const own = ownSetOf(input.ownAddresses);
  const at = (o: ShownOccurrence) => invitationMoment(o.occurrence.start, input.zone, input.zones);
  const first = new Map<string, ShownOccurrence>();
  for (const o of input.occurrences) {
    // An occurrence still covering today stands, even when it began before: the span's own last day decides.
    if (
      (o.day < input.todayKey &&
        (daySpanOf(o.occurrence, input.zone, input.zones)?.last ?? o.day) < input.todayKey) ||
      o.calendar.access === "busy" ||
      !invitedByOthers(o.record, own, o.calendar)
    )
      continue;
    const before = first.get(o.record.id);
    if (before === undefined || o.day < before.day || (o.day === before.day && at(o) < at(before)))
      first.set(o.record.id, o);
  }
  // On a shared day the whole day stands before any timed meeting: it carries no moment, and sorts first.
  const rows = [...first.values()].map((o) => rowOf(o, input)).sort(compareInvitations);
  const unanswered = rows.filter((r) => !r.cancelled && r.answer === "none");
  const toAnswer = unanswered.filter((r) => !r.repliesUnsupported);
  return {
    toAnswer,
    unsupported: unanswered.filter((r) => r.repliesUnsupported),
    changed: rows.filter((r) => r.cancelled),
    answered: rows.filter((r) => !r.cancelled && r.answer !== "none"),
    waiting: toAnswer.length,
  };
}

/** Group the invitations in the calendar's upcoming mirrored window. */
export function invitationsInWindow({
  events,
  calendars,
  daysAhead,
  ...input
}: Omit<InvitationsInput, "occurrences"> &
  Pick<OccurrenceInput, "events" | "calendars"> & { daysAhead: number }): InvitationGroups | null {
  const from = dayOfIso(input.todayKey);
  const to = from === null ? null : dayOfIso(addDays(input.todayKey, daysAhead));
  if (from === null || to === null) return null;
  // Hosts refreshing their own recurring meetings: with no invitation at all, skip the year's expansion.
  const shownCalendars = new Map(calendars.filter((c) => c.shown).map((c) => [c.id, c] as const));
  const own = ownSetOf(input.ownAddresses);
  const anyInvited = events.some(({ record }) => {
    const calendar = shownCalendars.get(record.calendarId);
    return calendar !== undefined && invitedByOthers(record, own, calendar);
  });
  if (!anyInvited) return invitationsOf({ ...input, occurrences: [] });
  // A year of days is worked out here: only for the events somebody was asked to, a series with all its days.
  const invited = new Set(
    events.flatMap(({ record: r }) => (r.organizer !== null && r.myAnswer !== null ? [r.uid] : [])),
  );
  const occurrences = occurrencesIn({
    events: events.filter(({ record }) => invited.has(record.uid)),
    calendars,
    query: { from, to },
    zone: input.zone,
    zones: input.zones,
  }).shown;
  return invitationsOf({ ...input, occurrences });
}

/** The count the calendar's rail and its switch say. */
export const invitationCountOf = (groups: InvitationGroups): number => groups.waiting;
