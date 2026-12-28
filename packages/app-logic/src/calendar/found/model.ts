/**
 * FROM MAIL, as rows: the suggestions the mirror holds that the gate lets through, from today on, each with the event
 * Add would write and, where the same event already stands on a shown calendar, the way to it. Worked out on every
 * version and kept by nobody. No letter is read here: the words shown are the record's own text.
 */
import {
  eventTimeOf,
  instantOf,
  instantOfFloating,
  momentOrUtc,
  type EventTime,
  type ZoneSource,
} from "@ohmail/cal-core";
import type { EventWithWrites } from "@ohmail/client-engine/calendar-acts";
import type {
  CalendarConnectionRecord,
  CalendarEventRecord,
  CalendarRecord,
  CalendarSuggestionRecord,
} from "@ohmail/wire";
import type { ListedRef } from "../invitations/index.js";
import { viewOnlyOf } from "../offers.js";
import { daySpanOf } from "../spans/days.js";
import { explicitlyHidden } from "../window.js";
import type { FoundRow } from "./contract.js";
import { fieldsOf, timesOf } from "./fields.js";
import { mayOffer } from "./gate.js";
import { labelKey } from "../../text/label-key.js";

export interface FoundInput {
  readonly suggestions: readonly CalendarSuggestionRecord[];
  readonly events: readonly EventWithWrites[];
  readonly calendars: readonly CalendarRecord[];
  /** Today on the reader's clock, `YYYY-MM-DD`: nothing that starts before it is offered. */
  readonly todayKey: string;
  readonly zone: string;
  readonly zones: ZoneSource;
}

const titleKey = (title: string) => labelKey(title).toLowerCase();
const isDay = (t: EventTime) => t.kind === "date";

/**
 * The same event on a shown calendar: the same title and the same start, both whole days or both timed. Only the
 * records of the offer's own title are scanned, and each record's start is read at most once across all offers.
 * A floating clock time read as UTC is not the viewer's clock, so against a start that names a moment it is the
 * same only when its wall time on the viewer's clock lands on that moment too.
 */
function alreadyOnOf(
  start: EventTime,
  zone: string,
  day: string,
  sameTitle: readonly CalendarEventRecord[],
  zones: ZoneSource,
  seen: Map<CalendarEventRecord, EventTime | null>,
  floatingMoments: Map<EventTime, number | null>,
): ListedRef | null {
  const at = momentOrUtc(start, zones);
  for (const record of sameTitle) {
    let own = seen.get(record);
    if (own === undefined) {
      // A zoned start in a zone no source knows names no moment: the wall read as UTC is a guess, and must
      // not decide "already on". Here it skips the record.
      const saved = eventTimeOf(record.start);
      own = saved?.kind === "zoned" ? instantOf(saved, zones) : saved;
      seen.set(record, own);
    }
    if (own === null || isDay(own) !== isDay(start)) continue;
    // One side floating: that wall time read on the viewer's clock must land on the other side's moment. An
    // unresolved floating side matches nothing. Two floating or two zoned starts compare moments directly.
    if ((start.kind === "floating") !== (own.kind === "floating")) {
      const floating = start.kind === "floating" ? start : own.kind === "floating" ? own : null;
      const other = start.kind === "floating" ? own : start;
      if (floating === null) continue;
      // The moment one floating time stands for does not depend on the offer it is weighed against, so it is
      // asked of the zone source once and held for the other offers of the same title.
      let moment = floatingMoments.get(floating);
      if (moment === undefined) {
        moment = instantOfFloating(floating, zone, zones)?.epochMs ?? null;
        floatingMoments.set(floating, moment);
      }
      if (moment === null || moment !== momentOrUtc(other, zones)) continue;
    } else if (momentOrUtc(own, zones) !== at) {
      continue;
    }
    return { event: record.id, occurrence: null, day };
  }
  return null;
}

