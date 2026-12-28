/**
 * THE TIME GRID AS A VIEW DRAWS IT: for each day shown, its events placed in pixels with their lanes, its free
 * stretches and what lies out of sight; the lane above the hours; now. Derived from what it is handed on every call,
 * kept by nobody: the hook memoises on its inputs alone.
 */
import { useMemo } from "react";
import { dayNumber, shiftWall, wall, wallInstants, type PlainDate, type ZoneSource } from "@ohmail/cal-core";
import { allDayLane, daysCovered, type AllDayLane } from "./all-day.js";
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
 * When the clock jumps during the day, a stretch of wall-clock minutes holds a different number of real ones. The
 * endpoints are read back to instants in the reader's zone; `null` means the stretch stands as it is (a reading the
 * zone cannot pin to exactly one instant — one it shows twice, one it skips, one it cannot resolve — or an endpoint
 * out of the day). Otherwise the corrected length is returned for either direction of the clock change; the middle
 * stays where it was.
 */
function realMinutes(day: PlainDate, stretch: FreeStretch, zone: string, zones: ZoneSource): number | null {
  const leftSeconds = Math.round((stretch.at - stretch.minutes / 2) * 60);
  const rightSeconds = Math.round((stretch.at + stretch.minutes / 2) * 60);
  if (!Number.isFinite(leftSeconds) || !Number.isFinite(rightSeconds)) return null;
  if (leftSeconds < 0 || leftSeconds >= 86_400 || rightSeconds < 0 || rightSeconds >= 86_400) return null;
  const midnight = wall(day.year, day.month, day.day);
  const leftTimes = wallInstants(shiftWall(midnight, 0, leftSeconds), zone, zones);
  const rightTimes = wallInstants(shiftWall(midnight, 0, rightSeconds), zone, zones);
  if (leftTimes.length !== 1 || rightTimes.length !== 1) return null;
  return (rightTimes[0]! - leftTimes[0]!) / 60_000;
}

/** The free stretches of every day, read from the events plus the hidden busy items placed to the second. */
function freeByDay(
  events: readonly GridItem[],
  hiddenBusy: readonly GridItem[] | undefined,
  days: readonly PlainDate[],
  zone: string,
  zones: ZoneSource,
): FreeStretch[][] {
  const away = (hiddenBusy ?? [])
    .map(daysCovered)
    .filter((span): span is { from: number; to: number } => span !== null);
  return placeDays([...events, ...(hiddenBusy ?? [])], days, zone, zones, "second").timed.map(
    (segments, i) => {
      const on = dayNumber(days[i]!);
      if (away.some((span) => on >= span.from && on <= span.to)) return [];
      return freeStretches(segments, (s) => realMinutes(days[i]!, s, zone, zones));
    },
  );
}

function gridFrom<T extends GridItem>(
  input: TimeGridInput<T>,
  placed: PlacedDays<T>,
  free: readonly (readonly FreeStretch[])[],
): TimeGridModel<T> {
  const { days, hourPx } = input;
  const limits = laneLimits(hourPx);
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
      free: free[i] ?? [],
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
  const placed = placeDays(input.events, input.days, input.zone, input.zones);
  const free = input.free
    ? freeByDay(input.events, input.hiddenBusy, input.days, input.zone, input.zones)
    : [];
  return gridFrom(input, placed, free);
}

/** The model for a view. Scrolling changes only the shape: the placement waits for new events, days, zone or rules. */
export function useTimeGrid<T extends GridItem>(input: TimeGridInput<T>): TimeGridModel<T> {
  const { events, hiddenBusy, days, zone, zones, nowMs, hourPx, inView, edgeMinutes, picked, free } = input;
  const from = inView?.from ?? null;
  const to = inView?.to ?? null;
  const placed = useMemo(() => placeDays(events, days, zone, zones), [events, days, zone, zones]);
  const stretches = useMemo(
    () => (free ? freeByDay(events, hiddenBusy, days, zone, zones) : []),
    [free, events, hiddenBusy, days, zone, zones],
  );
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
        stretches,
      ),
    [
      events,
      hiddenBusy,
      days,
      zone,
      zones,
      nowMs,
      hourPx,
      from,
      to,
      edgeMinutes,
      picked,
      free,
      placed,
      stretches,
    ],
  );
}
