import type { IcsEventPreview, IcsPerson, IcsTime } from "@ohmail/app-logic/calendar";
import type { CalendarDraftSeed } from "./commands.js";

function dayOfIcs(time: IcsTime): string {
  return `${String(time.wall.year).padStart(4, "0")}-${String(time.wall.month).padStart(2, "0")}-${String(time.wall.day).padStart(2, "0")}`;
}

function clockOfIcs(time: IcsTime): string {
  return `${String(time.wall.hour).padStart(2, "0")}:${String(time.wall.minute).padStart(2, "0")}`;
}

function previousDay(day: string): string {
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, dayOfMonth ?? 1));
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function calendarFileDay(time: IcsTime): string {
  return dayOfIcs(time);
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
      endDay: event.end ? (allDay ? previousDay(dayOfIcs(event.end)) : dayOfIcs(event.end)) : null,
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
