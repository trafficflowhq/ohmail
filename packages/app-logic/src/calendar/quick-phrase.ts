import { DAY, found, type Part } from "./quick-clock.js";
import { weekdayOfDay } from "./spans/days.js";
import { EVERY, NEXT, PLACE, RANGE, WEEKDAYS } from "./quick-tokens.js";

export type Word = { text: string; key: string; from: number; to: number };
export type DatePart = { day: string; endDay?: string };

/** One trailing comma off a word, so "Friday," reads like "Friday". */
function stripComma(word: Word): Word {
  return { ...word, text: word.text.replace(/,$/, ""), key: word.key.replace(/,$/, "") };
}

/** Try each trailing comma without losing the words that qualify a weekday. */
export function commaViews(words: Word[], start: number): Word[][] {
  const views = [words];
  for (let j = start; j <= Math.min(start + 6, words.length - 1); j++) {
    const word = words[j]!;
    if (!word.text.endsWith(",")) continue;
    const view = weekdayIndexOf(word.text) < 0 ? words.slice(0, j + 1) : words.slice();
    view[j] = stripComma(word);
    views.push(view);
  }
  return views;
}

/** The reading over the views that covers the most words; a tie keeps the whole line. */
export function bestView<T>(
  views: Word[][],
  read: (view: Word[]) => Part<T> | undefined,
): Part<T> | undefined {
  let best: Part<T> | undefined;
  for (const view of views) {
    const part = read(view);
    if (part && (!best || part.size > best.size)) best = part;
  }
  return best;
}

/** A weekday behind every, next or this belongs to the older reading, not to this rule. */
const RECURRING = new Set([...NEXT, ...EVERY, "this", "diesen"]);

/**
 * "on|am <weekday>, <written date>" is one date when the written day falls on that weekday.
 * A conflicting weekday stays in the title before a comma or a month-first date.
 */
export function weekdayPhrase(
  words: Word[],
  start: number,
  written: (view: Word[], at: number) => Part<DatePart> | undefined,
): Part<DatePart> | "skip" | undefined {
  const head = words[start]?.key === "on" || words[start]?.key === "am" ? 1 : 0;
  const weekday = weekdayIndexOf(words[start + head]?.text ?? "");
  if (weekday < 0) return undefined;
  if (RECURRING.has(words[start + head - 1]?.key ?? "")) return undefined;
  const between = words[start + head + 1]?.key;
  const day = start + head + 1 + Number(between === "den" || between === "the" || between === "on");
  const part = bestView(commaViews(words, day), (view) => written(view, day));
  if (!part) return undefined;
  if (weekdayOfDay(part.value.day) === weekday) return found(day + part.size - start, part.value);
  if (words[start + head]?.text.endsWith(",") || /^\p{L}/u.test(words[day]?.key ?? "")) return "skip";
  return undefined;
}

/** A weekday name with a dot and a comma behind it folded away; a two-letter name only with a capital. */
function weekdayIndexOf(text: string): number {
  const bare = text.replace(/\.?,?$/, "");
  const index = WEEKDAYS.findIndex((names) => names.includes(bare.toLowerCase()));
  return index < 0 || (bare.length === 2 && !/^[A-Z]/.test(text)) ? -1 : index;
}

export function uncuedWeekday(words: Word[], at: number, hasCue: (view: Word[], at: number) => boolean) {
  const text = words[at]!.text;
  const next = words[at + 1]?.key ?? "";
  const cue = at + 1 + Number(RANGE.has(next));
  return (
    /^\p{L}{2}\.?,$/u.test(text) &&
    weekdayIndexOf(text) >= 0 &&
    /^\p{L}/u.test(next) &&
    !["am", "on"].includes(words[at - 1]?.key ?? "") &&
    !commaViews(words, cue).some((view) => hasCue(view, cue))
  );
}

/**
 * A day word that is not a written date itself lets a written date beside it win. Same day joins
 * into one date; another day with a comma behind the day word lets the written date through ("skip").
 */
export function besideWritten(
  words: Word[],
  start: number,
  day: Part<DatePart>,
  written: (view: Word[], at: number) => Part<DatePart> | undefined,
): Part<DatePart> | "skip" | undefined {
  const at = start + day.size;
  const part = bestView(commaViews(words, at), (view) => written(view, at));
  if (!part) return undefined;
  const comma = words[start + day.size - 1]?.text.endsWith(",") ?? false;
  if (day.keep) return comma ? "skip" : undefined;
  if (part.value.day === day.value.day) return found(day.size + part.size, part.value);
  return comma ? "skip" : undefined;
}

/** "15 Uhr 30" becomes one time when what stands behind it lets it be minutes and not a count or a date. */
export function mergeUhrMinutes(
  words: Word[],
  mayFollow: (key: string) => boolean,
  readsDate: (words: Word[], at: number) => boolean,
): Word[] {
  const out: Word[] = [];
  let i = 0;
  while (i < words.length) {
    const hour = words[i]!;
    const uhr = words[i + 1];
    const minute = words[i + 2];
    const after = words[i + 3];
    const hourKey = hour.key;
    const minuteKey = (minute?.key ?? "").replace(/,$/, "");
    const isTime =
      uhr?.key === "uhr" &&
      /^\d{1,2}$/.test(hourKey) &&
      Number(hourKey) <= 23 &&
      !!minute &&
      /^\d{2}$/.test(minuteKey) &&
      Number(minuteKey) <= 59;
    const keeps =
      isTime &&
      (after === undefined ||
        (minute!.text.endsWith(",") && !/^\p{Ll}/u.test(after.text)) ||
        readsDate(words, i + 3) ||
        (after !== undefined && mayFollow(after.key)));
    if (keeps) {
      out.push({
        text: [hour.text, uhr!.text, minute!.text].join(" "),
        key: `${hourKey}:${minuteKey}${minute!.text.endsWith(",") ? "," : ""}`,
        from: hour.from,
        to: minute!.to,
      });
      i += 3;
    } else {
      out.push(hour);
      i += 1;
    }
  }
  return out;
}

export function minutesAt(words: Word[], at: number): Part<number> | undefined {
  const amount = words[at + 1]?.key ?? "";
  const unit = words[at + 2]?.key.replace(/,$/, "") ?? "";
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

export function placeAt(words: Word[], used: ReadonlySet<number>) {
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    const attached = word.key.startsWith("@") && word.key.length > 1;
    if (used.has(at) || (!attached && !PLACE.has(word.key))) continue;
    const from = at + Number(!attached);
    const first = words[from]?.key;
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
      !["with", "mit", "after", "nach", "halb"].includes(words[end]!.key)
    )
      end++;
    const value = words
      .slice(from, end)
      .map(({ text }) => text)
      .join(" ")
      .replace(/^@/, "")
      .replace(/,$/, "");
    if (value) return { at, size: end - at, value };
  }
  return undefined;
}
