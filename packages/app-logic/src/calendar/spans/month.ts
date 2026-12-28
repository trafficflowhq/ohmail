/**
 * THE MONTH: six weeks from the week of the first. Runs across days (and whole days) take lines first,
 * the longest first; timed events fill the lines left, by their start. A day shows four lines, or three
 * and how many more; the open event is never behind the count. Derived on each call: nothing is kept.
 */
import {
  dayNumberOf,
  monthOfDay,
  weekStartOf,
  addDays,
  daySpanOf,
  firstOfMonth,
  type DayId,
  type MonthId,
  type Placed,
} from "./days.js";
import { weekOf, instantOf, instantOfFloating } from "@ohmail/cal-core";
import type { ZoneSource } from "@ohmail/cal-core";

export interface MonthQuery<T extends Placed> {
  readonly month: MonthId;
  /** Monday 0 to Sunday 6. */
  readonly weekStart: number;
  readonly today: DayId;
  readonly picked: DayId | null;
  readonly zone: string;
  /** The zone rules the view places by: the same for every view. */
  readonly zones: ZoneSource;
  readonly weekNumbers: boolean;
  readonly items: readonly T[];
  readonly keyOf: (item: T) => string;
  /** The open event's key: it takes the last line shown where its day has more than it shows. */
  readonly open: string | null;
  /** The weeks from this day's week on, where the month was scrolled; else the week of the first. */
  readonly top?: DayId | null;
  /** How many weeks; six fill the sheet. */
  readonly count?: number;
  /** Reserve a separate count line on narrow days. */
  readonly compact?: boolean;
}

export interface MonthDay {
  readonly id: DayId;
  /** The date of the month. */
  readonly day: number;
  readonly month: MonthId;
  readonly outside: boolean;
  readonly today: boolean;
  readonly picked: boolean;
  /** How many of the day's events no line shows. */
  readonly more: number;
}

/** One line of a week: a run over columns `from` to `to` (0 to 6), or a timed event on its day. */
export interface MonthPiece<T> {
  readonly key: string;
  readonly item: T;
  readonly from: number;
  readonly to: number;
  /** The line, from 0. */
  readonly row: number;
  readonly run: boolean;
  readonly goesOnBefore: boolean;
  readonly goesOnAfter: boolean;
  /** A timed event's start on the reader's clock, in minutes, only where it begins. */
  readonly startMinute: number | null;
}

export interface MonthWeek<T> {
  readonly id: DayId;
  readonly days: readonly MonthDay[];
  readonly number: { readonly week: number; readonly weekYear: number } | null;
  readonly pieces: readonly MonthPiece<T>[];
}

export interface MonthGridData<T> {
  readonly month: MonthId;
  readonly weeks: readonly MonthWeek<T>[];
  /** Items whose zone is not known here: not placed, and said. */
  readonly unplaced: number;
}

const LINES = 4;

interface Reservation {
  a: number;
  z: number;
  row: number;
}

/** A reservation counts as displacing when it pushed a run to the count: a run it did not lift. */
function displacedBy(
  runs: readonly { a: number; z: number; row: number }[],
  isLifted: (r: { a: number; z: number; row: number }) => boolean,
  res: Reservation | null,
): boolean {
  return res !== null && runs.some((r) => !isLifted(r) && r.row === res.row && r.a <= res.z && r.z >= res.a);
}

/** The line a one-column run steps up to after a reservation freed one: the first free line up
 * to its assigned one, the reserved cell counted taken while the reservation covers its column. */
function clearUp(row: number, a: number, res: Reservation | null, col: readonly boolean[]): number {
  if (res === null) return row;
  const held = res.a <= a && a <= res.z;
  let s = 0;
  while (s < row && (col[s] || (held && s === res.row))) s++;
  return s < row ? s : row;
}

interface Laid<T> {
  key: string;
  item: T;
  a: number;
  z: number;
  run: boolean;
  minute: number | null;
  endMinute: number | null;
  first: number;
  last: number;
  /** Minutes since the epoch: the true order when the reader's clock shows an hour twice. */
  orderMinute: number;
}

