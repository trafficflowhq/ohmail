import { dayOfIso } from "./grid/days.js";

/** The words of the week and of the year, English and German, Monday and January first. */
export const WEEKDAYS = [
  "monday mon montag mo",
  "tuesday tue tues dienstag di",
  "wednesday wed mittwoch mi",
  "thursday thu thur thurs donnerstag do",
  "friday fri freitag fr",
  "saturday sat samstag sa",
  "sunday sun sonntag so",
].map((day) => day.split(" "));
export const MONTHS = [
  "january january jan januar",
  "february feb februar",
  "march mar märz maerz mär mrz",
  "april apr",
  "may mai",
  "june jun juni",
  "july jul juli",
  "august aug",
  "september sep sept",
  "october oct oktober okt",
  "november nov",
  "december dec dezember dez",
].map((month) => month.split(" "));

/** The small words between them, and the ones that mark an hour. */
export const RANGE = new Set(["-", "–", "—", "to", "bis"]);
export const PLACE = new Set(["in", "at", "@", "im", "bei"]);
export const NEXT = new Set(["next", "nächsten", "naechsten", "kommenden"]);
export const EVERY = new Set(["every", "jeden", "jede", "jedes"]);
export const clockWord = (word = ""): boolean => ["am", "pm", "uhr"].includes(word);

/** The digits of a typed day, with the ordinal endings folded away. */
export const stripOrdinals = (word: string) => word.replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/gi, "$1");
// a lone day.month only counts as a date when the final dot marks it as one
export const completeDotted = (token: string) => (/^\d{1,2}\.\d{1,2}$/.test(token) ? token + "." : token);
export const dayNumber = (word = "") => {
  const plain = stripOrdinals(word);
  return Number(/^\d{1,2}\.?$/.test(plain) ? plain.replace(".", "") : NaN);
};

/** A typed day, with the year it names or the next one the day still lies in. */
export function civil(day: number, month: number, today: string, year?: number): string | undefined {
  const at = (y: number) =>
    [String(y).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
  const base = Number(today.slice(0, 4));
  const current = at(year ?? base);
  const first = year === undefined && current < today ? at(base + 1) : current;
  return dayOfIso(first) ? first : undefined;
}

export function numericDate(word: string, today: string): string | undefined {
  if (dayOfIso(word)) return word;
  const date = /^(\d{1,2})[/\.](\d{1,2})(?:(?:[/\.])(\d{2}|\d{4})|\.)?$/.exec(word);
  if (!date || (!word.includes("/") && !word.endsWith(".") && !date[3])) return undefined;
  const [, d, m, y] = date;
  return civil(Number(d), Number(m), today, y ? Number(y.length === 2 ? "20" + y : y) : undefined);
}
