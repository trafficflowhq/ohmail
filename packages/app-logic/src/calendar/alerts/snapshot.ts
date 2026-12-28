/**
 * WHAT THE PAGE LEAVES THE PHONE: the calendar's snapshot, version 1, made whole each time from the presented calendar.
 * The page has applied every choice and rule; the phone's side holds none. Alerts are the set a surface is handed, and
 * none unless this device rings alerts (the caller asks the gate's refusals and hands the answer in). Days and the
 * month are laid out on the reader's clock. An event's label is the widgets' own switch's (`eventLabel`); one that has
 * no label (an invitation not shown yet) is neither listed nor counted. An event called off or declined is not listed:
 * a widget has no way to strike it through. The record is read closed before it is answered, as the file's writer
 * reads it again.
 */
import {
  addDays,
  dayNumber,
  daysFromCivil,
  daysInMonth,
  plainDate,
  resolveWall,
  wall,
  weekdayOf,
  type PlainDate,
} from "@ohmail/cal-core";
import {
  CALENDAR_SNAPSHOT_VERSION,
  SNAPSHOT_DAYS,
  SNAPSHOT_DAY_EVENTS_MAX,
  SNAPSHOT_WEEK_RADIUS,
  SNAPSHOT_WEEK_MARKS_PER_DAY,
  SUMMARY_AT_START,
  aheadSet,
  eventLabel,
  cleanNoticeText,
  readCalendarSnapshot,
  type CalendarSnapshot,
  type SnapshotDay,
  type SnapshotEvent,
  type SnapshotMonth,
  type SnapshotSummary,
  type SummaryEvent,
} from "@ohmail/client-engine";
import type { CalendarConnectionRecord, CalendarEventRecord } from "@ohmail/wire";
import { nowIn } from "../grid/days.js";
import { dayNumberOf, daySpanOf } from "../spans/days.js";
import { occurrencesIn } from "../window.js";
import { invitedByOthers, repliesUnsupported, shownAnswerOf } from "../invitations/model.js";
import { hueOf } from "../offers.js";
import { verifiedCallLink } from "../call-link.js";
import { alertsAhead, noticeClockOf, startMsOf, type AheadInput } from "./ahead.js";

export interface SnapshotInput extends AheadInput {
  /** The account's scope: the snapshot is that account's, and none is made for a scope that is no account's. */
  readonly scope: string;
  /** This device rings the calendar's alerts: the gate's refusals, asked by the caller. */
  readonly alertsOn: boolean;
  /** "Show titles on widgets". */
  readonly widgetTitles: boolean;
  /** Add presentation data for the phone widgets without changing alert or summary labels. */
  readonly widgetPresentation?: { readonly titles: boolean };
  /** The day's summary is switched on, and when it rings: a whole minute of the day. */
  readonly summaryOn: boolean;
  readonly summaryAt: number;
  readonly summaryTitles?: boolean;
  /** The account's own addresses: an event one of them organizes is no invitation to answer. */
  readonly ownAddresses: readonly string[];
  /** The account's connections by id: a CalDAV one that cannot answer guests keeps its invitations uncounted. */
  readonly connections?: ReadonlyMap<string, CalendarConnectionRecord>;
}

/** A day as a notice names it: the weekday counted from Sunday as 0. */
const dateOf = (day: PlainDate) => ({
  month: day.month,
  dom: day.day,
  dow: (weekdayOf(dayNumber(day)) + 1) % 7,
});

interface PresentationEvent {
  first: number;
  last: number;
  event: SnapshotEvent;
  summaryLabel: SnapshotEvent["label"];
}

/** An occurrence the widget does not list: called off, a busy-only calendar without a busy block, or declined. */
function notListed(record: CalendarEventRecord, busyOnly: boolean): boolean {
  return record.status === "cancelled" || (busyOnly ? !record.busy : shownAnswerOf(record) === "declined");
}

/** The calendar's snapshot for `scope`, or `null` where the scope is no account's or the reader's zone is not known. */
export function calendarSnapshotOf(input: SnapshotInput): CalendarSnapshot | null {
  return makeSnapshot(input, input.zone);
}

/**
 * The day's summary for the in-memory reads alone. A device can report its zone as a bare signed offset
 * ("+05:30"), which the record validator refuses; here the offset is written without its colon, an
 * equivalent spelling of the same offset, so the record checks and the summary reaches the phone. Nothing
 * about the reading changes: every calculation still uses `input.zone`.
 */
export function localSummaryOf(input: SnapshotInput): SnapshotSummary | null {
  const compact = input.zone.replace(/^([+-](?:[01][0-9]|2[0-3])):([0-5][0-9])$/, "$1$2");
  return makeSnapshot(input, compact)?.summary ?? null;
}