export function foundOf(input: FoundInput): FoundRow[] {
  const shown = new Map(
    input.calendars.filter((c) => c.shown && c.access !== "busy").map((c) => [c.id, c] as const),
  );
  const standing = input.events
    .map((e) => e.record)
    .flatMap((r) => {
      const calendar = shown.get(r.calendarId);
      // A null key tests a whole-record hide only, not one occurrence.
      return calendar !== undefined &&
        !r.heldBack &&
        r.status !== "cancelled" &&
        !explicitlyHidden(r, null, null, calendar.access)
        ? [r]
        : [];
    });
  // Grouped on the first offer, so a record of another title never has its start read.
  let byTitle: Map<string, CalendarEventRecord[]> | null = null;
  const seen = new Map<CalendarEventRecord, EventTime | null>();
  const floatingMoments = new Map<EventTime, number | null>();
  const groupByTitle = (): Map<string, CalendarEventRecord[]> => {
    if (byTitle !== null) return byTitle;
    const built = new Map<string, CalendarEventRecord[]>();
    for (const record of standing) {
      const key = titleKey(record.title);
      const group = built.get(key);
      if (group === undefined) built.set(key, [record]);
      else group.push(record);
    }
    byTitle = built;
    return built;
  };
  const rows: { row: FoundRow; at: number }[] = [];
  for (const s of input.suggestions) {
    if (!mayOffer(s)) continue;
    const times = timesOf(s, input.zones);
    const fields = fieldsOf(s, input.zones);
    const when = times === null ? null : daySpanOf(times, input.zone, input.zones);
    if (times === null || fields === null || when === null || when.first < input.todayKey) continue;
    // A clock time without a zone, and a whole day, are weighed on the reader's own clock and not as UTC, so the
    // order is the one the reader sees. Only the sort stamp is made; the row keeps the time as it was written.
    const { start } = times;
    const wall =
      start.kind === "floating"
        ? start.wall
        : start.kind === "date"
          ? { year: start.year, month: start.month, day: start.day, hour: 0, minute: 0, second: 0 }
          : null;
    const sortAt = momentOrUtc(
      wall === null ? start : { kind: "zoned", tzid: input.zone, wall },
      input.zones,
    );
    rows.push({
      at: sortAt,
      row: {
        id: s.id,
        messageId: s.messageId,
        mailboxId: s.mailboxId,
        title: s.proposed.title,
        day: when.first,
        when,
        place: s.proposed.place,
        sourceWords: s.sourceWords,
        fields,
        alreadyOn: alreadyOnOf(
          times.start,
          input.zone,
          when.first,
          groupByTitle().get(titleKey(s.proposed.title)) ?? [],
          input.zones,
          seen,
          floatingMoments,
        ),
      },
    });
  }
  return rows
    .sort((a, b) => (a.row.day === b.row.day ? a.at - b.at : a.row.day < b.row.day ? -1 : 1))
    .map((r) => r.row);
}

/** How many offers wait to be added: the rail's count. */
export const foundCountOf = (rows: readonly FoundRow[]): number =>
  rows.filter((r) => r.alreadyOn === null).length;

/** Calendars that can take an offer and show it after Add. */
export function foundCalendarsOf(
  calendars: readonly CalendarRecord[],
  connections: ReadonlyMap<string, CalendarConnectionRecord>,
): CalendarRecord[] {
  return calendars.filter((c) => c.shown && !viewOnlyOf(c, connections.get(c.connectionId)));
}

/**
 * The calendar Add writes into, among the calendars that are shown and can be written, so what Add makes is read back
 * as on the calendar: the one the settings name for new events where it is one of them, else the first of them in the
 * order they are shown. None: nothing can be added, and Add is not drawn.
 */
export function targetCalendarOf(
  calendars: readonly CalendarRecord[],
  connections: ReadonlyMap<string, CalendarConnectionRecord>,
  preferred: string | null,
): CalendarRecord | null {
  const open = foundCalendarsOf(calendars, connections);
  return open.find((c) => c.id === preferred) ?? open[0] ?? null;
}
