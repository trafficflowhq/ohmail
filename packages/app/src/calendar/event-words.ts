import {
  boundariesOf,
  clockTime,
  dayShort,
  daySpanOf,
  eventTimeOf,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";
import type { CalendarTime } from "@ohmail/wire";
import type { Text } from "../text/index.js";
import type { CalendarEventFace } from "./faces.js";
import { endDayOf, type EventDraft } from "./event-draft.js";

export function guestNames(names: readonly string[], locale: string, t: Text, shorten = true): string {
  const list =
    shorten && names.length > 3
      ? [...names.slice(0, 2), t("edit.others", { count: names.length - 2 })]
      : names;
  return new Intl.ListFormat(locale === "en" ? "en-GB" : locale).format(list);
}

export function elapsedWords(minutes: number, locale: string) {
  const total = Math.round(minutes * 60);
  const units = [
    ["day", Math.floor(total / 86400)],
    ["hour", Math.floor(total / 3600) % 24],
    ["minute", Math.floor(total / 60) % 60],
    ["second", total % 60],
  ] as const;
  return new Intl.ListFormat(locale, { type: "unit" }).format(
    units.flatMap(([unit, value]) =>
      value
        ? [new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(value)]
        : [],
    ),
  );
}

export function elapsedShortWords(minutes: number, locale: string, t: Text) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours)
    return new Intl.NumberFormat(locale, { style: "unit", unit: "minute", unitDisplay: "short" }).format(
      rest,
    );
  return rest ? t("freeHoursMinutes", { hours, minutes: rest }) : t("freeHours", { hours });
}

export function draftWhen(draft: EventDraft, locale: string): string {
  const date = dayShort(draft.day, locale);
  const end = endDayOf(draft);
  if (draft.allDay) return end === draft.day ? date : `${date}–${dayShort(end, locale)}`;
  const endDate = end === draft.day ? "" : `${dayShort(end, locale)}, `;
  return `${date}, ${draft.from}–${endDate}${draft.to}`;
}

export function eventWhen(
  { start, end }: { start?: CalendarTime; end?: CalendarTime | null },
  zone: string,
  zones: ZoneSource,
  locale: string,
  length: boolean | "dated" = false,
): string | null {
  const a = start && eventTimeOf(start);
  const b = end && eventTimeOf(end);
  if (!a) return null;
  const span = daySpanOf({ start: a, end: b || a }, zone, zones);
  if (!span) return null;
  const endDate = (day: string) => dayShort(day, locale, span.first.slice(0, 4));
  const date = dayShort(span.first, locale);
  if (span.startMinute === null)
    return length === "dated" && span.last !== span.first ? `${date}–${endDate(span.last)}` : date;
  const from = clockTime(span.startMinute, locale);
  const finish = b && daySpanOf({ start: b, end: b }, zone, zones);
  if (finish && finish.first !== span.first && finish.startMinute !== null) {
    const crossDate = `–${endDate(finish.first)}, ${clockTime(finish.startMinute, locale)}`;
    const tail = length
      ? endClockSuffix({ start: a, end: b || a }, null, finish.startMinute, zone, zones, locale, crossDate)
      : crossDate;
    return `${date}, ${from}${tail}`;
  }
  if (!length || span.endMinute === null) return `${date}, ${from}`;
  const suffix = endClockSuffix(
    { start: a, end: b || a },
    span.startMinute,
    span.endMinute,
    zone,
    zones,
    locale,
  );
  return length === "dated" ? `${date}, ${from}${suffix}` : `${from}${suffix}`;
}

// On the night the clocks go back an end can show its start's reading, or an earlier one: its length says which.
// Where the zone's offset shifts between the ends (back or spring), a reading that moves forward can
// still cover a different span; there too the length says which. A start alone (equal or earlier
// reading with no elapsed time) keeps just its start clock.
function endClockSuffix(
  event: Parameters<typeof boundariesOf>[0],
  startMinute: number | null,
  endMinute: number,
  zone: string,
  zones: ZoneSource,
  locale: string,
  suffix = `–${clockTime(endMinute, locale)}`,
): string {
  const folded = startMinute !== null && endMinute <= startMinute;
  const between = boundariesOf(event, zone, zones);
  if (folded) {
    if (!between || between.last <= between.first) return "";
    return `${suffix} (${elapsedWords((between.last - between.first) / 60_000, locale)})`;
  }
  return suffix + offsetDuration(event, zone, zones, locale, between);
}

// The parenthesized length of an event whose zone offset shifts between its ends, or "" when the
// boundaries are unknown, the offsets match, or either end is not pinned to an instant or zone.
export function offsetDuration(
  event: Parameters<typeof boundariesOf>[0],
  zone: string,
  zones: ZoneSource,
  locale: string,
  between = boundariesOf(event, zone, zones),
): string {
  if (!between) return "";
  const { start, end } = event;
  const pinned =
    (start.kind === "instant" || start.kind === "zoned") && (end.kind === "instant" || end.kind === "zoned");
  const first = zones.offsetAt(zone, between.first);
  const last = zones.offsetAt(zone, between.last);
  const moved = first !== null && last !== null && first !== last;
  return pinned && moved ? ` (${elapsedWords((between.last - between.first) / 60_000, locale)})` : "";
}

export function calendarInterval(
  event: Pick<CalendarEventFace, "start" | "end" | "ref">,
  zone: string,
  zones: ZoneSource,
  today: string,
  locale: string,
  t: Text,
) {
  const span = daySpanOf(event, zone, zones);
  const end = daySpanOf({ start: event.end, end: event.end }, zone, zones);
  const date = (day: string) => dayShort(day, locale, today.slice(0, 4));
  const dated = (day: string, minute: number | null) =>
    minute === null ? date(day) : t("atTime", { day: date(day), time: clockTime(minute, locale) });
  let when = date(event.ref.day);
  if (span !== null) {
    when = dated(span.first, span.startMinute);
    const last = span.allDay ? span.last : end?.first;
    if (last !== undefined && last !== span.first) {
      // The end's own span knows the true clock; the start span's end minute can be the wrapped 1440 marker.
      const lastMinute = span.allDay ? null : (end?.startMinute ?? span.endMinute);
      when = t("interval", { first: when, last: dated(last, lastMinute) });
    } else if (span.endMinute !== null) {
      when += endClockSuffix(event, span.startMinute, span.endMinute, zone, zones, locale);
    }
  }
  return when;
}
