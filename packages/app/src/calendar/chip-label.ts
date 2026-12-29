import { clockOf, type Segment } from "@ohmail/app-logic/calendar";
import type { Text } from "../text/index.js";
import { elapsedWords } from "./event-words.js";
import type { CalendarEventView } from "./view.js";

/** The word a state asks to have said after the name: struck, or a question no letter already speaks. */
export const spokenState = (
  state: CalendarEventView["state"],
  hasLetter: boolean,
  t: Text,
): string | null => {
  if (state === "off") return t("edit.cancelled");
  if (state === "to-answer" && !hasLetter) return t("toAnswer");
  return null;
};

/** The tail a chip's name carries: the state's or letter's words, a tentative meeting's word, and the read-only word when the item is locked. */
export const spokenTail = (
  stateOrLetter: string | null | undefined,
  state: CalendarEventView["state"],
  viewOnly: boolean,
  t: Text,
): string | null => {
  const parts = [
    stateOrLetter,
    state === "maybe" ? t("edit.maybe") : null,
    viewOnly ? t("edit.readOnlyCalendar") : null,
  ].filter(Boolean);
  return parts.length === 0 ? null : parts.join(", ");
};

/** A cancelled event is struck for the eye; its button's name says it for the ear. */
export const withState = (words: string, item: CalendarEventView, calendar: Text): string => {
  const { state, letter } = item;
  const stateOrLetter = spokenState(state, Boolean(letter), calendar) ?? letter?.text;
  const tail = spokenTail(stateOrLetter, state, item.viewOnly, calendar);
  return withSaveFailure(tail ? `${words}, ${tail}` : words, item);
};

/** A failed or marked save shows only an icon, which says nothing; its words join the name so the ear hears it. */
export const withSaveFailure = <T extends string | undefined>(
  label: T,
  item: Pick<CalendarEventView, "title" | "status">,
): T | string => {
  const detail = item.status?.failed || item.status?.mark ? item.status.text : "";
  if (!detail) return label;
  const said = label ?? item.title;
  return said.endsWith(detail) ? said : `${said}, ${detail}`;
};

export const allDayLabel = (item: CalendarEventView, view: Text, calendar: Text): string =>
  withState(view("chipAllDay", { title: item.title }), item, calendar);

/** The spoken minute is the one on the clock: 11:59:45 is said 11:59, never rounded up to 12:00. */
export const segmentClock = (minute: number): string => clockOf(Math.floor(minute));

/** An event among the hours, by its name and the hours the clock shows. */
export function timedLabel(
  { item, from, to, fold }: Segment<CalendarEventView>,
  view: Text,
  calendar: Text,
  locale: string,
): string {
  const words = view("chip", {
    title: item.title,
    from: segmentClock(from),
    to: segmentClock(fold?.to ?? to),
  });
  // The clocks went back inside it: both readings can be the same, and only its length tells them apart.
  return withState(fold ? `${words}, ${elapsedWords(fold.minutes, locale)}` : words, item, calendar);
}
