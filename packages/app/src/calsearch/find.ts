import {
  readDateQuery,
  searchEvents,
  weekdayDateQuery,
  type DayId,
  type ViewEvent,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";
import { displayAddress } from "@ohmail/app-logic/text/idn";

export function findCalendarEvents(
  query: string,
  items: readonly ViewEvent[],
  today: DayId,
  zone: string,
  zones: ZoneSource,
  date?: DayId,
  includeText?: boolean,
) {
  // Without a stated span, the words themselves name the day, as Calendar Search reads them.
  let day = date;
  let text = includeText;
  if (day === undefined && text === undefined) {
    const weekday = weekdayDateQuery(query, today);
    day = weekday ?? readDateQuery(query, today) ?? undefined;
    text = weekday !== null;
  }
  return searchEvents({
    query,
    ...(day ? { date: day, includeText: text ?? false } : {}),
    items,
    keyOf: (event) => event.id,
    textOf: (event) => {
      // The reader sees guest domains decoded; keep the stored spelling and add the readable one.
      const words = (text: string) => {
        const shown = displayAddress(text);
        return shown === text ? [text] : [text, shown];
      };
      return [
        event.title,
        event.second,
        event.searchPlace,
        ...event.people.flatMap(words),
        event.notes,
        ...(event.searchAddresses ?? []).flatMap(words),
      ];
    },
    today,
    zone,
    zones,
  });
}
