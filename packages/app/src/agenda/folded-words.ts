/**
 * THE TRUE LENGTH OF A MEETING THAT A CLOCK CHANGE MAKES AMBIGUOUS: the wall readings alone can show the
 * end at or before the start, or shift across the change; the length says which. It goes in parentheses
 * after the drawn time.
 */
import type { AgendaRowData, RangeInput, ViewEvent } from "@ohmail/app-logic/calendar";
import { offsetDuration } from "../calendar/event-words.js";

/** The row's time words with the meeting's length in parentheses, and whether a length was added. */
export function foldedWords(
  words: string,
  row: AgendaRowData<ViewEvent>,
  day: string,
  input: RangeInput,
  locale: string,
): readonly [string, boolean] {
  const { startMinute, endMinute } = row;
  const suffix =
    row.first && day === row.lastDay && startMinute !== null && endMinute !== null
      ? offsetDuration(row.item, input.zone, input.zones, locale)
      : "";
  return [`${words}${suffix}`, suffix !== ""];
}
