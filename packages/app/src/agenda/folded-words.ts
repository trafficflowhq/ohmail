/**
 * THE LENGTH A MEETING LASTS WHEN THE CLOCKS GO BACK INSIDE IT: on that night the wall clock shows the end
 * at or before the start, so subtracting the readings would lie. The grid's wallSpanOf knows the true
 * length (its fold); this hands it back as words for the row's label, in parentheses after the drawn time.
 */
import { wallSpanOf, type AgendaRowData, type RangeInput, type ViewEvent } from "@ohmail/app-logic/calendar";
import { elapsedWords } from "../calendar/event-words.js";

/** The row's time words with the meeting's length in parentheses, and whether the clock folded inside it. */
export function foldedWords(
  words: string,
  row: AgendaRowData<ViewEvent>,
  day: string,
  input: RangeInput,
  locale: string,
): readonly [string, boolean] {
  const { startMinute, endMinute } = row;
  const crossed =
    row.first &&
    day === row.lastDay &&
    startMinute !== null &&
    endMinute !== null &&
    endMinute <= startMinute;
  const fold = crossed ? wallSpanOf(row.item, input.zone, input.zones, "second")?.fold : undefined;
  return fold ? [`${words} (${elapsedWords(fold.minutes, locale)})`, true] : [words, false];
}
