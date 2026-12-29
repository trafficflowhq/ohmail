import {
  boundariesOf,
  daySpanOf,
  reschedule,
  storedTimeOf,
  wallIn,
  wallInstants,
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
export type Shift = { days: number; minutes: number; next?: true };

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
    // Two instants advance by their exact length; wall minutes drift across a clock change.
    if (face.start.kind === "instant" && face.end.kind === "instant" && face.end.epochMs > face.start.epochMs)
      return { days: 0, minutes: 0, next: true };
    // Seconds matter here: the copy should start at the second the original ends.
    const wall = wallSpanOf(face, zone, zones, "second");
    return wall && { days: 0, minutes: Math.round((wall.to - wall.from) * 60) / 60, next: true };
  }
  const days = dayDelta(span.first, slot.day);
  if (span.allDay || slot.minute === undefined || span.startMinute === null) return { days, minutes: 0 };
  // The slot's minute is whole; drop the source's seconds so the copy starts on the minute chosen.
  const wall = wallSpanOf(face, zone, zones, "second");
  if (!wall) return { days, minutes: slot.minute - span.startMinute };
  const seconds = ((Math.round(wall.from * 60) % 60) + 60) % 60;
  return { days, minutes: ((slot.minute - span.startMinute) * 60 - seconds) / 60 };
}

/** A copy that starts where the original ends: on the original end's clock, finished an exact length later. */
function pairFrom(face: CalendarEventFace, first: number, last: number) {
  return {
    start: storedTimeOf(face.end),
    end: storedTimeOf({ kind: "instant", epochMs: last + (last - first) }),
  };
}

/** The finish moment on the event's own clock, or an instant where that clock repeats the hour. */
function finishIn(tzid: string, at: number, zones: ZoneSource) {
  const wall = wallIn(at, tzid, zones);
  if (wall && wallInstants(wall, tzid, zones)[0] === at) return { kind: "zoned" as const, tzid, wall };
  return { kind: "instant" as const, epochMs: at };
}

export function copyFields(
  record: CalendarEventRecord,
  face: CalendarEventFace,
  series: boolean,
  { days, minutes, next }: Shift,
  zone: string,
  zones: ZoneSource,
): CalendarEventFields | null {
  let times: Pick<CalendarEventFields, "start" | "end"> | null;
  if (
    next &&
    face.start.kind === "instant" &&
    face.end.kind === "instant" &&
    face.end.epochMs > face.start.epochMs
  )
    times = pairFrom(face, face.start.epochMs, face.end.epochMs);
  else if (next && face.start.kind === "zoned" && face.end.kind === "zoned") {
    // The copy starts where the original ends and lasts as long, counted in moments, not on the viewer's clock.
    const bounds = boundariesOf(face, zone, zones);
    if (bounds)
      times = {
        start: storedTimeOf(face.end),
        end: storedTimeOf(finishIn(face.end.tzid, bounds.last + (bounds.last - bounds.first), zones)),
      };
    else if (days || minutes) times = reschedule(face.start, face.end, days, minutes, zone, zones);
    else times = { start: storedTimeOf(face.start), end: storedTimeOf(face.end) };
  } else if (days || minutes) {
    times = reschedule(face.start, face.end, days, minutes, zone, zones);
  } else {
    times = { start: storedTimeOf(face.start), end: storedTimeOf(face.end) };
  }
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
