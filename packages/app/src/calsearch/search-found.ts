import { useMemo } from "react";
import { readDateQuery, weekdayDateQuery, type RangeInput } from "@ohmail/app-logic/calendar";
import { findCalendarEvents } from "./find.js";

/** The words searched for, read as a day when they name one, beside the events they find. */
export function useFound(query: string, { events, today, zone, zones }: RangeInput) {
  return useMemo(() => {
    const weekday = weekdayDateQuery(query, today);
    const date = weekday ?? readDateQuery(query, today);
    return {
      date,
      ...findCalendarEvents(query, events, today, zone, zones, date ?? undefined, weekday !== null),
    };
  }, [query, events, today, zone, zones]);
}
