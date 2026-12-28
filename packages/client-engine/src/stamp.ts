/**
 * When a message arrived, as a reader reads it — every stamp in the product;
 * every hour goes through {@link clock} (`hour12: false` is not a 24-hour
 * clock and once rendered "24:10"). Three bands: same calendar day → `09:12`;
 * last six days → `Mon 09:12` (a weekday repeats on the seventh, where the
 * band ends); beyond → `2 Aug`, with the year outside the current one.
 * `weekdayClock` asks Intl only for the weekday and composes the clock itself
 * (a combined German pattern renders `Sa., 00:07`); the clock is never
 * Intl-formatted — `zonedFields` pins h23; deliberate, as bare `en` is 12-hour.
 */
import type { EngineMessage } from "@ohmail/wire";
import { dayNumberFromFields, zonedDayNumber, zonedFields } from "./zone.js";

/**
 * Day and month names from Intl, in the caller's locale and the reader's
 * zone — three hardcoded English arrays once stood here, the most-repeated
 * words in the product (a German reader saw "Tue" and "2 Aug"). The locale
 * is a parameter defaulting to English, which keeps this package free of an
 * i18n dependency: no catalogue, no provider; the web app passes the
 * reader's locale. Cached by locale-zone-shape — constructing a formatter is
 * the expensive part and these run once per visible row.
 */
const NAMERS = new Map<string, Intl.DateTimeFormat>();

export function named(
  locale: string, opts: Intl.DateTimeFormatOptions, d: Date, zone: string,
): string {
  const key = `${locale}|${zone}|${opts.weekday ?? ""}|${opts.month ?? ""}|${opts.dateStyle ?? ""}`;
  let fmt = NAMERS.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, { ...opts, timeZone: zone });
    NAMERS.set(key, fmt);
  }
  return fmt.format(d);
}

/**
 * German abbreviations differ when a month is used beside a day. `month` is the row's local month
 * number (1–12) from the caller's zone — never UTC's. The plain `en` and `de` locales each cache
 * their twelve month words once, so a long list formats twelve words instead of one per row;
 * variants such as en-GB and de-CH stay uncached.
 */
const MONTH_WORDS = new Map<string, (string | undefined)[]>([
  ["en", new Array(13)],
  ["de", new Array(13)],
]);

/** The month word from a day-and-month formatter — German context decides the abbreviation. */
function contextualMonth(instant: Date, zone: string, locale: string): string {
  const key = `${locale}|${zone}|day-month`;
  let formatter = NAMERS.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: zone });
    NAMERS.set(key, formatter);
  }
  return formatter.formatToParts(instant).find((part) => part.type === "month")!.value;
}

function datedMonth(instant: Date, zone: string, locale: string, month: number): string {
  const words = MONTH_WORDS.get(locale);
  if (words) {
    const known = words[month];
    if (known !== undefined) return known;
  }
  const word = locale.startsWith("de")
    ? contextualMonth(instant, zone, locale)
    : named(locale, { month: "short" }, instant, zone);
  if (words) words[month] = word;
  return word;
}

const isEnglish = (locale: string): boolean => /^en\b/i.test(locale);

/**
 * The locale a whole date is formatted in: the product's English puts the day before the month and counts
 * 24 hours, and bare `en` is American. Every formatter that writes a day beside its month asks for this one.
 */
export const dateLocale = (locale: string): string => (isEnglish(locale) ? "en-GB" : locale);

/** A calendar date in the reader's locale and zone, with the month written in full: "30 July 2026". */
export function longDateStamp(instant: Date, zone: string, locale = "en"): string {
  return named(dateLocale(locale), { dateStyle: "long" }, instant, zone);
}

/** A date: "30 Jul 2026", "30.07.2026". English takes its month from {@link datedMonth}, as every list does. */
export function dateStamp(instant: Date, zone: string, locale = "en"): string {
  if (!isEnglish(locale)) return named(locale, { dateStyle: "medium" }, instant, zone);
  const f = zonedFields(instant, zone);
  return `${f.day} ${datedMonth(instant, zone, locale, f.month)} ${f.year}`;
}

