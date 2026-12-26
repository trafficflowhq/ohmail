/**
 * THE TIME GRID AS A VIEW DRAWS IT: for each day shown, its events placed in pixels with their lanes, its free
 * stretches and what lies out of sight; the lane above the hours; now. Derived from what it is handed on every call,
 * kept by nobody: the hook memoises on its inputs alone.
 */
import { useMemo } from "react";
import { resolveWall, wall, wallIn, wallSeconds, type PlainDate, type ZoneSource } from "@ohmail/cal-core";
import { allDayLane, type AllDayLane } from "./all-day.js";
import { isoOfDay, nowIn, sameDay } from "./days.js";
import { freeStretches, outOfSight, type FreeStretch } from "./edges.js";
import { laneLimits, lanesOf, type Laned, type LaneLimits } from "./lanes.js";
import { placeDays, type GridItem, type PlacedDays, type Segment } from "./place.js";

export interface TimeGridInput<T extends GridItem> {
  readonly events: readonly T[];
  readonly hiddenBusy?: readonly GridItem[];
  readonly days: readonly PlainDate[];
  /** The reader's zone, and where zone rules come from. */
  readonly zone: string;
  readonly zones: ZoneSource;
  readonly nowMs: number;
  /** An hour's height in px. */
  readonly hourPx: number;
  /** The minutes of the day the scroller shows now; `null` before it has been measured (nothing is out of sight yet). */
  readonly inView: { readonly from: number; readonly to: number } | null;
  /** The minutes a line at an edge covers while it names what is out of sight there (the day on a phone). */
  readonly edgeMinutes?: number;
  /** The day picked, where it is not today. */
  readonly picked: PlainDate | null;
  /** Print the free stretches (the day alone). */
  readonly free: boolean;
}

/** A block of the hours: its lane and its place in px from the first hour (00:00). */
export interface TimeBlock<T extends GridItem = GridItem> extends Laned<T> {
  readonly top: number;
  readonly height: number;
  /** Px of it above a later block that laps over it. */
  readonly roomPx: number | undefined;
  /** The line of now crosses it. */
  readonly nowCrosses: boolean;
}

export interface TimeGridDay<T extends GridItem = GridItem> {
  readonly day: PlainDate;
  readonly id: string;
  readonly today: boolean;
  readonly picked: boolean;
  readonly blocks: readonly TimeBlock<T>[];
  readonly free: readonly FreeStretch[];
  readonly above: readonly Segment<T>[];
  readonly below: readonly Segment<T>[];
}

export interface TimeGridModel<T extends GridItem = GridItem> {
  readonly days: readonly TimeGridDay<T>[];
  readonly lane: AllDayLane<T>;
  /** Now in minutes of today, where today is shown; `null` otherwise. */
  readonly now: { readonly minutes: number } | null;
  /** Events whose time cannot be read here: said by the view, never drawn. */
  readonly unplaced: readonly T[];
  readonly limits: LaneLimits;
}

const px = (minutes: number, hourPx: number): number => (minutes * hourPx) / 60;

/**
 * On a day the clock jumps forward, a stretch of wall-clock minutes holds fewer real minutes. The endpoints are read
 * back to instants in the reader's zone; `null` means the stretch stands as it is (a reading the zone cannot resolve,
 * one that fails the round trip, or nothing shorter than the wall clock says). Otherwise the corrected length is
 * returned, or `null` for none; the middle stays where it was.
 */
