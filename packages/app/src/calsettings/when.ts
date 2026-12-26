/**
 * WHEN SOMETHING LAST HAPPENED, as a settings line says it: the clock today, the day before that, on the reader's own
 * clock and through the calendar's one way of writing days and times.
 */
import { clockTime, dayShort, isoOfDay, nowIn, readerZones } from "@ohmail/app-logic/calendar";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";
import { useLocale, useTimeZone } from "../text/index.js";

export function useWhen(): (iso: string | null) => string | null {
  const locale = useLocale();
  const zone = useTimeZone();
  useDayClock(null, zone); // a wake only: the day-turn re-renders, the formatter below stays fresh
  return (iso) => {
    if (iso === null) return null;
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return null;
    const zones = readerZones();
    const at = nowIn(ms, zone, zones);
    const today = nowIn(Date.now(), zone, zones);
    if (at === null || today === null) return null;
    const day = isoOfDay(at.day);
    const todayDay = isoOfDay(today.day);
    return day === todayDay ? clockTime(at.minutes, locale) : dayShort(day, locale, todayDay.slice(0, 4));
  };
}
