import {
  addDays,
  dayNumber,
  instantOf,
  storedTimeOf,
  wallFromSeconds,
  wallIn,
  wallInstants,
  wallSeconds,
  type EventTime,
  type ZoneSource,
} from "@ohmail/cal-core";
import type { CalendarEventFields } from "@ohmail/wire";

import { MINUTES_PER_DAY, wallSpanOf, type GridItem } from "./grid/place.js";

const SECONDS_PER_DAY = 24 * 60 * 60;

function atMoment(time: EventTime, at: number, zones: ZoneSource, exactEnd = false): EventTime | null {
  if (time.kind === "instant") return { kind: "instant", epochMs: at };
  if (time.kind !== "zoned") return null;
  const wall = wallIn(at, time.tzid, zones);
  if (!wall) return null;
  if (wallInstants(wall, time.tzid, zones)[0] === at) return { ...time, wall };
  return exactEnd ? { kind: "instant", epochMs: at } : null;
}

function tripEndOnClock(start: EventTime, end: EventTime, to: number, zones: ZoneSource): EventTime {
  if (start.kind !== "zoned" || (end.kind !== "instant" && !(end.kind === "zoned" && end.tzid === "UTC")))
    return end;
  const wall = wallIn(to, start.tzid, zones);
  // Read an exact end in the second repeated hour on the start's clock.
  return wall && wallInstants(wall, start.tzid, zones)[0] !== to ? { ...start, wall } : end;
}

function crossesDays(from: number, to: number, zone: string, zones: ZoneSource): boolean {
  const first = wallIn(from, zone, zones);
  const last = wallIn(to, zone, zones);
  return !!first && !!last && dayNumber(first) !== dayNumber(last);
}

/** Of the wall-clock candidates, the one in the move's direction and closest to the wanted moment. */
function nearestCandidate(candidates: number[], old: number, delta: number): number | undefined {
  return candidates
    .filter((at) => Math.sign(at - old) === Math.sign(delta))
    .sort((a, b) => Math.abs(a - old - delta) - Math.abs(b - old - delta))[0];
}

/** Move by the viewer's calendar and clock, keeping whole days whole and timed events their length. */
export function reschedule(
  start: EventTime,
  end: EventTime,
  days: number,
  minutes: number,
  zone: string,
  zones: ZoneSource,
): Pick<CalendarEventFields, "start" | "end"> | null {
  if (days === 0 && minutes === 0) return null;
  const by = days * SECONDS_PER_DAY + minutes * 60;
  if (start.kind === "date" && end.kind === "date") {
    if (days === 0) return null;
    return { start: storedTimeOf(addDays(start, days)), end: storedTimeOf(addDays(end, days)) };
  }
  if (start.kind === "floating" && end.kind === "floating") {
    return {
      start: storedTimeOf({ ...start, wall: wallFromSeconds(wallSeconds(start.wall) + by) }),
      end: storedTimeOf({ ...end, wall: wallFromSeconds(wallSeconds(end.wall) + by) }),
    };
  }
  if (start.kind === "date" || end.kind === "date" || start.kind === "floating" || end.kind === "floating")
    return null;
  const from = instantOf(start, zones);
  const to = instantOf(end, zones);
  const shown = from && wallIn(from.epochMs, zone, zones);
  if (!from || !to || !shown || to.epochMs <= from.epochMs) return null;
  const proposed = wallFromSeconds(wallSeconds(shown) + by);
  const instants = wallInstants(proposed, zone, zones);
  // Inside a repeated hour the wall clock cannot tell the passes apart; a moment nudge picks by the moment.
  const at =
    days === 0 && minutes !== 0 ? nearestCandidate(instants, from.epochMs, minutes * 60_000) : instants[0];
  if (at === undefined || at === from.epochMs) return null;
  const first = atMoment(start, at, zones);
  const spanEnd = at + to.epochMs - from.epochMs;
  const endClock = tripEndOnClock(start, end, to.epochMs, zones);
  const trip = crossesDays(from.epochMs, to.epochMs, zone, zones);
  const last = atMoment(endClock, spanEnd, zones, trip);
  return first && last ? { start: storedTimeOf(first), end: storedTimeOf(last) } : null;
}

/** A dragged target snapped to the quarter hour, never pulled back against the drag's own direction. */
export function snappedMinute(origin: number, delta: number): number {
  const step = 15;
  const snapped = Math.round((origin + delta) / step) * step;
  return delta > 0 ? Math.max(snapped, origin) : delta < 0 ? Math.min(snapped, origin) : snapped;
}

