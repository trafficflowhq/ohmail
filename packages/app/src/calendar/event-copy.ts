import {
  daySpanOf,
  reschedule,
  storedTimeOf,
  wallSpanOf,
  type CalendarEventRecord,
  type CalendarRecord,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";
import { newEventsCalendarOf } from "@ohmail/app-logic/calendar/setup";
import type { CalendarEventFields } from "@ohmail/wire";
import { dayDelta } from "./calendar-drag-target.js";
import type { CalendarEventFace } from "./faces.js";

export type Slot = { day: string; minute?: number };
export type Shift = { days: number; minutes: number };

export function canCopyEvent(record: CalendarEventRecord, calendar: CalendarRecord | undefined) {
  return (
    calendar?.shown &&
    calendar.access !== "busy" &&
    !record.heldBack &&
    !record.cut &&
    record.status !== "cancelled" &&
    (!record.private || calendar.access === "owner")
  );
}

export function copyCalendar(source: string, writable: readonly CalendarRecord[], preferred?: string | null) {
  return writable.find(({ id }) => id === source) ?? newEventsCalendarOf(preferred ?? null, writable);
}

export function slotShift(
  face: CalendarEventFace,
  slot: Slot | "next",
  zone: string,
  zones: ZoneSource,
): Shift | null {
  const span = daySpanOf(face, zone, zones);
  if (!span) return null;
  if (slot === "next") {
    if (span.allDay) return { days: 0, minutes: 0 };
    const wall = wallSpanOf(face, zone, zones);
    return wall && { days: 0, minutes: wall.to - wall.from };
  }
  return {
    days: dayDelta(span.first, slot.day),
    minutes: slot.minute === undefined || span.startMinute === null ? 0 : slot.minute - span.startMinute,
  };
}

export function copyFields(
  record: CalendarEventRecord,
  face: CalendarEventFace,
  series: boolean,
  { days, minutes }: Shift,
  zone: string,
  zones: ZoneSource,
): CalendarEventFields | null {
  const times =
    days || minutes
      ? reschedule(face.start, face.end, days, minutes, zone, zones)
      : { start: storedTimeOf(face.start), end: storedTimeOf(face.end) };
  if (!times) return null;
  const { title, notes, place, busy, private: privacy } = record;
  return {
    ...times,
    title,
    notes,
    place,
    busy,
    private: privacy,
    callLink: null,
    repeat: series ? (record.repeat?.rules[0] ?? null) : null,
    invitees: [],
    alarms: [...new Set(record.alarms.map(({ minutesBefore }) => minutesBefore))],
  };
}
