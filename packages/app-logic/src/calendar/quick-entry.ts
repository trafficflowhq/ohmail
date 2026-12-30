import { dayOfIso } from "./grid/days.js";
import { addDays, weekdayOfDay, weekStartOf } from "./spans/days.js";
import {
  civil,
  clockWord,
  completeDotted,
  dayNumber,
  EVERY,
  MONTHS,
  NEXT,
  numericDate,
  PLACE,
  RANGE,
  stripOrdinals,
  WEEKDAYS,
} from "./quick-tokens.js";

type Word = { text: string; key: string; from: number; to: number };
type Part<T> = { size: number; value: T; keep?: boolean };
type DatePart = { day: string; endDay?: string };
type DateEnd = { day: string; month: number; year?: number };
type ClockPart = { from: number; to?: number };
type Reading = {
  title: string;
  marks: readonly (readonly [number, number])[];
  day?: string;
  endDay?: string;
  from?: number;
  to?: number;
  allDay?: boolean;
  place?: string;
  zone?: string;
  guest?: string;
  alert?: number;
};

const DAY = 1440;
const RELATIVE = new Map([
  ["today", 0],
  ["heute", 0],
  ["tomorrow", 1],
  ["morgen", 1],
  ["übermorgen", 2],
  ["uebermorgen", 2],
]);
const found = <T>(size: number, value: T, keep = false): Part<T> => ({ size, value, keep });
const keyAt = (words: Word[], index: number): string => words[index]?.key ?? "";

function namedDate(words: Word[], at: number, today: string): Part<DateEnd> | undefined {
  const first = keyAt(words, at);
  // one trailing comma before the year separates month from day in either order
  const second = keyAt(words, at + 1).replace(/,$/, "");
  const startsWithDay = Number.isFinite(dayNumber(first));
  const month = MONTHS.findIndex((names) =>
    names.includes((startsWithDay ? second : first).replace(/\.$/, "")),
  );
  const day = dayNumber(startsWithDay ? first : second);
  if (month < 0 || !Number.isFinite(day)) return undefined;
  const yearWord = keyAt(words, at + 2);
  const year = /^\d{4}$/.test(yearWord) ? Number(yearWord) : undefined;
  const read = civil(day, month + 1, today, year);
  return read ? found(year === undefined ? 2 : 3, { day: read, month, year }) : undefined;
}

function namedRange(words: Word[], at: number, today: string): Part<DatePart> | undefined {
  const short = /^(\d{1,2})\.?[-–—](\d{1,2})\.?$/.exec(keyAt(words, at));
  if (short) {
    const month = MONTHS.findIndex((names) => names.includes(keyAt(words, at + 1).replace(/\.$/, "")));
    const yearWord = keyAt(words, at + 2);
    const year = /^(?:19|20)\d{2}$/.test(yearWord) ? Number(yearWord) : undefined;
    const day = civil(Number(short[1]), month + 1, today, year);
    const endDay = civil(Number(short[2]), month + 1, day ?? today, year);
    return day && endDay && month >= 0 && Number(short[2]) >= Number(short[1])
      ? found(year === undefined ? 2 : 3, { day, endDay })
      : undefined;
  }
  // Two dotted day.month ends: the far one is read from the near one, so an earlier month rolls into the next year.
  const near = numericDate(keyAt(words, at), today);
  if (near && RANGE.has(keyAt(words, at + 1))) {
    const word = keyAt(words, at + 2);
    const named = namedDate(words, at + 2, near);
    // A far end of a day alone ("bis 15.") lies in the near one's month; its dot tells it from an hour.
    const alone = /^\d{1,2}\.$/.test(word) && !clockWord(keyAt(words, at + 3));
    const far =
      named?.value.day ??
      numericDate(alone ? near.slice(0, 8) + word.slice(0, -1).padStart(2, "0") : word, near);
    return far && far >= near ? found(2 + (named?.size ?? 1), { day: near, endDay: far }) : undefined;
  }
  const first = namedDate(words, at, today);
  if (!first || !RANGE.has(keyAt(words, at + first.size))) return undefined;
  const last = namedDate(words, at + first.size + 1, first.value.day);
  if (last && last.value.day >= first.value.day)
    return found(first.size + 1 + last.size, { day: first.value.day, endDay: last.value.day });
  // A day number without a month of its own lies in the first one's month, behind it. A plain number is a day only where
  // nothing but a place follows it: "12 Teilnehmer" are people.
  const written = keyAt(words, at + first.size + 1);
  const after = keyAt(words, at + first.size + 2);
  const end = first.value.day.slice(0, 8) + String(dayNumber(written)).padStart(2, "0");
  const alone = /^\d+$/.test(written)
    ? after === "" || PLACE.has(after)
    : !clockWord(after) && !RANGE.has(after) && !MONTHS.flat().includes(after);
  return alone && dayOfIso(end) && end > first.value.day
    ? found(first.size + 2, { day: first.value.day, endDay: end })
    : undefined;
}

