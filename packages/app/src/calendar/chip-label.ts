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

/** A cancelled event is struck for the eye; its button's name says it for the ear. */
const withState = (words: string, { state, letter }: CalendarEventView, calendar: Text): string => {
  const tail = spokenState(state, Boolean(letter), calendar) ?? letter?.text;
  return tail ? `${words}, ${tail}` : words;
};

/** A failed save shows only an icon, which says nothing; its words join the name so the ear hears it. */
export const withSaveFailure = <T extends string | undefined>(
  label: T,
  item: Pick<CalendarEventView, "title" | "status">,
): T | string => {
  const failure = item.status?.failed ? item.status.text : "";
  if (!failure) return label;
  const said = label ?? item.title;
  return said.endsWith(failure) ? said : `${said}, ${failure}`;
};

export const allDayLabel = (item: CalendarEventView, view: Text, calendar: Text): string =>
  withSaveFailure(withState(view("chipAllDay", { title: item.title }), item, calendar), item);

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
