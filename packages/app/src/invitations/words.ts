/** WHEN A LISTED EVENT IS, in words: its day, and its hours or "all day"; a day across many days names its last. */
import { addDays, clockTime, dayLong, dayShort, yearOf } from "@ohmail/app-logic/calendar";
import type { InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import { elapsedWords } from "../calendar/event-words.js";
import type { Text } from "../text/index.js";

/** `t` reads the list's own namespace, which holds `allDay` and `span` ("{from}–{to}"). */
export function whenOf(
  span: InvitationRow["when"],
  day: string,
  today: string,
  locale: string,
  t: Text,
  long = false,
): string {
  const name = (id: string) => (long ? dayLong : dayShort)(id, locale, yearOf(today));
  if (span === null) return name(day);
  if (span.allDay)
    return span.last === span.first
      ? `${name(span.first)}, ${t("allDay")}`
      : t("span", { from: name(span.first), to: name(span.last) });
  const from = clockTime(span.startMinute ?? 0, locale);
  const to = span.endMinute === null ? null : clockTime(span.endMinute, locale);
  const endDate = span.endDay ?? (span.endMinute === 1440 ? addDays(span.last, 1) : span.last);
  if (endDate !== span.first && to !== null)
    return t("span", { from: `${name(span.first)}, ${from}`, to: `${name(endDate)}, ${to}` });
  // The clocks ran back inside the meeting: both clocks stand, even equal, and the length says how long it lasts.
  if (span.foldMinutes !== undefined && to !== null)
    return `${name(span.first)}, ${t("span", { from, to })} (${elapsedWords(span.foldMinutes, locale)})`;
  const hours = to === null || to === from ? from : t("span", { from, to });
  return `${name(span.first)}, ${hours}`;
}