/** A day number in front of the range takes the month of the named day behind it, and only when nothing but the date follows. */
function bareRange(words: Word[], at: number, today: string): Part<DatePart> | undefined {
  const bare = dayNumber(keyAt(words, at));
  const named = namedDate(words, at + 2, today);
  if (!Number.isFinite(bare) || !named || !RANGE.has(keyAt(words, at + 1))) return undefined;
  if (/^\d/u.test(keyAt(words, at + 2 + named.size))) return undefined;
  const day = civil(bare, named.value.month + 1, today, named.value.year);
  return day && day <= named.value.day ? found(named.size + 2, { day, endDay: named.value.day }) : undefined;
}

function weekdayPart(words: Word[], at: number, today: string): Part<DatePart> | undefined {
  const word = keyAt(words, at);
  const prefixed = NEXT.has(word) || EVERY.has(word) || ["this", "diesen"].includes(word);
  const i = at + Number(prefixed);
  const name = keyAt(words, i).replace(/\.$/, "");
  const weekday = WEEKDAYS.findIndex((names) => names.includes(name));
  // A two-letter form is a weekday when it starts with a capital, or when a dot marks it at the start of the line.
  const plain = name.length === 2 && !prefixed;
  // "Fr." at the start is more often Frau than Friday: only a time or a date behind it makes it a day.
  const lady = name === "fr" && !/^\d/.test(keyAt(words, i + 1));
  // The day written out behind it goes first.
  const next = keyAt(words, i + 1);
  const dated = /^\d{1,2}\.$/.test(next) || !!(numericDate(next, today) ?? namedDate(words, i + 1, today));
  const marked =
    i === 0 ? words[i]?.text.endsWith(".") && !lady && !dated : /^[A-Z]/.test(words[i]?.text ?? "");
  if (weekday < 0 || (plain && !marked)) return undefined;
  const before = keyAt(words, at - 1);
  if ((before === "the" && keyAt(words, i + 1) === "after") || ["first", "erste", "ersten"].includes(before))
    return undefined;
  const monday = weekStartOf(today, 0);
  const inWeek = addDays(monday, weekday);
  const day = NEXT.has(word) || inWeek <= today ? addDays(inWeek, 7) : inWeek;
  return found(prefixed ? 2 : 1, { day }, EVERY.has(word));
}

function dateAt(words: Word[], at: number, today: string, absoluteBase = today): Part<DatePart> | undefined {
  const word = keyAt(words, at);
  const relative = RELATIVE.get(word);
  if (relative !== undefined) return found(1, { day: addDays(today, relative) });
  if (word === "day" && keyAt(words, at + 1) === "after" && keyAt(words, at + 2) === "tomorrow")
    return found(3, { day: addDays(today, 2) });
  if (word === "in") {
    const amount = keyAt(words, at + 1);
    const unit = keyAt(words, at + 2);
    if (/^\d{1,3}$/.test(amount) && /^(?:days?|tag(?:en?)?|weeks?|wochen?)$/.test(unit))
      return found(3, { day: addDays(today, Number(amount) * (unit.startsWith("w") ? 7 : 1)) });
  }
  const prefixed = ["on", "am", "den", "vom", "von", "from"].includes(word);
  const i = at + Number(prefixed);
  const range = namedRange(words, i, today) ?? bareRange(words, i, today);
  if (range) return found(range.size + Number(prefixed), range.value);
  const named = namedDate(words, i, absoluteBase);
  if (named) return found(named.size + Number(prefixed), { day: named.value.day });
  // a year typed after a spaced dot-date belongs to it: one reading over both tokens
  const token = keyAt(words, i);
  const yearToken = keyAt(words, i + 1);
  const spacedYear = /^\d{1,2}\.\d{1,2}\.$/.test(token) && /^\d{4}$/.test(yearToken);
  const numeric = spacedYear ? token + yearToken : word === "am" ? completeDotted(token) : token;
  const exact = numericDate(numeric, absoluteBase);
  if (exact) return found((spacedYear ? 2 : 1) + Number(prefixed), { day: exact });
  const weekday = weekdayPart(words, i, today);
  return weekday ? found(weekday.size + Number(prefixed), weekday.value, weekday.keep) : undefined;
}

