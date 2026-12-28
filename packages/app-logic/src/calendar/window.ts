/**
 * THE OCCURRENCES OF A SPAN OF DAYS, derived on every version from what the engine holds and never kept. The core
 * expands every series over one window; an invitation not yet shown and a calendar that is not shown are left out;
 * an expansion that stopped at a ceiling says so (`capped`), so a view never draws a short list as whole.
 */
import {
  civilFromDays,
  dateOf,
  dayNumber,
  expandAll,
  localDay,
  eventTimeOf,
  exactSeconds,
  instantOf,
  keyTimeOf,
  momentOrUtc,
  nominalDays,
  occurrenceOf,
  parseDuration,
  storedTimeOf,
  recurrenceKeyString,
  MS_PER_DAY,
  type EventTime,
  type ExpansionStop,
  type Occurrence,
  type PlainDate,
  type ZoneSource,
} from "@ohmail/cal-core";
import { withCalendarFields, type EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type { CalendarEventRecord, CalendarRecord, CalendarWindow } from "@ohmail/wire";
import type { HeldSpan } from "./port.js";
import type { GridItem } from "./grid/place.js";
import { seriesOfRecords } from "./records.js";
import { daySpanOf } from "./spans/days.js";

export interface SpanQuery {
  /** The first and the last day of the span, both drawn. */
  readonly from: PlainDate;
  readonly to: PlainDate;
}

/** One occurrence on screen, with the record it stands for, the series' own record and its calendar. */
export interface ShownOccurrence {
  readonly occurrence: Occurrence;
  /** The occurrence's key string in its series; null for an event that does not repeat. */
  readonly key: string | null;
  /** Its first day on the reader's clock, `YYYY-MM-DD`: the day a view opens it at. */
  readonly day: string;
  /** The record the occurrence is drawn from: the series', or the changed day's. */
  readonly record: CalendarEventRecord;
  /** The series' own record where there is one (the event a write on the series names). */
  readonly series: CalendarEventRecord | null;
  /** What waits for the record, and why a write was refused. */
  readonly writes: EventWithWrites;
  readonly calendar: CalendarRecord;
  /** Its time zone is known to nobody: the times stand as written, on the reader's own clock, and the view says so. */
  readonly zoneUnknown?: true;
  /** Its zone is not known here, and the server has not worked it out yet: no view places it, and says so. */
  readonly zonePending?: true;
}

export interface SpanOccurrences {
  readonly shown: readonly ShownOccurrence[];
  readonly hiddenBusy: readonly GridItem[];
  readonly capped: boolean;
  readonly stoppedBy: readonly ExpansionStop[];
}

export interface OccurrenceInput {
  readonly events: readonly EventWithWrites[];
  readonly calendars: readonly CalendarRecord[];
  readonly query: SpanQuery;
  /** The reader's zone: whole days and clock times without a zone are read in it. */
  readonly zone: string;
  readonly zones: ZoneSource;
}

/**
 * A span's window in milliseconds, wide enough for any zone: a day either side of the span's days read as UTC, so
 * no occurrence of a drawn day is left out by the reader's offset. A view places each one on its own days.
 */
export function windowOf(query: SpanQuery): { startMs: number; endMs: number } {
  return {
    startMs: (dayNumber(query.from) - 1) * MS_PER_DAY,
    endMs: (dayNumber(query.to) + 2) * MS_PER_DAY,
  };
}

/** The same attendee copy: same hide mark, and the same organizer address apart from spelling (capitals, mailto:). */
const sameCopy = (a: CalendarEventRecord, b: CalendarEventRecord): boolean => {
  const address = (source: CalendarEventRecord): string | undefined => {
    const raw = source.organizer?.address;
    return raw === undefined
      ? undefined
      : raw
          .trim()
          .toLowerCase()
          .replace(/^mailto:/, "");
  };
  return a.hideAttendee === b.hideAttendee && address(a) === address(b);
};

/** Explicit Hide belongs to one attendee copy, including its replaced occurrence. */
export function explicitlyHidden(
  record: CalendarEventRecord,
  series: CalendarEventRecord | null | undefined,
  key: string | null,
  access: CalendarRecord["access"] | undefined,
): boolean {
  if (access !== "owner" || !record.hideAttendee) return false;
  const hiddenAt = (source: CalendarEventRecord) =>
    source.hiddenOccurrences?.some((at) => at === "" || at === key) === true;
  return (
    hiddenAt(record) ||
    (!!series &&
      series.calendarId === record.calendarId &&
      series.uid === record.uid &&
      sameCopy(series, record) &&
      hiddenAt(series))
  );
}

/**
 * A time in a zone nobody knows, read as a clock time without one: the best that can be said of it, once the server
 * has read what the event's own file says of the zone.
 */
export const asWritten = (
  t: EventTime,
  calendar: Pick<CalendarRecord, "zonesRead">,
  zones: ZoneSource,
): EventTime =>
  calendar.zonesRead === true && t.kind === "zoned" && instantOf(t, zones) === null
    ? { kind: "floating", wall: t.wall }
    : t;

/** No two clocks on Earth are further apart than this: a date read in one zone and shown in another. */
const CLOCKS_APART_DAYS = 2;

/**
 * An event that does not repeat and stands days away from the span, told by the dates written in it. A calendar holds
 * thousands, and a view draws a few of them: only those near it are worked out on the reader's clock. One that has
 * only a length and no written end stands near the span while its length still reaches it: a short one that ended
 * long ago is left out, a long one is kept.
 */
function farFrom(query: SpanQuery): (record: CalendarEventRecord) => boolean {
  const stamp = (n: number): string => dayIdOfNumber(n).replaceAll("-", "");
  const before = stamp(dayNumber(query.from) - CLOCKS_APART_DAYS);
  const after = stamp(dayNumber(query.to) + CLOCKS_APART_DAYS);
  const shortBefore = stamp(dayNumber(query.from) - CLOCKS_APART_DAYS - 2);
  return ({ repeat, recurrenceId, start, end, duration }) => {
    if (repeat !== null || recurrenceId !== "") return false;
    if (start.value.slice(0, 8) > after) return true;
    if (duration === null) return (end ?? start).value.slice(0, 8) < before;
    if (end !== null || start.value.slice(0, 8) >= shortBefore) return false;
    const written = parseDuration(duration);
    return (
      written !== null && !written.negative && nominalDays(written) * 86400 + exactSeconds(written) <= 86400
    );
  };
}

export function occurrencesIn(input: OccurrenceInput): SpanOccurrences {
  const calendars = new Map(input.calendars.filter((c) => c.shown).map((c) => [c.id, c] as const));
  const far = farFrom(input.query);
  const held = input.events.filter(
    (e) => !e.record.heldBack && calendars.has(e.record.calendarId) && !far(e.record),
  );
  const drawn = withOccurrenceEdits(held, input.zones);
  const byRecord = new Map(drawn.map((e) => [e.record, e] as const));
  const beforeEdits = drawn === held ? null : new Map(held.map((e) => [e.record.id, e] as const));
  const visibleCancellations = new Map<string, ReadonlySet<string>>();
  for (const { record, answers } of drawn) {
    const changed = answers?.filter((answer) => answer.refusal === "answer_changed");
    if (changed?.length) visibleCancellations.set(record.id, new Set(changed.map((answer) => answer.at)));
  }
  const made = seriesOfRecords(
    drawn.map((e) => e.record),
    visibleCancellations,
  );
  const { startMs, endMs } = windowOf(input.query);
  const expansion = expandAll(made.series, { startMs, endMs, viewerZone: input.zone }, input.zones);
  const shown: ShownOccurrence[] = [];
  const hiddenBusy: GridItem[] = [];
  for (const occurrence of expansion.occurrences) {
    const record = made.recordOf(occurrence.event);
    const writes = record === undefined ? undefined : byRecord.get(record);
    const calendar = record === undefined ? undefined : calendars.get(record.calendarId);
    if (record === undefined || writes === undefined || calendar === undefined) continue;
    /* An event is never left out for its zone. In one nobody knows it stands where its own clock writes it, and says
       so. The expansion looks wider for such a time, so only a day of the span takes it. */
    const start = asWritten(occurrence.start, calendar, input.zones);
    const end = asWritten(occurrence.end, calendar, input.zones);
    const zoneUnknown = start !== occurrence.start || end !== occurrence.end;
    const known = localDay(start, input.zone, input.zones);
    const first = known ?? (start.kind === "zoned" ? dateOf(start.wall) : null);
    if (first === null) continue;
    if (known === null || start !== occurrence.start) {
      if (dayNumber(first) > dayNumber(input.query.to)) continue;
      if (dayNumber(first) < dayNumber(input.query.from)) {
        // A zone still pending: only its start day counts, as before. A zone known to be unknown:
        // the event may still stand into the span, so ask the days it holds.
        if (start === occurrence.start) continue;
        const span = daySpanOf({ start, end }, input.zone, input.zones);
        if (span === null || span.last < dayIdOfNumber(dayNumber(input.query.from))) continue;
      }
    }
    const series = made.masterOf(occurrence.event) ?? null;
    const key =
      occurrence.source === "single"
        ? null
        : occurrence.source === "override" && !record.thisAndFuture
          ? record.recurrenceId
          : recurrenceKeyString(occurrence.key);
    // A cancelled or declined meeting no longer occupies the hour, even while hidden.
    const inactive = record.status === "cancelled" || record.myAnswer === "declined";
    if (explicitlyHidden(record, series, key, calendar.access)) {
      if (record.busy && !inactive) hiddenBusy.push({ id: record.id, start, end });
      continue;
    }
    if (
      inactive &&
      [record, series].some((source) => source?.removedOccurrences?.some((at) => at === "" || at === key))
    )
      continue;
    if (
      series &&
      key !== null &&
      byRecord
        .get(series)
        ?.removals?.some(
          (scope) =>
            scope.kind === "record" ||
            scope.at === key ||
            (scope.kind === "following" && /^-?\d+$/.test(key) && Number(key) >= Number(scope.at)),
        )
    )
      continue;
    // A sync can bring in the day's own copy before the provider confirms the answer on it.
    const generated = occurrence.source === "rule";
    const sameAttendee =
      series &&
      occurrence.source === "override" &&
      !record.thisAndFuture &&
      record.myAnswer !== null &&
      record.status !== "cancelled" &&
      sameCopy(record, series);
    const answerWrites = generated ? writes : sameAttendee ? byRecord.get(series) : undefined;
    const changed =
      series && writes.waiting === null && record.status !== "cancelled"
        ? byRecord.get(series)?.answers?.find((a) => a.at === key && a.refusal === "answer_changed")
        : undefined;
    const asked =
      changed ?? answerWrites?.answers?.find((a) => a.at === key && a.refusal !== "answer_changed");
    const providerDay = beforeEdits === null ? writes : beforeEdits.get(record.id);
    const confirmed =
      sameAttendee && providerDay?.record.recurrenceId === key ? providerDay.providerAnswer : undefined;
    const own = asked?.refusal && asked.asked != null && asked.asked === confirmed ? undefined : asked;
    shown.push({
      occurrence: zoneUnknown ? { ...occurrence, start, end } : occurrence,
      ...(zoneUnknown && { zoneUnknown }),
      ...(known === null && { zonePending: true as const }),
      key,
      day: dayIdOfNumber(dayNumber(first)),
      record: own?.answer ? { ...record, myAnswer: own.answer } : record,
      series,
      writes: own
        ? {
            ...writes,
            stage: own.stage,
            waiting: own.waiting,
            refusal: own.refusal,
            refusedWriteId: own.refusedWriteId,
            replyUnconfirmed: own.replyUnconfirmed,
          }
        : writes,
      calendar,
    });
  }
  return { shown, hiddenBusy, capped: expansion.capped, stoppedBy: expansion.stoppedBy };
}

/** Lay queued edits over the same recurrence keys the provider uses for its confirmed overrides. */
function withOccurrenceEdits(held: EventWithWrites[], zones: ZoneSource): EventWithWrites[] {
  const changes: EventWithWrites[] = [];
  const replaced = new Set<CalendarEventRecord>();
  for (const master of held) {
    if (!master.occurrenceEdits?.length) continue;
    const { record } = master;
    const members = held.filter(
      ({ record: member }) =>
        member.calendarId === record.calendarId &&
        (record.uid === "" ? member.id === record.id : member.uid === record.uid),
    );
    const made = seriesOfRecords(members.map((member) => member.record));
    // Prefer the newest part of a split series that contains the original occurrence.
    const seriesByStart = made.series
      .map((series) => {
        const start = series.master?.start ?? null;
        return { series, start, at: start === null ? -Infinity : momentOrUtc(start, zones) };
      })
      .sort((a, b) => b.at - a.at);
    if (seriesByStart.length === 0) continue;
    const first = eventTimeOf(record.start);
    const byKey = new Map<string, EventWithWrites>();
    for (const edit of master.occurrenceEdits) {
      let day: Occurrence | null = null;
      for (const { series, start } of seriesByStart) {
        const key = keyTimeOf(edit.at, start ?? first);
        if (key !== null) day = occurrenceOf(series, key, zones);
        if (day !== null) break;
      }
      const source = day && made.recordOf(day.event);
      if (!day || !source) continue;
      if (source.recurrenceId === edit.at && !source.thisAndFuture) replaced.add(source);
      const prior = byKey.get(edit.at)?.record ?? {
        ...source,
        recurrenceId: edit.at,
        thisAndFuture: false,
        start: storedTimeOf(day.start),
        end: storedTimeOf(day.end),
        duration: null,
        repeat: null,
      };
      byKey.set(edit.at, {
        record: withCalendarFields(prior, edit.change),
        stage: edit.stage,
        waiting: edit.waiting,
        refusal: null,
        refusedWriteId: null,
      });
    }
    changes.push(...byKey.values());
  }
  return changes.length ? [...held.filter(({ record }) => !replaced.has(record)), ...changes] : held;
}

/** The days before which, and after which, the device holds nothing: where a view offers Load earlier, and says so. */
export interface SpanEdge {
  /** The first day held, where days before it lie at the provider; null when the span starts inside what is held. */
  readonly earlier: string | null;
  /** The last day held, where days after it lie at the provider; null when the span ends inside what is held. */
  readonly later: string | null;
}

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");
/** A civil day by its number, written `YYYY-MM-DD`; it reads no zone. */
function dayIdOfNumber(days: number): string {
  const { year, month, day } = civilFromDays(days);
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/**
 * Where the span meets the edges of what this device holds: the served window counted from today, its start widened
 * by every span loaded on purpose that reaches it. Compared with what is held, never with today alone.
 */
export function edgeOf(
  query: SpanQuery,
  held: { readonly window: CalendarWindow; readonly loaded: readonly HeldSpan[] },
  today: PlainDate,
): SpanEdge {
  let fromMs = (dayNumber(today) - held.window.daysBack) * MS_PER_DAY;
  for (const span of [...held.loaded].sort((a, b) => b.toMs - a.toMs))
    if (span.fromMs < fromMs && span.toMs >= fromMs - MS_PER_DAY) fromMs = span.fromMs;
  const spanFromMs = dayNumber(query.from) * MS_PER_DAY;
  let lastHeld = dayNumber(today) + held.window.daysAhead;
  // A span loaded past the window's last day carries the edge on, when it starts within a day of what is held.
  for (const span of [...held.loaded].sort((a, b) => a.fromMs - b.fromMs)) {
    const first = Math.floor(span.fromMs / MS_PER_DAY);
    const last = Math.floor(span.toMs / MS_PER_DAY);
    if (first <= lastHeld + 1 && last > lastHeld) lastHeld = last;
  }
  return {
    earlier: spanFromMs < fromMs ? dayIdOfNumber(Math.floor(fromMs / MS_PER_DAY)) : null,
    later: dayNumber(query.to) > lastHeld ? dayIdOfNumber(lastHeld) : null,
  };
}
