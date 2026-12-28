import { addDays, type IcsEventPreview, type IcsPerson, type IcsTime } from "@ohmail/app-logic/calendar";
import type { CalendarDraftSeed } from "./commands.js";

function dayOfIcs(time: IcsTime): string {
  return `${String(time.wall.year).padStart(4, "0")}-${String(time.wall.month).padStart(2, "0")}-${String(time.wall.day).padStart(2, "0")}`;
}

function clockOfIcs(time: IcsTime): string {
  return `${String(time.wall.hour).padStart(2, "0")}:${String(time.wall.minute).padStart(2, "0")}`;
}

export function calendarFileDay(time: IcsTime): string {
  return dayOfIcs(time);
}

/** The last day an event covers: a timed end is its date, an all-day end counts back one day but a floating timed end with a clock keeps its date; never before the start. Null without an end. */
export function calendarFileEndDay(event: IcsEventPreview): string | null {
  if (!event.end) return null;
  const start = dayOfIcs(event.start);
  if (!event.start.allDay) return dayOfIcs(event.end);
  const end = event.end;
  const floating = !end.allDay && !end.utc && end.tzid === null;
  const keepsDate = floating && (end.wall.hour !== 0 || end.wall.minute !== 0);
  const back = addDays(dayOfIcs(end), keepsDate ? 0 : -1);
  return back > start ? back : start;
}

export function calendarFileSeed(event: IcsEventPreview): CalendarDraftSeed {
  const guests = [event.organizer, ...event.attendees].flatMap((person: IcsPerson | null) =>
    person?.email ? [{ address: person.email, name: person.name }] : [],
  );
  const seen = new Set<string>();
  const uniqueGuests = guests.filter(({ address }) => {
    const key = address.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const allDay = event.start.allDay;
  const zone = event.start.tzid ?? (event.start.utc ? "UTC" : undefined);
  const end = event.end;
  // A trip can arrive in another zone. The editor uses one clock for both ends.
  const endInstant =
    !allDay && zone && end && !end.allDay && end.tzid !== event.start.tzid && end.epochMs !== null
      ? end.epochMs
      : undefined;
  return {
    title: event.summary ?? "",
    guests: uniqueGuests,
    event: {
      day: dayOfIcs(event.start),
      endDay: calendarFileEndDay(event),
      from: allDay ? "09:00" : clockOfIcs(event.start),
      to: allDay ? "10:00" : event.end ? clockOfIcs(event.end) : "10:00",
      allDay,
      ...(zone && { zone }),
      ...(endInstant !== undefined && { endInstant }),
      place: event.location,
      notes: event.description ?? null,
      repeat: event.rule ?? null,
    },
  };
}