/** A date with a time: "30 Jul 2026, 09:00", "30.07.2026, 09:00". */
export function dateTimeStamp(instant: Date, zone: string, locale = "en"): string {
  return `${dateStamp(instant, zone, locale)}, ${clock(instant, zone)}`;
}

/** A date-only value, written without shifting it into the reader's time zone. */
export function shortCivilDateStamp(day: string, locale = "en"): string {
  const date = new Date(day);
  const month = datedMonth(date, "UTC", locale, date.getUTCMonth() + 1);
  const number = date.getUTCDate();
  return locale.startsWith("de") ? `${number}. ${month}` : `${number} ${month}`;
}

/**
 * Midnights apart IN THE READER'S ZONE. Positive = in the past; negative = dated in the future.
 *
 * The reader's midnights and not UTC's, because that is what "today" and "yesterday" mean to the
 * person reading. Banded on UTC, every message a Zurich reader received between their midnight and
 * 01:00 (02:00 in summer) was stamped with yesterday's weekday, and a message from 01:30 on the
 * 1st of a month was dated to the last day of the previous one.
 */
export function daysAgo(d: Date, now: Date, zone: string): number {
  return zonedDayNumber(now, zone) - zonedDayNumber(d, zone);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * The wall clock an instant shows in `zone`, as "HH:MM" — zero-padded, 24-hour, ASCII colon.
 *
 * Every hour rendered anywhere in the product comes from here. Throws for an unknown zone and for
 * an invalid instant, exactly as {@link zonedFields} does and for the reason written there: a clock
 * that quietly falls back to UTC is the defect that file exists to prevent. A caller that must
 * survive a bad zone says so with its own `try`.
 */
export function clock(instant: Date, zone: string): string {
  const f = zonedFields(instant, zone);
  return `${pad2(f.hour)}:${pad2(f.minute)}`;
}

/** "Mon 09:12" / "Mo 09:12" — a day inside this week, at a time. */
export function weekdayClock(instant: Date, zone: string, locale = "en"): string {
  return `${named(locale, { weekday: "short" }, instant, zone)} ${clock(instant, zone)}`;
}

/** "12 Sep, 18:00" — a day past this week, at a time. */
export function dateClock(instant: Date, zone: string, locale = "en"): string {
  const f = zonedFields(instant, zone);
  return `${f.day} ${datedMonth(instant, zone, locale, f.month)}, ${clock(instant, zone)}`;
}

/** "Wed 21 Oct, 14:05" — a day this year named in full, at a time. */
export function weekdayDateClock(instant: Date, zone: string, locale = "en"): string {
  return `${named(locale, { weekday: "short" }, instant, zone)} ${dateClock(instant, zone, locale)}`;
}

/**
 * AN INSTANT NAMED IN A SENTENCE — a set time (a resurface, a scheduled send, an away end date) or
 * a past one (a last visit, a stale mirror's "as of", an outage's "since") — by the bands at the
 * top of this file, either side of now and with the clock on every band: same day → `10:00`;
 * within six days → `Fri 10:00`; beyond → `25 Dec, 10:00`, the year added outside the current
 * one. A weekday alone names a day only inside the week: 25 Dec read as "Fri 10:00" on a Friday
 * afternoon. Throws for an unknown zone, as {@link clock} does.
 */
export function appointmentStamp(instant: Date, now: Date, zone: string, locale = "en"): string {
  const days = Math.abs(daysAgo(instant, now, zone));
  if (days === 0) return clock(instant, zone);
  if (days <= 6) return weekdayClock(instant, zone, locale);
  const f = zonedFields(instant, zone);
  if (f.year === zonedFields(now, zone).year) return dateClock(instant, zone, locale);
  return `${f.day} ${datedMonth(instant, zone, locale, f.month)} ${f.year}, ${clock(instant, zone)}`;
}

/** "Wed 5 Aug 2026, 14:32" — the exact instant, for a hover title and the details disclosure. */
export function fullDateTime(instant: Date, zone: string, locale = "en"): string {
  const f = zonedFields(instant, zone);
  return (
    `${named(locale, { weekday: "short" }, instant, zone)} ${f.day} `
    + `${datedMonth(instant, zone, locale, f.month)} ${f.year}, ${clock(instant, zone)}`
  );
}

/**
 * A message's row stamp — the three bands at the top of this file, applied to one message. `time` wins where a row
 * carries one, and no row this product serves does any more: the demo's fixtures used to set it, freezing the demo's
 * shape at whatever was typed; the adapter stopped copying it, so every row derives its stamp from `date` here. The
 * branch stays because the field is still on the type. It lives in this package because the Screener mints rows for
 * senders with no message behind them, and the phone reads the same function.
 */

/**
 * The stamp dates the `Date:` header, unless it is missing, unreadable or later than the row's sort instant (a header
 * after its arrival, `sortAtOf`): then that instant, or the recorded arrival when there is no sort instant. With neither the answer is "" — there
 * is no instant to format; callers render no stamp rather than an empty one. A FUTURE date (a resurfaced or scheduled row) takes the dated branch:
 * `daysAgo` goes negative, and a weekday for something that has not happened reads as the past. The zone is REQUIRED
 * and has no default: every band is a statement about the reader's calendar, and a defaulted call site would render a
 * plausible, well-formatted, two-hours-wrong stamp with nothing in the type system, the suite or the screen saying
 * so.
 */
export function messageStamp(
  m: Pick<EngineMessage, "time" | "date" | "sortAt" | "arrivedAt">,
  now: Date,
  /** The IANA zone the reader is in. REQUIRED — see above. */
  zone: string,
  /** Which language to name the day and month in. English by default — see {@link named}. */
  locale = "en",
  selectBand?: (band: MessageStampBand) => void,
): string {
  if (m.time) return m.time;
  const shown = shownDateOf(m);
  if (!shown) return "";
  const d = new Date(shown);
  if (Number.isNaN(d.getTime())) return "";

  const today = zonedFields(now, zone);
  const f = zonedFields(d, zone);
  const ago = dayNumberFromFields(today) - dayNumberFromFields(f);
  selectBand?.(ago === 0 ? "clock" : "day");
  if (ago === 0) return clock(d, zone);
  if (ago >= 1 && ago <= 6) return weekdayClock(d, zone, locale);

  const stamp = `${f.day} ${datedMonth(d, zone, locale, f.month)}`;
  return f.year === today.year ? stamp : `${stamp} ${f.year}`;
}

type MessageStampBand = "clock" | "day";

/** Use the stamp's chosen band when a sentence needs to name its time or day. */
export function messageStampWithBand(
  m: Pick<EngineMessage, "time" | "date" | "sortAt" | "arrivedAt">,
  now: Date,
  zone: string,
  locale: string,
): { text: string; band?: MessageStampBand } {
  let band: MessageStampBand | undefined;
  const text = messageStamp(m, now, zone, locale, (selected) => {
    band = selected;
  });
  return { text, band };
}

function parseAt(value: string | null | undefined): number {
  return value == null ? Number.NaN : Date.parse(value);
}

/** The instant every stamp of a message dates: the header while it is at or before the sort instant (else the recorded
 * arrival, when there is no sort instant), else that. */
export function shownDateOf(
  m: Pick<EngineMessage, "date" | "sortAt" | "arrivedAt">,
): string | null {
  const sortMs = parseAt(m.sortAt);
  const boundMs = Number.isFinite(sortMs) ? sortMs : parseAt(m.arrivedAt);
  if (!Number.isFinite(boundMs)) return m.date;
  const bound = Number.isFinite(sortMs) ? m.sortAt! : m.arrivedAt!;
  const headerMs = parseAt(m.date);
  return Number.isFinite(headerMs) && headerMs <= boundMs ? m.date : bound;
}