function makeSnapshot(input: SnapshotInput, recordZone: string): CalendarSnapshot | null {
  const alerts = aheadSet(input.scope, input.alertsOn ? alertsAhead(input) : [], input.nowMs);
  const today = nowIn(input.nowMs, input.zone, input.zones);
  if (alerts === null || today === null) return null;
  const own = new Set(input.ownAddresses.map((a) => a.trim().toLowerCase()));
  const { year, month } = today.day;
  const firstOfMonth = plainDate(year, month, 1);
  const monthFrom = dayNumber(firstOfMonth);
  const monthTo = daysFromCivil(year, month, daysInMonth(year, month));
  const shownDays = Array.from({ length: SNAPSHOT_DAYS }, (_, i) => addDays(today.day, i));
  const lastDay = Math.max(monthTo, dayNumber(shownDays[SNAPSHOT_DAYS - 1]!));
  const todayN = dayNumber(today.day);
  const firstWeekDay = todayN - SNAPSHOT_WEEK_RADIUS;
  const lastWeekDay = todayN + SNAPSHOT_WEEK_RADIUS;
  const week = input.widgetPresentation !== undefined;
  const { shown } = occurrencesIn({
    events: input.events,
    calendars: input.calendars,
    query: {
      from: addDays(firstOfMonth, week ? Math.min(0, firstWeekDay - monthFrom) : 0),
      to: addDays(firstOfMonth, (week ? Math.max(lastDay, lastWeekDay) : lastDay) - monthFrom),
    },
    zone: input.zone,
    zones: input.zones,
  });

  const listed: PresentationEvent[] = [];
  for (const o of shown) {
    const { record } = o;
    const busyOnly = o.calendar.access === "busy";
    if (notListed(record, busyOnly)) continue;
    const label = busyOnly ? { as: "busy" as const } : eventLabel(record, input.widgetTitles);
    const span = daySpanOf(o.occurrence, input.zone, input.zones);
    const startMs = startMsOf(o.occurrence.start, input.zone, input.zones);
    if (label === null || span === null || startMs === null) continue;
    // An end only where the event states one, a length or an end.
    const endMs =
      record.end !== null || record.duration !== null
        ? startMsOf(o.occurrence.end, input.zone, input.zones)
        : null;
    const hue = hueOf(o.calendar.color);
    const widget =
      input.widgetPresentation && !busyOnly && !record.private && label.as !== "busy"
        ? {
            hue: typeof hue === "number" ? hue % 360 : null,
            title: input.widgetPresentation.titles ? cleanNoticeText(record.title) : null,
            call:
              !span.allDay &&
              endMs !== null &&
              endMs >= startMs &&
              verifiedCallLink(record.callLink) !== null,
          }
        : undefined;
    listed.push({
      first: dayNumberOf(span.first)!,
      last: dayNumberOf(span.last)!,
      summaryLabel: busyOnly ? { as: "busy" } : (eventLabel(record, input.summaryTitles === true) ?? label),
      event: {
        eventId: record.id,
        label,
        startMs,
        endMs: endMs !== null && endMs >= startMs ? endMs : null,
        allDay: span.allDay,
        toAnswer:
          invitedByOthers(record, own, o.calendar) &&
          shownAnswerOf(record) === "none" &&
          !repliesUnsupported(o.calendar, input.connections?.get(o.calendar.connectionId)),
        ...(widget ? { widget } : {}),
      },
    });
  }

  // Each listed day: all day first, then by start.
  const agendas: SummaryEvent[][] = [];
  // The day's first timed start, kept before the cut, so the summary can still name a meeting the list hides.
  const firstTimedStarts: (number | null)[] = [];
  const days: SnapshotDay[] = shownDays.map((day) => {
    const n = dayNumber(day);
    const ordered = listed
      .filter((l) => l.first <= n && n <= l.last)
      .sort(
        ({ event: a }, { event: b }) =>
          Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs || (a.eventId < b.eventId ? -1 : 1),
      );
    firstTimedStarts.push(ordered.find((l) => l.first === n && !l.event.allDay)?.event.startMs ?? null);
    const visible = ordered.slice(0, SNAPSHOT_DAY_EVENTS_MAX);
    agendas.push(
      visible.map(({ event, summaryLabel }) => ({
        label: summaryLabel,
        startMs: event.startMs,
        allDay: event.allDay,
      })),
    );
    return {
      year: day.year,
      date: dateOf(day),
      events: visible.map(({ event }) => event),
      more: ordered.length - visible.length,
    };
  });

  // The widget counts invitations to answer from today; the day's summary counts from its own morning.
  const countFrom = (firstDay: number) => invitationsToAnswer(listed, lastDay, firstDay);

  return readCalendarSnapshot({
    v: CALENDAR_SNAPSHOT_VERSION,
    scope: alerts.scope,
    writtenAt: input.nowMs,
    zone: recordZone,
    alerts: alerts.alerts,
    days,
    month: { year, month, ...monthMarks(listed, monthFrom, monthTo) },
    toAnswer: countFrom(todayN),
    summary: input.summaryOn
      ? summaryOf(input, shownDays, today.minutes, days, agendas, countFrom, firstTimedStarts)
      : null,
    ...(week ? { week: weekMarks(listed, firstWeekDay, lastWeekDay) } : {}),
  });
}