function realMinutes(day: PlainDate, stretch: FreeStretch, zone: string, zones: ZoneSource): number | null {
  const left = stretch.at - stretch.minutes / 2;
  const right = stretch.at + stretch.minutes / 2;
  if (
    !Number.isInteger(left) ||
    !Number.isInteger(right) ||
    left < 0 ||
    left > 1439 ||
    right < 0 ||
    right > 1439
  )
    return null;
  const leftWall = wall(day.year, day.month, day.day, Math.floor(left / 60), left % 60);
  const rightWall = wall(day.year, day.month, day.day, Math.floor(right / 60), right % 60);
  const leftMs = resolveWall(leftWall, zone, zones);
  const rightMs = resolveWall(rightWall, zone, zones);
  if (leftMs === null || rightMs === null) return null;
  const backLeft = wallIn(leftMs, zone, zones);
  const backRight = wallIn(rightMs, zone, zones);
  if (
    backLeft === null ||
    backRight === null ||
    wallSeconds(backLeft) !== wallSeconds(leftWall) ||
    wallSeconds(backRight) !== wallSeconds(rightWall)
  )
    return null;
  const elapsed = (rightMs - leftMs) / 60_000;
  return elapsed < stretch.minutes ? elapsed : null;
}

function gridFrom<T extends GridItem>(input: TimeGridInput<T>, placed: PlacedDays<T>): TimeGridModel<T> {
  const { days, hourPx } = input;
  const limits = laneLimits(hourPx);
  const hidden =
    input.free && input.hiddenBusy?.length
      ? placeDays(input.hiddenBusy, days, input.zone, input.zones).timed
      : null;
  const now = nowIn(input.nowMs, input.zone, input.zones);
  const todayAt = now === null ? -1 : days.findIndex((d) => sameDay(d, now.day));
  const out = days.map((day, i): TimeGridDay<T> => {
    const segments = placed.timed[i]!;
    const nowHere = i === todayAt && now !== null ? now.minutes : null;
    const blocks = lanesOf(segments, limits).map((l): TimeBlock<T> => ({
      ...l,
      top: px(l.from, hourPx),
      height: px(l.to - l.from, hourPx),
      roomPx: l.room === null ? undefined : px(l.room, hourPx),
      nowCrosses: nowHere !== null && l.from < nowHere && l.to > nowHere,
    }));
    const sight =
      input.inView === null
        ? { above: [], below: [] }
        : outOfSight(segments, input.inView, limits.shortest, input.edgeMinutes);
    return {
      day,
      id: isoOfDay(day),
      today: i === todayAt,
      picked: input.picked !== null && sameDay(day, input.picked) && i !== todayAt,
      blocks,
      free: input.free
        ? freeStretches(hidden ? [...segments, ...hidden[i]!] : segments).flatMap((s) => {
            const real = realMinutes(day, s, input.zone, input.zones);
            if (real === null) return [s];
            return real >= 60 ? [{ at: s.at, minutes: real }] : [];
          })
        : [],
      above: sight.above,
      below: sight.below,
    };
  });
  return {
    days: out,
    lane: allDayLane(placed.allDay, days),
    now: todayAt >= 0 && now !== null ? { minutes: now.minutes } : null,
    unplaced: placed.unplaced,
    limits,
  };
}

/** The whole model: placement, then the view's shape on top of it. */
export function timeGridModel<T extends GridItem>(input: TimeGridInput<T>): TimeGridModel<T> {
  return gridFrom(input, placeDays(input.events, input.days, input.zone, input.zones));
}

/** The model for a view. Scrolling changes only the shape: the placement waits for new events, days, zone or rules. */
export function useTimeGrid<T extends GridItem>(input: TimeGridInput<T>): TimeGridModel<T> {
  const { events, hiddenBusy, days, zone, zones, nowMs, hourPx, inView, edgeMinutes, picked, free } = input;
  const from = inView?.from ?? null;
  const to = inView?.to ?? null;
  const placed = useMemo(() => placeDays(events, days, zone, zones), [events, days, zone, zones]);
  return useMemo(
    () =>
      gridFrom(
        {
          events,
          hiddenBusy,
          days,
          zone,
          zones,
          nowMs,
          hourPx,
          inView: from === null || to === null ? null : { from, to },
          edgeMinutes,
          picked,
          free,
        },
        placed,
      ),
    [events, hiddenBusy, days, zone, zones, nowMs, hourPx, from, to, edgeMinutes, picked, free, placed],
  );
}
