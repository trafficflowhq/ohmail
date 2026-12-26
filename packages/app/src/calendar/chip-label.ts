import { clockOf, type Segment } from "@ohmail/app-logic/calendar";
import type { Text } from "../text/index.js";
import { elapsedWords } from "./event-words.js";
import type { CalendarEventView } from "./view.js";

/** A cancelled event is struck for the eye; its button's name says it for the ear. */
const withState = (words: string, { state, letter }: CalendarEventView, calendar: Text): string =>
  state === "off" ? `${words}, ${calendar("edit.cancelled")}` : letter ? `${words}, ${letter.text}` : words;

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
