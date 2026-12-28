import { readerZones, reminderOccurrence, startMsOf } from "@ohmail/app-logic/calendar/alerts";
import { asWritten, daySpanOf, eventTimeOf, type CalendarPort } from "@ohmail/app-logic/calendar";
import type { calendarPortOf } from "@ohmail/app-logic/calendar";
import { fragmentOf } from "./route.js";

/** A notification can only open an event still held by the calendar serving this frame. */
export function calendarNoticeFragment(
  port: CalendarPort & Partial<Pick<ReturnType<typeof calendarPortOf>, "zonesRead">>,
  id: string,
  zone: string,
  startMs?: number,
): string | null {
  // One snapshot per call: the reminder must resolve against the same events the find saw.
  const events = port.events();
  const event = events.find(({ record }) => record.id === id)?.record;
  if (!event) return null;
  const zones = readerZones();
  const zonesRead = port.zonesRead?.(event.calendarId) === true;
  // Once the zones were read, a start in a zone nobody knows stands by its written wall time, as the views show it.
  const parsed = eventTimeOf(event.start);
  const start = parsed === null ? null : asWritten(parsed, zonesRead ? { zonesRead: true } : {}, zones);
  let at: number | null | undefined = startMs;
  // A repeating record or exception starts a week ahead, so its notice needs the occurrence's own moment.
  if (at === undefined && (event.repeat !== null || event.recurrenceId !== "")) {
    at = start === null ? null : startMsOf(start, zone, zones);
  }
  if (at !== undefined && at !== null) {
    const occurrence = reminderOccurrence(events, id, at, zone, zones, zonesRead);
    if (occurrence)
      return fragmentOf({
        place: "week",
        sub: occurrence.day,
        open: occurrence.open,
        words: {},
        stage: null,
      });
    if (startMs !== undefined) return null;
  }
  const day = start && daySpanOf({ start, end: start }, zone)?.first;
  return fragmentOf({ place: "week", sub: day || null, open: event.id, words: {}, stage: null });
}