function weekOfItems<T>(
  laid: readonly Laid<T>[],
  start: number,
  open: string | null,
  compact = false,
): { pieces: MonthPiece<T>[]; more: number[] } {
  const end = start + 6;
  const inWeek = laid.filter((x) => x.first <= end && x.last >= start);
  const runs = inWeek
    .filter((x) => x.run)
    .map((x) => ({ x, a: Math.max(0, x.first - start), z: Math.min(6, x.last - start) }))
    .sort((p, q) => q.z - q.a - (p.z - p.a) || p.a - q.a || p.x.first - q.x.first);
  const slots: boolean[][] = Array.from({ length: 7 }, () => []);
  const total = Array.from({ length: 7 }, () => 0);
  const placedRuns = runs.map((r) => {
    let s = 0;
    for (;;) {
      let free = true;
      for (let k = r.a; k <= r.z; k++) if (slots[k]![s]) free = false;
      if (free) break;
      s++;
    }
    for (let k = r.a; k <= r.z; k++) {
      slots[k]![s] = true;
      total[k]!++;
    }
    return { ...r, row: s };
  });
  const timed: Laid<T>[][] = Array.from({ length: 7 }, () => []);
  for (const x of inWeek) if (!x.run) timed[x.first - start]!.push(x);
  for (let k = 0; k < 7; k++) {
    timed[k]!.sort((p, q) => p.orderMinute - q.orderMinute);
    total[k]! += timed[k]!.length;
  }
  const room = total.map((t) => (compact || t > LINES ? LINES - 1 : LINES));
  const pieces: MonthPiece<T>[] = [];
  const shown = Array.from({ length: 7 }, () => 0);
  const shownSlots: boolean[][] = Array.from({ length: 7 }, () => []);
  // One reservation keeps the open item on its last line: for a hidden run, the lowest
  // room over its days; for a timed event, its day when runs fill every line. Other
  // runs on that line, overlapping its columns, go to the count instead.
  const roomLow = (a: number, z: number) => Math.min(...room.slice(a, z + 1));
  let reservation: { a: number; z: number; row: number } | null = null;
  let lifted: (typeof placedRuns)[number] | null = null;
  if (open !== null) {
    const found = placedRuns.find((r) => r.x.key === open) ?? null;
    if (found !== null) {
      const low = roomLow(found.a, found.z);
      // A day without a line of its own has none to lift to.
      if (found.row >= low && low > 0) {
        lifted = found;
        reservation = { a: found.a, z: found.z, row: low - 1 };
      }
    } else {
      const k = timed.findIndex((list) => list.some((x) => x.key === open));
      if (k >= 0) {
        let filling = 0;
        for (const r of placedRuns) if (r.a <= k && r.z >= k && r.row < roomLow(r.a, r.z)) filling++;
        if (filling >= room[k]!) reservation = { a: k, z: k, row: room[k]! - 1 };
      }
    }
  }
  // The displacement is settled once, before any run moves: clearing must not change later tests.
  const displaced = displacedBy(placedRuns, (q) => q === lifted, reservation);
  for (const r of placedRuns) {
    let row = r === lifted && reservation !== null ? reservation.row : r.row;
    if (
      reservation !== null &&
      r !== lifted &&
      row === reservation.row &&
      r.a <= reservation.z &&
      r.z >= reservation.a
    )
      continue;
    if (r.a === r.z && r !== lifted && displaced) row = clearUp(row, r.a, reservation, shownSlots[r.a]!);
    if (row >= roomLow(r.a, r.z)) continue;
    for (let k = r.a; k <= r.z; k++) {
      shown[k]!++;
      shownSlots[k]![row] = true;
    }
    pieces.push({
      key: r.x.key,
      item: r.x.item,
      from: r.a,
      to: r.z,
      row,
      run: true,
      goesOnBefore: r.x.first < start,
      goesOnAfter: r.x.last > end,
      startMinute: r.x.first < start ? null : r.x.minute,
    });
  }
  for (let k = 0; k < 7; k++) {
    const list = timed[k]!.slice();
    const free = room[k]! - shown[k]!;
    const at = open === null ? -1 : list.findIndex((x) => x.key === open);
    if (free > 0 && at >= free) list.splice(free - 1, 0, list.splice(at, 1)[0]!);
    let s = 0;
    for (const x of list) {
      while (shownSlots[k]![s]) s++;
      if (s >= room[k]!) break;
      shownSlots[k]![s] = true;
      shown[k]!++;
      pieces.push({
        key: x.key,
        item: x.item,
        from: k,
        to: k,
        row: s,
        run: false,
        goesOnBefore: false,
        goesOnAfter: false,
        startMinute: x.minute,
      });
    }
  }
  pieces.sort((p, q) => p.from - q.from || p.row - q.row);
  return { pieces, more: total.map((t, k) => t - shown[k]!) };
}

/** Lays every item once: its days in the reader's zone; a whole day or one across days is a run. */
export function layItems<T extends Placed>(
  items: readonly T[],
  keyOf: (item: T) => string,
  zone: string,
  zones: ZoneSource,
): { laid: Laid<T>[]; unplaced: number } {
  const laid: Laid<T>[] = [];
  let unplaced = 0;
  for (const item of items) {
    const start = item.start.kind === "zoned" ? instantOf(item.start, zones) : item.start;
    if (start === null) {
      unplaced++;
      continue;
    }
    const placed = start === item.start ? item : { start, end: item.end === item.start ? start : item.end };
    const s = daySpanOf(placed, zone, zones);
    if (s === null) {
      unplaced++;
      continue;
    }
    const first = dayNumberOf(s.first)!;
    const last = dayNumberOf(s.last)!;
    const moment =
      start.kind === "floating"
        ? instantOfFloating(start, zone, zones)
        : start.kind === "date"
          ? null
          : start;
    laid.push({
      orderMinute: moment === null ? first * 1440 + (s.startMinute ?? 0) : moment.epochMs / 60_000,
      key: keyOf(item),
      item,
      a: first,
      z: last,
      first,
      last,
      run: s.allDay || last > first,
      minute: s.startMinute,
      endMinute: s.endMinute,
    });
  }
  return { laid, unplaced };
}

export function monthWeeks<T extends Placed>(q: MonthQuery<T>): MonthGridData<T> {
  const { laid, unplaced } = layItems(q.items, q.keyOf, q.zone, q.zones);
  const first = weekStartOf(q.top ?? firstOfMonth(q.month), q.weekStart);
  const weeks: MonthWeek<T>[] = [];
  for (let w = 0; w < (q.count ?? 6); w++) {
    const id = addDays(first, w * 7);
    const start = dayNumberOf(id)!;
    const { pieces, more } = weekOfItems(laid, start, q.open, q.compact);
    const days: MonthDay[] = Array.from({ length: 7 }, (_, k) => {
      const d = addDays(id, k);
      return {
        id: d,
        day: Number(d.slice(8, 10)),
        month: monthOfDay(d),
        outside: monthOfDay(d) !== q.month,
        today: d === q.today,
        picked: d === q.picked && d !== q.today,
        more: more[k]!,
      };
    });
    weeks.push({ id, days, number: q.weekNumbers ? weekOf(start, q.weekStart) : null, pieces });
  }
  return { month: q.month, weeks, unplaced };
}
