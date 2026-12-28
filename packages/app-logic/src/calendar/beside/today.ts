/**
 * THE CALENDAR BESIDE MAIL: the rest of today, for the Ohbox's blank reading column, and what comes up with one person,
 * for their card. Both read the occurrences the views draw (held-back records and hidden calendars already left
 * out), on the reader's clock; what has ended, was cancelled or was declined is not listed.
 */
import { senderAddressOf } from "@trafficflow/core/mailbox-address";
import { boundariesOf, daySpanOf, type DaySpan } from "../spans/days.js";
import { hueOf } from "../offers.js";
import { invitedByOthers, shownAnswerOf } from "../invitations/model.js";
import type { ShownOccurrence } from "../window.js";
import type { ReaderNow, TodayRow } from "./contract.js";

/** These rows carry only the record's ownership flags, so no own addresses are set to compare the organizer with. */
const NO_OWN: ReadonlySet<string> = new Set<string>();

interface Placed {
  readonly o: ShownOccurrence;
  readonly span: DaySpan;
  readonly begun: boolean;
  readonly ended: boolean;
}

/** Placed on the reader's days, neither cancelled nor declined, mailed one too; null where the zone cannot be read. */
function placed(o: ShownOccurrence, now: ReaderNow): Placed | null {
  if (o.record.status === "cancelled" || shownAnswerOf(o.record) === "declined") return null;
  const span = daySpanOf(o.occurrence, now.zone, now.zones);
  if (span === null) return null;
  const touching = span.first <= now.day && span.last >= now.day;
  const moment = now.nowMs;
  const at =
    !span.allDay && touching && moment !== undefined
      ? boundariesOf(o.occurrence, now.zone, now.zones, true)
      : null;
  return at === null || moment === undefined
    ? { o, span, begun: begunByWall(span, now), ended: endedByWall(span, now) }
    : { o, span, begun: at.first <= moment, ended: at.last <= moment };
}

/** Whether the wall clock says it has begun: today's event from its start, or one begun before today. */
function begunByWall(span: DaySpan, now: ReaderNow): boolean {
  return (
    !span.allDay &&
    (span.first < now.day || (span.first === now.day && (span.startMinute ?? 0) <= now.minute))
  );
}

/** Whether the wall clock says it is over by now: its end is today and not after this minute. */
function endedByWall(span: DaySpan, now: ReaderNow): boolean {
  if (span.allDay || span.last > now.day) return false;
  if (span.last < now.day) return true;
  const end = span.endMinute ?? 0;
  return span.first === now.day && span.startMinute === end ? end < now.minute : end <= now.minute;
}

function rowOf(p: Placed, now: ReaderNow): TodayRow {
  const { o, span } = p;
  const startMinute = span.allDay || span.first < now.day ? null : span.startMinute;
  /* As the views name it: the series' event, and a single changed day by the key our server stored. */
  const event = (o.series ?? o.record).id;
  const key = o.occurrence.source === "override" && !o.record.thisAndFuture ? o.record.recurrenceId : o.key;
  return {
    id: key === null ? o.record.id : `${event}@${key}`,
    ref: { event, occurrence: key, day: o.day },
    title: o.calendar.access === "busy" ? null : o.record.title,
    hue: hueOf(o.calendar.color),
    day: span.first,
    startMinute,
    allDay: span.allDay,
    now: p.begun && !p.ended,
    toAnswer: invitedByOthers(o.record, NO_OWN, o.calendar) && shownAnswerOf(o.record) === "none",
  };
}

/** By day first, then whole days first within each day, then by minute (one begun before today first), then by title,
 * then by id, so two events that agree on all of it still land in the same place whatever order they arrived in. */
function earlier(a: TodayRow, b: TodayRow): number {
  if (a.day !== b.day) return a.day < b.day ? -1 : 1;
  if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
  const am = a.startMinute ?? -1;
  const bm = b.startMinute ?? -1;
  if (am !== bm) return am - bm;
  const byTitle = (a.title ?? "").localeCompare(b.title ?? "");
  if (byTitle !== 0) return byTitle;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** The rest of today: what stands on today and has not ended. */
export function todayRowsOf(occurrences: readonly ShownOccurrence[], now: ReaderNow): readonly TodayRow[] {
  return occurrences
    .map((o) => placed(o, now))
    .filter((p): p is Placed => p !== null && p.span.first <= now.day && p.span.last >= now.day && !p.ended)
    .map((p) => rowOf(p, now))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || earlier(a, b));
}

/** The one key two spellings of an address are compared under: folded, and a non-ASCII host as punycode. */
export const keyOf = (address: string | null | undefined): string | null => {
  if (address == null) return null;
  const folded = address.trim().toLowerCase();
  const at = folded.lastIndexOf("@");
  if (at < 0 || !/[^\x00-\x7F]/.test(folded.slice(at + 1))) return folded;
  const ascii = senderAddressOf(folded);
  // Only a host with a punycode label is a second spelling: folding a look-alike digit or letter would name another host.
  return ascii !== null && /[@.]xn--/.test(ascii) ? ascii : folded;
};

const named = (o: ShownOccurrence, key: string | null): boolean =>
  keyOf(o.record.organizer?.address) === key || o.record.invitees.some((i) => keyOf(i.address) === key);

/** The next `most` events with one person (its organizer or an invitee) that have not ended. */
export function comingUpOf(
  occurrences: readonly ShownOccurrence[],
  address: string,
  most: number,
  now: ReaderNow,
): readonly TodayRow[] {
  const who = keyOf(address);
  if (who === null || who === "") return [];
  return occurrences
    .filter((o) => o.calendar.access !== "busy" && named(o, who))
    .map((o) => placed(o, now))
    .filter((p): p is Placed => p !== null && p.span.last >= now.day && !p.ended)
    .map((p) => rowOf(p, now))
    .sort(earlier)
    .slice(0, most);
}
