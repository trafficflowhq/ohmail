import { addDays, weekdayOfDay } from "./spans/days.js";
import { dateAt, entryWords } from "./quick-entry.js";
import { completeDotted, stripOrdinals, WEEKDAYS } from "./quick-tokens.js";

/** A bare weekday includes today and doubles as a text search. */
export function weekdayDateQuery(line: string, today: string): string | null {
  const name = line.trim().toLowerCase().replace(/\.$/, "");
  const day = name.length < 3 ? -1 : WEEKDAYS.findIndex((names) => names.includes(name));
  return day < 0 ? null : addDays(today, (day - weekdayOfDay(today) + 7) % 7);
}

/** A complete date query. A day typed without its year is the nearest one, past or ahead: a search looks both ways. */
export function readDateQuery(line: string, today: string): string | null {
  // entryWords keeps the case, which is what tells "Mo." from "mo."; only the word "now" folds.
  const text = line.trim();
  if (text.toLowerCase() === "now") return today;
  const weekday = weekdayDateQuery(text, today);
  if (weekday) return weekday;
  const ordinal = stripOrdinals(completeDotted(text));
  const words = entryWords(ordinal);
  const away = (day: string) => Math.abs(Date.parse(day) - Date.parse(today));
  let nearest: string | null = null;
  // Four years each way: 29 February has no nearer one in every year.
  for (const years of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
    const reading = dateAt(words, 0, today, `${Number(today.slice(0, 4)) + years}-01-01`);
    if (!reading || reading.size !== words.length || reading.keep || reading.value.endDay) continue;
    if (nearest === null || away(reading.value.day) < away(nearest)) nearest = reading.value.day;
  }
  return nearest;
}
