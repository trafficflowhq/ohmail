import {
  readDateQuery,
  searchEvents,
  weekdayDateQuery,
  type DayId,
  type ViewEvent,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";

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
    textOf: (event) => [
      event.title,
      event.second,
      event.searchPlace,
      ...event.people,
      event.notes,
      ...(event.searchAddresses ?? []),
    ],
    today,
    zone,
    zones,
  });
}
