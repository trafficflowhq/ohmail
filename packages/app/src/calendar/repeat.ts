import type { Text } from "../text/index.js";
import type { PlainDate } from "@ohmail/app-logic/calendar";
import {
  clockTime,
  dayNumberOf,
  eventTimeOf,
  isoOfDay,
  nowIn,
  parseRRule,
  formatRRule,
  draftRepeatShape,
  normalizeRepeatPosition,
  addDays,
  dayOfIso,
  readerZones,
  weekdayOfDay,
  wallInstants,
} from "@ohmail/app-logic/calendar";
import { startMsOf } from "@ohmail/app-logic/calendar/alerts";
import { readerZone } from "@ohmail/app-logic/reader";

export const WEEK = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

export function normalizedRule(value: string | null, comparePositions = false) {
  if (!value) return null;
  const parsed = parseRRule(value);
  if (!parsed) return value.trim();
  // A plain weekly or monthly repeat falls in whole weeks, so a week start cannot change which days it hits.
  const rule =
    comparePositions &&
    parsed.byWeekNo.length === 0 &&
    (parsed.freq !== "WEEKLY" || (parsed.interval === 1 && parsed.bySetPos.length === 0))
      ? { ...parsed, weekStart: "MO" as const }
      : parsed;
  // The formatter orders the fields, but keeps each list in the order it was written.
  return formatRRule(comparePositions ? normalizeRepeatPosition(rule) : rule)
    .split(";")
    .map((field) => {
      const [name, list] = field.split("=");
      return `${name}=${list!.split(",").sort().join(",")}`;
    })
    .join(";");
}

function presetsFor(day: string, preferNumbered: boolean): (string | null)[] {
  const date = dayOfIso(day)!;
  const weekday = WEEK[weekdayOfDay(date)]!;
  const last = addDays(day, 7).slice(0, 7) !== day.slice(0, 7);
  const week = Math.ceil(date.day / 7);
  /* A fifth week is always the last one: no rule counts to five. */
  const ordinal = last && !(preferNumbered && week < 5) ? -1 : week;
  return [
    null,
    "FREQ=DAILY",
    "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
    "FREQ=WEEKLY;BYDAY=" + weekday,
    "FREQ=WEEKLY;INTERVAL=2;BYDAY=" + weekday,
    "FREQ=MONTHLY;BYMONTHDAY=" + date.day,
    "FREQ=MONTHLY;BYDAY=" + ordinal + weekday,
    "FREQ=YEARLY;BYMONTH=" + date.month + ";BYMONTHDAY=" + date.day,
  ];
}

export function repeatPresets(day: string): (string | null)[] {
  return presetsFor(day, false);
}

/**
 * The repeat of an event that moves from one day to another before it is saved: "every year on 22 December" becomes
 * "every year on 13 January", and keeps its end or count. A repeat a person put together from several days stays.
 */
export function repeatOnDay(value: string | null | undefined, from: string, to: string) {
  const rule = value ? parseRRule(value) : null;
  if (!rule || from === to || !dayOfIso(from) || !dayOfIso(to)) return value;
  // Match the pattern alone: any stride follows the ordinary weekly or monthly preset, and the stride returns after.
  // Position comparison keeps a weekday the same when the month number changes; week start rides back from the rule.
  const plain = normalizedRule(formatRRule({ ...rule, interval: 1, count: null, until: null }), true);
  // A rule that names a fourth weekday means that week, not the last one, so the numbered form serves both dates.
  const shaped = normalizeRepeatPosition(rule);
  const preferNumbered = shaped.byDay.length === 1 && shaped.byDay[0]!.ordinal === 4;
  const at = presetsFor(from, preferNumbered).findIndex((preset) => normalizedRule(preset, true) === plain);
  const next = at < 0 ? null : presetsFor(to, preferNumbered)[at];
  const moved = next ? parseRRule(next) : null;
  return moved
    ? formatRRule({
        ...moved,
        weekStart: rule.weekStart,
        interval: rule.interval,
        count: rule.count,
        until: rule.until,
      })
    : value;
}

export function untilForDay(day: string, allDay: boolean, from: string, zone: string): string | null {
  const date = dayOfIso(day);
  if (!date) return null;
  if (allDay) return day.replaceAll("-", "");
  const [hour, minute] = from.split(":").map(Number);
  if (hour === undefined || minute === undefined) return null;
  const [epoch] = wallInstants({ ...date, hour, minute, second: 0 }, zone, readerZones());
  return epoch === undefined ? null : new Date(epoch).toISOString().replace(/[-:]/g, "").replace(".000", "");
}

export function repeatFits(
  value: string,
  start: Parameters<typeof eventTimeOf>[0] | undefined,
  shapes?: readonly string[],
  allowUtc = false,
): boolean {
  if (!shapes?.length || !start) return false;
  const rule = parseRRule(value);
  const first = eventTimeOf(start);
  const shape = rule && first && draftRepeatShape(rule, first, readerZones(), Date.now(), allowUtc);
  return !!shape && shapes.includes(shape);
}

/** The sentence that keeps a repeat from this calendar (it proved no repeat, or not this one), or `null`. */
export function repeatRefusal(
  value: string | null | undefined,
  start: Parameters<typeof eventTimeOf>[0] | undefined,
  shapes: readonly string[] | undefined,
  t: Text,
  allowUtc = false,
): string | null {
  if (!value || repeatFits(value, start, shapes, allowUtc)) return null;
  return t(shapes?.length ? "repeat.unsupported" : "repeat.unavailable");
}

/**
 * All-day reminders count back from civil midnight, independent of the viewer's time zone. With the occurrence's own
 * day, the real clock decides: across a clock change the alert rings at the hour it rings, not at midnight minus.
 */
export function reminderLine(
  minutes: number,
  allDay: boolean,
  locale: string,
  t: Text,
  day?: PlainDate,
): string {
  if (allDay) {
    let days = Math.ceil(minutes / 1440);
    let time = days * 1440 - minutes;
    if (day) {
      const zone = readerZone();
      const zones = readerZones();
      const startMs = startMsOf(day, zone, zones);
      const at = startMs === null ? null : nowIn(startMs - minutes * 60000, zone, zones);
      if (at) {
        days = dayNumberOf(isoOfDay(day))! - dayNumberOf(isoOfDay(at.day))!;
        time = at.minutes;
      }
    }
    return t("edit.alertDayTime", { days, time: clockTime(time, locale) });
  }
  if (!minutes) return t("edit.alertStart");
  if (minutes % 10080 === 0) return t("edit.alertWeeks", { count: minutes / 10080 });
  if (minutes % 1440 === 0) return t("edit.alertDays", { count: minutes / 1440 });
  if (minutes % 60 === 0) return t("edit.alertHours", { count: minutes / 60 });
  if (minutes < 60) return t("edit.alertMinutes", { count: minutes });
  const units = [
    ["week", 10080],
    ["day", 1440],
    ["hour", 60],
    ["minute", 1],
  ] as const;
  const parts: string[] = [];
  let remaining = minutes;
  for (const [unit, size] of units) {
    const count = Math.floor(remaining / size);
    remaining %= size;
    if (count)
      parts.push(new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(count));
  }
  return t("edit.alertMixed", { duration: new Intl.ListFormat(locale).format(parts) });
}
