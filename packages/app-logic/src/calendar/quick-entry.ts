import { dayOfIso } from "./grid/days.js";
import { addDays, weekStartOf } from "./spans/days.js";
import { clock, clockMinute, type ClockPart, DAY, found, type Part, rangePart } from "./quick-clock.js";
import {
  besideWritten,
  bestView,
  commaViews,
  type DatePart,
  mergeUhrMinutes,
  minutesAt,
  placeAt,
  uncuedWeekday,
  weekdayPhrase,
  type Word,
} from "./quick-phrase.js";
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
  WEEKDAYS,
} from "./quick-tokens.js";

type DateEnd = { day: string; month: number; year?: number };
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

const RELATIVE = new Map([
  ["today", 0],
  ["heute", 0],
  ["tomorrow", 1],
  ["morgen", 1],
  ["übermorgen", 2],
  ["uebermorgen", 2],
]);
/** What may stand behind the bare end of a range: a number before any other word counts things. */
const AFTER_END = new Set([
  ...PLACE,
  ...EVERY,
  ..."am with mit for für fuer and und about alert erinnerung".split(" "),
]);
const keyAt = (words: Word[], index: number): string => words[index]?.key ?? "";
const afterUhr = (key: string) =>
  RANGE.has(key) || key === "till" || key === "until" || AFTER_END.has(key) || key.startsWith("@");
const DATE_PREFIXES = new Set(["on", "am", "den", "vom", "von", "from"]);

function writtenDate(
  words: Word[],
  at: number,
  today: string,
  absoluteBase = today,
  complete = false,
): Part<DatePart> | undefined {
  const range = namedRange(words, at, today) ?? bareRange(words, at, today);
  if (range) return range;
  const named = namedDate(words, at, absoluteBase);
  if (named) return found(named.size, { day: named.value.day });
  const token = keyAt(words, at);
  const year = keyAt(words, at + 1);
  const spacedYear = /^\d{1,2}\.\d{1,2}\.$/.test(token) && /^\d{4}$/.test(year);
  const numeric = spacedYear ? token + year : complete ? completeDotted(token) : token;
  const exact = numericDate(numeric, absoluteBase);
  return exact ? found(spacedYear ? 2 : 1, { day: exact }) : undefined;
}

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

export function dateAt(
  words: Word[],
  at: number,
  today: string,
  absoluteBase = today,
): Part<DatePart> | undefined {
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
  const prefixed = DATE_PREFIXES.has(word);
  const i = at + Number(prefixed);
  const written = writtenDate(words, i, today, absoluteBase, word === "am");
  if (written) return found(written.size + Number(prefixed), written.value);
  const weekday = weekdayPart(words, i, today);
  return weekday ? found(weekday.size + Number(prefixed), weekday.value, weekday.keep) : undefined;
}

function wordRange(words: Word[], at: number, headed: boolean, today: string): Part<ClockPart> | undefined {
  const sign = keyAt(words, at + 1).replace(/,$/, "");
  const start = clock(keyAt(words, at).replace(/,$/, ""), clockWord(sign) ? sign : "");
  if (!start) return undefined;
  const mark = at + 1 + Number(clockWord(sign));
  const between = keyAt(words, mark);
  if (!RANGE.has(between) && !["till", "until"].includes(between)) return undefined;
  // "20 to 22 nov" is a pair of days, not of hours.
  if (namedDate(words, mark + 1, today)) return undefined;
  const after = keyAt(words, mark + 2);
  const dated = !!dateAt(words, mark + 2, today);
  // Behind "bis" the word "am" belongs to the day or the place: "9 bis 12 am Montag".
  const dash = !/^\p{L}/u.test(between);
  const german = between === "bis" || (dated && dash);
  const signed = clockWord(after) && !(after === "am" && german);
  const end = clock(keyAt(words, mark + 1), signed ? after : "");
  // "10am to 4 investors", "14 Uhr bis 20 Personen"
  const counts =
    (at > 0 || dash) &&
    !["from", "von"].includes(keyAt(words, at - 1)) &&
    /^[\p{L}\p{N}]/u.test(after) &&
    !AFTER_END.has(after) &&
    !dated;
  if (end && !end.explicit && counts) return undefined;
  const daily = after === "am" && german && dated && !!clock(keyAt(words, mark + 1), "am");
  const range = rangePart(headed || daily, mark + 2 + Number(signed) - at, start, end);
  if (at === 0 || headed || daily || start.explicit || start.hour === 0 || !range) return range;
  // A bare number may end the title instead: "Room 12 - 14:00", "Exercise 3 until 12 pm", "Room 14 - 9 am".
  const { from, to = from } = range.value;
  const title = (dash && !end?.suffix) || from < 360 || to > Math.max(DAY, from + 720);
  return title ? undefined : range;
}