type Clock = { hour: number; minute: number; suffix: string; explicit: boolean };
function clock(word: string, suffix = ""): Clock | undefined {
  const match = /^(\d{1,2})(?:[:.](\d{2}))?(am|pm)?$/.exec(word);
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  const sign = match[3] ?? suffix;
  const max = sign === "am" || sign === "pm" ? 12 : 23;
  if (hour > max || (max === 12 && hour === 0) || minute > 59) return undefined;
  return { hour, minute, suffix: sign, explicit: !!(match[2] || sign) };
}
function clockMinute({ hour, minute, suffix }: Clock): number {
  return (suffix === "am" || suffix === "pm" ? (hour % 12) + (suffix === "pm" ? 12 : 0) : hour) * 60 + minute;
}

function clockAt(words: Word[], at: number, today: string): Part<ClockPart> | undefined {
  const prefix = keyAt(words, at);
  const headed = /^(?:at|um|from|von)$/.test(prefix);
  const i = at + Number(headed);
  const word = keyAt(words, i);
  if (["noon", "mittags"].includes(word)) return found(1 + Number(headed), { from: 720 });
  const compact = word.split(/[-–—]/);
  const suffixAt = keyAt(words, i + 1);
  let standalone = clockWord(suffixAt) ? suffixAt : "";
  // "am Freitag" is a date prefix when the last time token only reads as a 24-hour clock.
  const last = compact.at(-1)!;
  if (standalone === "am" && dateAt(words, i + 1, today) && clock(last)?.explicit && !clock(last, "am"))
    standalone = "";
  if (compact.length === 2) {
    const end = clock(compact[1]!, standalone);
    const start = clock(compact[0]!);
    if (!start || !end || (!headed && !start.explicit && !end.explicit)) return undefined;
    // A start written with minutes is not marked am/pm, yet a growing afternoon range still means pm.
    const inheritsEnd =
      start.suffix === "" &&
      end.suffix === "pm" &&
      start.hour < 12 &&
      end.hour < 12 &&
      start.hour * 60 + start.minute < end.hour * 60 + end.minute;
    if (
      (!start.explicit || inheritsEnd) &&
      /^(am|pm)$/.test(end.suffix) &&
      start.hour >= 1 &&
      start.hour <= 12
    ) {
      // An end at noon counts up from morning, so start takes the opposite half.
      start.suffix =
        end.hour === 12 && start.hour <= 11
          ? end.suffix === "pm"
            ? "am"
            : "pm"
          : start.hour > end.hour && start.hour !== 12 && end.suffix === "pm"
            ? "am"
            : end.suffix;
    }
    const from = clockMinute(start);
    const to = clockMinute(end);
    if (from === to) return undefined;
    return found(1 + Number(headed) + Number(!!standalone), { from, to: to < from ? to + DAY : to });
  }
  const one = clock(word, standalone);
  if (!one || (!headed && !one.explicit)) return undefined;
  return found(1 + Number(headed) + Number(!!standalone), { from: clockMinute(one) });
}

function minutesAt(words: Word[], at: number): Part<number> | undefined {
  const amount = keyAt(words, at + 1);
  const unit = keyAt(words, at + 2);
  if (!/^\d{1,4}$/.test(amount)) return undefined;
  const factor = /^(?:min|minute[ns]?)$/.test(unit)
    ? 1
    : /^(?:h|hrs?|hours?|std|stunden?)$/.test(unit)
      ? 60
      : /^(?:days?|tage?)$/.test(unit)
        ? DAY
        : undefined;
  const minutes = factor === undefined ? undefined : Number(amount) * factor;
  return minutes !== undefined && minutes <= 7 * DAY ? found(3, minutes) : undefined;
}

function entryWords(line: string): Word[] {
  return [...line.matchAll(/\S+/gu)].map(({ 0: text, index }) => ({
    text,
    key: text.normalize("NFC").toLowerCase(),
    from: index,
    to: index + text.length,
  }));
}

/** A bare weekday includes today and doubles as a text search. */
export function weekdayDateQuery(line: string, today: string): string | null {
  const name = line.trim().toLowerCase().replace(/\.$/, "");
  const day = name.length < 3 ? -1 : WEEKDAYS.findIndex((names) => names.includes(name));
  return day < 0 ? null : addDays(today, (day - weekdayOfDay(today) + 7) % 7);
}

