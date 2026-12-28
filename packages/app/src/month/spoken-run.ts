/** What a month chip's name says to the ear: the struck or unanswered word when one is due, and the appointment's days. */
import { clockTime, dayLong, type DaySpan, type ViewEvent } from "@ohmail/app-logic/calendar";
import { spokenState } from "../calendar/chip-label.js";
import type { CalendarEventView } from "../calendar/view.js";
import type { Text } from "../text/index.js";

type Piece = { readonly item: ViewEvent; readonly startMinute: number | null };

/** The word a state asks to have said after the name; when none, the change a drawn letter writes on the second line. */
const tailOf = (piece: Piece, t: Text): string | null => {
  const item: ViewEvent & { readonly letter?: CalendarEventView["letter"] } = piece.item;
  const stateOrLetter =
    spokenState(item.state, Boolean(item.letter), t) ??
    (item.letter && item.second === item.letter.text ? item.second : null);
  const parts = [
    stateOrLetter,
    item.state === "maybe" ? t("edit.maybe") : null,
    item.viewOnly ? t("edit.readOnlyCalendar") : null,
  ].filter(Boolean);
  return parts.length === 0 ? null : parts.join(", ");
};

/** One naming for every spoken line: the clock when there is one, the name, its days, then the state's word. */
const spokenOf = (
  piece: Piece,
  minute: number | null,
  dayWords: string | null,
  locale: string,
  t: Text,
): string => {
  const words = [minute === null ? "" : clockTime(minute, locale), piece.item.title]
    .filter(Boolean)
    .join(" ");
  const said = dayWords === null ? words : `${words}, ${dayWords}`;
  const tail = tailOf(piece, t);
  return tail === null ? said : `${said}, ${tail}`;
};

/** A run's own days for the ear: one day, or its first and its last joined as the form joins a span. */
const spokenDays = (span: DaySpan, t: Text, locale: string, thisYear: string): string =>
  span.first === span.last
    ? dayLong(span.first, locale, thisYear)
    : `${dayLong(span.first, locale, thisYear)} ${t("create.toWord")} ${dayLong(span.last, locale, thisYear)}`;

/**
 * A run chip's name: a whole day says its day; a run over days says the appointment's own first and
 * last, whatever week draws it. Without a span, only a state that asks for a word gets a name.
 */
export const spokenRun = (
  piece: Piece,
  span: DaySpan | null,
  t: Text,
  locale: string,
  thisYear: string,
): string | undefined => {
  if (span === null) {
    return tailOf(piece, t) === null ? undefined : spokenOf(piece, piece.startMinute, null, locale, t);
  }
  return spokenOf(piece, span.startMinute, spokenDays(span, t, locale, thisYear), locale, t);
};

/**
 * A day's own timed line, said for the ear: its time and title, then the day it stands on — the cells'
 * numbers are separate buttons, so without the day a line names no date. Without a start, only a state
 * that asks for a word gets a name.
 */
export const spokenLine = (
  piece: Piece,
  day: string,
  t: Text,
  locale: string,
  thisYear: string,
): string | undefined => {
  if (piece.startMinute === null) {
    return tailOf(piece, t) === null ? undefined : spokenOf(piece, null, null, locale, t);
  }
  return spokenOf(piece, piece.startMinute, dayLong(day, locale, thisYear), locale, t);
};