function germanDateAfterAm(words: Word[], at: number, today: string): boolean {
  const day = at + 1 + Number(NEXT.has(keyAt(words, at + 1)));
  const next = keyAt(words, day).replace(/\.?,?$/, "");
  // The last two spellings of each weekday are German.
  const german =
    (/^\d/.test(next) && !dayOfIso(next)) || WEEKDAYS.some((names) => names.slice(-2).includes(next));
  return german && !!bestView(commaViews(words, at), (view) => dateAt(view, at, today));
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
  const dated = standalone === "am" && !!dateAt(words, i + 1, today);
  const germanDate = standalone === "am" && prefix !== "at" && germanDateAfterAm(words, i + 1, today);
  if (germanDate || (dated && (compact.length === 2 || (clock(last)?.explicit && !clock(last, "am")))))
    standalone = "";
  if (compact.length === 2) {
    const size = 1 + Number(headed) + Number(!!standalone);
    return rangePart(headed || dated, size, clock(compact[0]!), clock(compact[1]!, standalone));
  }
  const worded = wordRange(words, i, headed, today);
  if (worded) return found(worded.size + Number(headed), worded.value);
  const one = clock(word, germanDate && clock(word, "am") ? "uhr" : standalone);
  if (!one || (!headed && !one.explicit)) return undefined;
  return found(1 + Number(headed) + Number(!!standalone), { from: clockMinute(one) });
}

export function entryWords(line: string): Word[] {
  return [...line.matchAll(/\S+/gu)].map(({ 0: text, index }) => ({
    text,
    key: text.normalize("NFC").toLowerCase(),
    from: index,
    to: index + text.length,
  }));
}

/** Reads dates, times and a few explicit fields. A proposed guest is a word until the form accepts it. */
export function readQuickEntry(
  line: string,
  { today, zoneOf }: { today: string; zoneOf?: (city: string) => string | undefined },
): Reading | null {
  const words = mergeUhrMinutes(entryWords(line), afterUhr, (ws, at) =>
    Boolean(bestView(commaViews(ws, at), (view) => dateAt(view, at, today))),
  );
  const written = (view: Word[], at: number) => {
    const word = keyAt(view, at);
    const prefix = Number(DATE_PREFIXES.has(word));
    const part = writtenDate(view, at + prefix, today, today, word === "am");
    return part && found(part.size + prefix, part.value);
  };
  const hasCue = (view: Word[], at: number) => Boolean(dateAt(view, at, today) ?? clockAt(view, at, today));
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
    const views = commaViews(words, i);
    const phrase = date === undefined ? weekdayPhrase(words, i, written) : undefined;
    if (phrase === "skip") continue;
    let day =
      date === undefined && !uncuedWeekday(words, i, hasCue)
        ? (phrase ?? bestView(views, (v) => dateAt(v, i, today)))
        : undefined;
    if (day && !phrase && !bestView(views, (view) => written(view, i))) {
      const combined = besideWritten(words, i, day, written);
      if (combined === "skip") {
        i += day.size - 1;
        continue;
      }
      day = combined ?? day;
    }
    if (day) {
      date = day.value;
      if (!day.keep) claim(i, day.size);
      i += day.size - 1;
      continue;
    }
    const when =
      time === undefined
        ? bestView(views, (v) => clockAt(v.concat(words.slice(v.length)), i, today))
        : undefined;
    if (when) {
      time = when.value;
      claim(i, when.size);
      i += when.size - 1;
      for (const size of [2, 1]) {
        const city = words.slice(i + 1, i + 1 + size).map(({ text }) => text.replace(/,$/, ""));
        zone = city.length === size ? zoneOf?.(city.join(" ")) : undefined;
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
      const next = words[i + 1]?.text.replace(/,$/, "");
      if (next && /^\p{L}[\p{L}\p{M}'’-]*$/u.test(next)) guest = next;
    }
  }
  if (time && time.to === undefined && duration) claim(durationAt, duration.size);
  const place = placeAt(words, used);
  if (place) claim(place.at, place.size);
  const rest = words
    .filter((_, i) => !used.has(i))
    .map(({ text }) => text)
    .join(" ");
  // A claim beside the title takes the comma at its end along.
  const title = marks.length && rest.endsWith(",") ? rest.slice(0, -1) : rest;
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
