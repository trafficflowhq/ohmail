import {
  addDays,
  isoOfDay,
  moveTime,
  reschedule,
  resizeTime,
  snappedMinute,
  wallSpanOf,
  type DaySpan,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";
import type { InvitationProposalTimes } from "@ohmail/wire";
import type { CalendarEventFace } from "./faces.js";
import type { DayEdge, TimedSegment } from "./view.js";

export type EventChange =
  | ({ kind: "accept-time" } & InvitationProposalTimes)
  | { kind: "delete" }
  | { kind: "calendar"; target: string }
  | { kind: "time"; days: number; minutes: number }
  | { kind: "resize"; edge: DayEdge; days: number }
  | { kind: "resize-time"; edge: DayEdge; minutes: number };

export function resizedDays(
  start: CalendarEventFace["start"],
  end: CalendarEventFace["end"],
  edge: DayEdge,
  days: number,
) {
  if (start.kind !== "date" || end.kind !== "date") return null;
  const first = isoOfDay(start);
  const last = addDays(isoOfDay(end), -1);
  const shifted = addDays(edge === "start" ? first : last, days);
  return edge === "start"
    ? { first: shifted > last ? last : shifted, last }
    : { first, last: shifted < first ? first : shifted };
}

export function canStartTimeChange(
  face: CalendarEventFace,
  change: EventChange,
  zone: string,
  zones: ZoneSource,
) {
  if (change.kind === "time") return Boolean(change.days || change.minutes);
  if (change.kind === "resize-time")
    return resizeTime(face, change.edge, change.minutes, zone, zones) !== null;
  if (change.kind !== "resize") return true;
  const range = resizedDays(face.start, face.end, change.edge, change.days);
  const before = resizedDays(face.start, face.end, change.edge, 0);
  return !!range && (range.first !== before?.first || range.last !== before.last);
}

export function changedTimes(change: EventChange, face: CalendarEventFace, zone: string, zones: ZoneSource) {
  if (change.kind === "accept-time") return { start: change.start, end: change.end };
  if (change.kind === "time")
    return reschedule(face.start, face.end, change.days, change.minutes, zone, zones);
  if (change.kind === "resize-time") return resizeTime(face, change.edge, change.minutes, zone, zones);
  if (change.kind !== "resize") return null;
  const range = resizedDays(face.start, face.end, change.edge, change.days);
  return (
    range && {
      start: { kind: "date" as const, value: range.first.replaceAll("-", "") },
      end: { kind: "date" as const, value: addDays(range.last, 1).replaceAll("-", "") },
    }
  );
}

export function resizeTimedRange(
  day: string,
  span: { from: number; to: number },
  edge: DayEdge,
  segment: TimedSegment,
  delta: number,
  days: number,
) {
  const dayMinutes = 24 * 60;
  const from = ((span.from % dayMinutes) + dayMinutes) % dayMinutes;
  const to = from + span.to - span.from;
  const step = 15;
  const start = edge === "start";
  const old = start ? from : to;
  const grip = start ? segment.from : segment.to;
  const next = old - grip + snappedMinute(grip, delta) + days * dayMinutes;
  // A quarter limit that cuts into the event's own length must not stretch it on an inward pull.
  const quarter = start ? Math.ceil(to / step) * step - step : Math.floor(from / step) * step + step;
  const limit = to > from ? (start ? Math.max(from, quarter) : Math.min(to, quarter)) : quarter;
  const bounded = start ? Math.min(next, limit) : Math.max(next, limit);
  const first = start ? bounded : from;
  const last = start ? to : bounded;
  const offset = Math.floor(first / dayMinutes);
  return {
    day: addDays(day, offset),
    minute: first - offset * dayMinutes,
    minutes: bounded - old,
    length: last - first,
  };
}

export function changeFromDrag(
  face: CalendarEventFace,
  resize: DayEdge | undefined,
  segment: TimedSegment | undefined,
  span: DaySpan | null,
  zone: string,
  zones: ZoneSource,
) {
  const dayMinutes = 24 * 60;
  const timedResize = resize && span && !span.allDay ? resize : undefined;
  const timeRange = timedResize && wallSpanOf(face, zone, zones);
  return (days: number, delta: number | null) => {
    let minutes = timedResize ? days * dayMinutes : 0;
    // A pure horizontal move keeps an off-quarter start; only a vertical drag (or a timed resize)
    // snaps it to the quarter hour, and there delta zero still means a resize back to the grip.
    if (delta !== null && (delta !== 0 || timedResize !== undefined)) {
      if (timedResize && span && segment && timeRange) {
        minutes = resizeTimedRange(span.first, timeRange, timedResize, segment, delta, days).minutes;
      } else {
        // An overnight trip snaps across midnight, so its quarter bound is not tied to one day.
        const overnight = !!span && span.first !== span.last && span.startMinute !== null;
        const shift = moveTime(face, delta, true, zone, zones, !overnight);
        if (!shift) return undefined;
        minutes = shift.minutes;
      }
    }

    if (timedResize) return minutes ? ({ kind: "resize-time", edge: timedResize, minutes } as const) : null;
    if (resize) return days ? ({ kind: "resize", edge: resize, days } as const) : null;
    return days || minutes ? ({ kind: "time", days, minutes } as const) : null;
  };
}