/** The vertical destination in its own day, shared by the visible drag and the write. */
export function moveTime(
  item: GridItem,
  delta: number,
  snap: boolean,
  zone: string,
  zones: ZoneSource,
  keepInDay = true,
) {
  const span = wallSpanOf(item, zone, zones, "second");
  if (!span) return null;
  const step = 15;
  // Whole seconds, not floored minutes: a drag of an odd half minute must move all of it.
  const fromSeconds = Math.round(span.from * 60);
  const startSeconds = ((fromSeconds % SECONDS_PER_DAY) + SECONDS_PER_DAY) % SECONDS_PER_DAY;
  const start = startSeconds / 60;
  const length = (Math.round(span.to * 60) - fromSeconds) / 60;
  const last = start + length > MINUTES_PER_DAY ? MINUTES_PER_DAY - step : MINUTES_PER_DAY - length;
  const proposed = start + delta;
  // Target and ceiling stand apart: a drag never pulls the meeting across its own start.
  const target = snap ? snappedMinute(start, delta) : proposed;
  const ceiling = snap ? Math.floor(last / step) * step : Math.max(last, start);
  // A trip that leaves its day keeps the target whole: the day bound belongs to a single day only.
  const bounded = keepInDay ? Math.min(Math.max(target, 0), ceiling) : target;
  const minute = delta > 0 ? Math.max(bounded, start) : delta < 0 ? Math.min(bounded, start) : start;
  return { minute, minutes: Math.round((minute - start) * 60) / 60, length };
}

type Endpoints = Pick<GridItem, "start" | "end">;

function resizeSeries(
  master: Endpoints,
  occurrenceStart: number,
  from: number,
  to: number,
  zones: ZoneSource,
) {
  const { start, end } = master;
  if (start.kind === "date" || start.kind === "floating" || end.kind === "date" || end.kind === "floating")
    return null;
  const first = instantOf(start, zones)?.epochMs;
  const last = instantOf(end, zones)?.epochMs;
  if (first === undefined || last === undefined) return null;
  let shifted = first;
  // A series repeats on its start's clock, with the elapsed length of the edited occurrence.
  if (occurrenceStart !== from) {
    const clock = start.kind === "zoned" ? start.tzid : "UTC";
    const masterWall = wallIn(first, clock, zones);
    const oldWall = wallIn(occurrenceStart, clock, zones);
    const newWall = wallIn(from, clock, zones);
    if (!masterWall || !oldWall || !newWall) return null;
    const wall = wallFromSeconds(wallSeconds(masterWall) + wallSeconds(newWall) - wallSeconds(oldWall));
    const at = wallInstants(wall, clock, zones)[0];
    if (at === undefined) return null;
    shifted = at;
  }
  const finish = shifted + to - from;
  const a = shifted === first ? start : atMoment(start, shifted, zones);
  const b = finish === last ? end : atMoment(tripEndOnClock(start, end, last, zones), finish, zones, true);
  return a && b ? { start: storedTimeOf(a), end: storedTimeOf(b) } : null;
}

/** Change one end on the reader's clock and keep the other end in its original form. */
export function resizeTime(
  item: Endpoints,
  edge: "start" | "end",
  minutes: number,
  zone: string,
  zones: ZoneSource,
  master?: Endpoints,
): Pick<CalendarEventFields, "start" | "end"> | null {
  const { start, end } = item;
  if (!minutes || start.kind === "date" || end.kind === "date") return null;
  const time = item[edge];
  const paired = (changed: EventTime) => ({
    start: storedTimeOf(edge === "start" ? changed : start),
    end: storedTimeOf(edge === "end" ? changed : end),
  });
  if (start.kind === "floating" && end.kind === "floating" && time.kind === "floating") {
    if (master) return resizeTime(master, edge, minutes, zone, zones);
    const shifted = wallSeconds(time.wall) + minutes * 60;
    const from = edge === "start" ? shifted : wallSeconds(start.wall);
    const to = edge === "end" ? shifted : wallSeconds(end.wall);
    return from < to ? paired({ ...time, wall: wallFromSeconds(shifted) }) : null;
  }
  if (start.kind === "floating" || end.kind === "floating") return null;
  const from = instantOf(start, zones)?.epochMs;
  const to = instantOf(end, zones)?.epochMs;
  if (from === undefined || to === undefined) return null;
  const old = edge === "start" ? from : to;
  const shown = wallIn(old, zone, zones);
  if (!shown) return null;
  const delta = minutes * 60_000;
  const proposed = wallFromSeconds(wallSeconds(shown) + minutes * 60);
  const at = nearestCandidate(wallInstants(proposed, zone, zones), old, delta);
  if (at === undefined || (edge === "start" ? at >= to : at <= from)) return null;
  if (master)
    return resizeSeries(master, from, edge === "start" ? at : from, edge === "end" ? at : to, zones);
  const trip = edge === "end" && crossesDays(from, to, zone, zones);
  const clock = edge === "end" ? tripEndOnClock(start, end, to, zones) : time;
  const changed = atMoment(clock, at, zones, trip);
  return changed && paired(changed);
}

/** A timed grip snaps the dragged end to a quarter hour within its day. */
export function resizeSlot(
  { edge, from, to }: { edge: "start" | "end"; from: number; to: number },
  delta: number,
) {
  const step = 15;
  const start = edge === "start";
  const old = start ? from : to;
  const min = start ? 0 : Math.floor(from / step) * step + step;
  const max = start ? Math.ceil(to / step) * step - step : MINUTES_PER_DAY;
  const next = Math.max(min, Math.min(max, Math.round((old + delta) / step) * step));
  return { minute: start ? next : from, minutes: next - old, length: start ? to - next : next - from };
}
