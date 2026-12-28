import type { MonthWeek } from "@ohmail/app-logic/calendar";
import type { Text } from "../text/index.js";

/** What a day of a month holds for the small months: its pieces, whether it is busy, and its spoken count. */
export function miniDayActivity<T>(week: MonthWeek<T>, index: number, more: number, st: Text) {
  const pieces = week.pieces.filter((piece) => piece.from <= index && index <= piece.to);
  const count = pieces.length + more;
  return {
    pieces,
    busy: count > 0,
    description: count > 0 && st.has("count") ? st("count", { count }) : undefined,
  };
}