// Invitations the person still has to answer, from a first day to the snapshot's last day: one for each event.
function invitationsToAnswer(
  listed: readonly PresentationEvent[],
  lastDay: number,
  firstDay: number,
): number {
  return new Set(
    listed
      .filter((l) => l.first <= lastDay && l.last >= firstDay && l.event.toAnswer)
      .map((l) => l.event.eventId),
  ).size;
}

function weekMarks(
  listed: readonly PresentationEvent[],
  start: number,
  end: number,
): NonNullable<CalendarSnapshot["week"]> {
  const selected = new Set<SnapshotEvent>();
  const timed = listed.filter(({ event }) => !event.allDay).sort((a, b) => a.event.startMs - b.event.startMs);
  for (let day = start; day <= end; day++) {
    const onThisDay = timed.filter(({ first, last }) => first <= day && last >= day);
    for (const { event } of onThisDay.slice(0, SNAPSHOT_WEEK_MARKS_PER_DAY)) selected.add(event);
  }
  return [...selected].map(({ startMs, endMs, widget }) => ({ startMs, endMs, hue: widget?.hue ?? null }));
}

function monthMarks(
  listed: readonly PresentationEvent[],
  monthFrom: number,
  monthTo: number,
): Pick<SnapshotMonth, "marked" | "colours"> {
  const marked = new Set<number>();
  const monthColours = new Map<number, Set<number>>();
  for (const l of listed) {
    for (let n = Math.max(l.first, monthFrom); n <= Math.min(l.last, monthTo); n += 1) {
      const day = n - monthFrom + 1;
      marked.add(day);
      const hue = l.event.widget?.hue;
      if (hue === undefined || hue === null) continue;
      const colours = monthColours.get(day) ?? new Set<number>();
      if (colours.size < 3) colours.add(hue);
      monthColours.set(day, colours);
    }
  }
  const colours = [...monthColours]
    .sort(([a], [b]) => a - b)
    .map(([day, hues]) => ({ day, hues: [...hues] }));
  return { marked: [...marked].sort((a, b) => a - b), ...(colours.length ? { colours } : {}) };
}

/** The day's summary: at its minute today, or tomorrow where today's has come, with that day's events. */
function summaryOf(
  input: SnapshotInput,
  shownDays: readonly PlainDate[],
  nowMinutes: number,
  days: readonly SnapshotDay[],
  agendas: readonly SummaryEvent[][],
  toAnswerCount: (firstDay: number) => number,
  firstTimedStarts: readonly (number | null)[],
): SnapshotSummary | null {
  const at =
    Number.isInteger(input.summaryAt) && input.summaryAt >= 0 && input.summaryAt <= 1439
      ? input.summaryAt
      : SUMMARY_AT_START;
  // Compare against today's real instant, not the wall clock's minutes: a repeated morning hour that has passed
  // falls to tomorrow, and a skipped one still names the morning it lands in.
  const today = shownDays[0]!;
  const todayMs = resolveWall(
    wall(today.year, today.month, today.day, Math.floor(at / 60), at % 60),
    input.zone,
    input.zones,
  );
  const which = todayMs === null ? (at > nowMinutes ? 0 : 1) : todayMs > input.nowMs ? 0 : 1;
  const day = shownDays[which]!;
  const dayToAnswer = toAnswerCount(dayNumber(day));
  const atMs =
    which === 0
      ? todayMs
      : resolveWall(
          wall(day.year, day.month, day.day, Math.floor(at / 60), at % 60),
          input.zone,
          input.zones,
        );
  if (atMs === null) return null;
  const listed = days[which]!;
  const firstMs = firstTimedStarts[which] ?? null;
  const first = firstMs === null ? null : noticeClockOf(firstMs, atMs, input.zone, input.zones);
  return {
    atMs,
    events: listed.events.length + listed.more,
    first,
    toAnswer: dayToAnswer,
    ...(input.summaryTitles === undefined ? {} : { agenda: agendas[which] }),
  };
}