/** A complete date query, using this calendar year's dates when no year is typed. */
export function readDateQuery(line: string, today: string): string | null {
  // entryWords keeps the case, which is what tells "Mo." from "mo."; only the word "now" folds.
  const text = line.trim();
  if (text.toLowerCase() === "now") return today;
  const weekday = weekdayDateQuery(text, today);
  if (weekday) return weekday;
  const startOfYear = today.slice(0, 4) + "-01-01";
  const ordinal = stripOrdinals(completeDotted(text));
  const words = entryWords(ordinal);
  const reading = dateAt(words, 0, today, startOfYear);
  return reading && reading.size === words.length && !reading.keep && !reading.value.endDay
    ? reading.value.day
    : null;
}

/** Reads dates, times and a few explicit fields. A proposed guest is a word until the form accepts it. */
export function readQuickEntry(
  line: string,
  { today, zoneOf }: { today: string; zoneOf?: (city: string) => string | undefined },
): Reading | null {
  const words = entryWords(line);
  const used = new Set<number>();
  const marks: [number, number][] = [];
  const claim = (at: number, size: number) => {
    marks.push([words[at]!.from, words[at + size - 1]!.to]);
    for (let i = at; i < at + size; i++) used.add(i);
  };
  let date: DatePart | undefined;
  let time: ClockPart | undefined;
  let zone: string | undefined;
  let duration: Part<number> | undefined;
  let durationAt = 0;
  let alert: number | undefined;
  let guest: string | undefined;
  for (let i = 0; i < words.length; i++) {
    if (used.has(i)) continue;
    const day = date === undefined ? dateAt(words, i, today) : undefined;
    if (day) {
      date = day.value;
      if (!day.keep) claim(i, day.size);
      i += day.size - 1;
      continue;
    }
    const when = time === undefined ? clockAt(words, i, today) : undefined;
    if (when) {
      time = when.value;
      claim(i, when.size);
      i += when.size - 1;
      for (const size of [2, 1]) {
        const city = words.slice(i + 1, i + 1 + size);
        zone = city.length === size ? zoneOf?.(city.map(({ text }) => text).join(" ")) : undefined;
        if (zone) {
          claim(i + 1, size);
          i += size;
          break;
        }
      }
      continue;
    }
    const word = keyAt(words, i);
    if (alert === undefined && ["alert", "erinnerung"].includes(word)) {
      const read = minutesAt(words, i);
      if (read) {
        alert = read.value;
        claim(i, read.size);
        i += read.size - 1;
      }
    } else if (duration === undefined && ["for", "für", "fuer"].includes(word)) {
      const read = minutesAt(words, i);
      if (read && read.value > 0) {
        duration = read;
        durationAt = i;
        i += read.size - 1;
      }
    } else if (guest === undefined && ["with", "mit"].includes(word)) {
      const next = words[i + 1]?.text;
      if (next && /^\p{L}[\p{L}\p{M}'’-]*$/u.test(next)) guest = next;
    }
  }
  if (time && time.to === undefined && duration) claim(durationAt, duration.size);
  const place = placeAt(words, used);
  if (place) claim(place.at, place.size);
  const title = words
    .filter((_, i) => !used.has(i))
    .map(({ text }) => text)
    .join(" ");
  if (!title || (!date && !time && !place && alert === undefined && !guest)) return null;
  return {
    title: title[0]!.toUpperCase() + title.slice(1),
    marks: marks.sort(([a], [b]) => a - b),
    ...date,
    ...(time
      ? { from: time.from, to: time.to ?? time.from + (duration?.value ?? 60), allDay: false }
      : date
        ? { allDay: true }
        : {}),
    ...(zone ? { zone } : {}),
    ...(place ? { place: place.value } : {}),
    ...(guest ? { guest } : {}),
    ...(alert !== undefined ? { alert } : {}),
  };
}

function placeAt(words: Word[], used: ReadonlySet<number>) {
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    const attached = word.key.startsWith("@") && word.key.length > 1;
    if (used.has(at) || (!attached && !PLACE.has(word.key))) continue;
    const from = at + Number(!attached);
    const first = keyAt(words, from);
    if (
      !first ||
      used.has(from) ||
      /^\d/u.test(first) ||
      ["the", "der", "morning", "evening"].includes(first)
    )
      continue;
    let end = from;
    while (
      end < words.length &&
      !used.has(end) &&
      !["with", "mit", "after", "nach", "halb"].includes(keyAt(words, end))
    )
      end++;
    const value = words
      .slice(from, end)
      .map(({ text }) => text)
      .join(" ")
      .replace(/^@/, "");
    if (value) return { at, size: end - at, value };
  }
  return undefined;
}
