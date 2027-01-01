import { useLayoutEffect, useRef, useState, type RefCallback, type UIEvent } from "react";
import { addDays, dayNumberOf, firstOfMonth, monthOfDay, weekStartOf } from "@ohmail/app-logic/calendar";
import { motionReduced } from "@ohmail/ui/base";

const DAYS = 7;
const FIT = 6;
/** One notch of a fast wheel passes almost two weeks: they stand ready on either side. */
const BUFFER = 2;
const HALF_RUN = 520;

export interface MonthRun {
  readonly first: string;
  readonly last: string;
  readonly month: string;
  readonly visibleFirst: string;
  readonly visibleLast: string;
  readonly start: number;
  readonly count: number;
  readonly rowHeight: number;
  readonly height: number;
  readonly scrollRef: RefCallback<HTMLDivElement>;
  readonly scrollElement: HTMLDivElement | null;
  readonly onScroll: (event: UIEvent<HTMLDivElement>) => void;
  readonly jump: (day: string) => number | undefined;
}

/** The month with the greatest share of the weeks currently in view. */
function monthInView(firstWeek: string, top: number, end: number): string {
  const months = new Map<string, number>();
  for (let row = Math.floor(top); row < end; row += 1) {
    const share = Math.min(end, row + 1) - Math.max(top, row);
    for (let day = 0; day < DAYS; day += 1) {
      const month = monthOfDay(addDays(firstWeek, row * DAYS + day));
      months.set(month, (months.get(month) ?? 0) + share);
    }
  }
  let best = monthOfDay(firstWeek);
  let weight = 0;
  for (const [month, share] of months) {
    if (share > weight) {
      best = month;
      weight = share;
    }
  }
  return best;
}

interface Position {
  readonly first: string;
  readonly row: number;
  readonly month: string;
  /** The row the month was told at, and the weeks it was told for. */
  readonly told: number;
  readonly rows: number;
}

/**
 * The month's name can make the head above the weeks taller, by half a week at most: that is the name's own doing and
 * changes no name. A window that turns or is made lower takes more than that, and the month is told for what is left.
 */
const NAMES_OWN = 0.75;

/** The weeks from `row` on, and the month they are told as. */
function positionAt(prev: Position | null, first: string, row: number, rows: number): Position {
  const here = prev?.first === first && Math.abs(prev.rows - rows) <= NAMES_OWN ? prev : null;
  if (here && Math.abs(here.told - row) <= 0.05) return here.row === row ? here : { ...here, row };
  const seen = here?.rows ?? rows;
  return { first, row, month: monthInView(first, row, row + seen), told: row, rows: seen };
}

/** Keep a small window of occurrence rows mounted inside the kit's continuous grid. */
export function useMonthRun(anchor: string | null, weekStart: number, owner: object): MonthRun | null {
  const [el, scrollRef] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ height: 0, minRow: 0 });
  const [position, setPosition] = useState<Position | null>(null);
  const year = Number(anchor?.slice(0, 4) ?? "2000");
  const middle = `${String(Math.min(9999, Math.floor(year / 10) * 10 + 5)).padStart(4, "0")}-01-01`;
  const middleWeek = weekStartOf(middle, weekStart);
  const earliest = weekStartOf("0001-01-07", weekStart);
  const latest = weekStartOf("9999-12-24", weekStart);
  const firstWeek = addDays(middleWeek, -HALF_RUN * DAYS);
  const lastWeek = addDays(middleWeek, HALF_RUN * DAYS);
  const first = dayNumberOf(firstWeek) === null || firstWeek < earliest ? earliest : firstWeek;
  const last = dayNumberOf(lastWeek) === null || lastWeek > latest ? latest : lastWeek;
  const total = (dayNumberOf(last)! - dayNumberOf(first)!) / DAYS + 1;
  const rowOf = (day: string) => (dayNumberOf(weekStartOf(day, weekStart))! - dayNumberOf(first)!) / DAYS;
  const monthStart = (day: string) => rowOf(firstOfMonth(monthOfDay(day)));
  const rowHeight = Math.max(1, room.minRow, Math.ceil(room.height / FIT));
  const roomInRows = room.height > 0 ? room.height / rowHeight : FIT;
  const maxRow = Math.max(0, total - roomInRows);
  const visibleRows = Math.max(1, roomInRows);
  const initial = anchor === null ? 0 : Math.max(0, Math.min(maxRow, monthStart(anchor)));
  const picked = anchor === null ? 0 : rowOf(anchor);
  const top = position?.first === first ? position.row : initial;
  const before = useRef<{
    owner: object;
    mounted: boolean;
    first: string;
    rowHeight: number;
    anchor: string;
    row: number;
    visibleRows: number;
  } | null>(null);

  useLayoutEffect(() => {
    if (!el) return;
    const measure = () => {
      const height = el.clientHeight;
      const minRow = parseFloat(getComputedStyle(el).getPropertyValue("--cal-month-week-min")) || 0;
      setRoom((prev) => (prev.height === height && prev.minRow === minRow ? prev : { height, minRow }));
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      if (before.current) before.current.mounted = false;
    };
  }, [el]);

  useLayoutEffect(() => {
    if (!el || !anchor || room.height === 0) return;
    const last = before.current;
    const previous =
      last?.owner === owner && last.first === first && (last.mounted || last.anchor === anchor) ? last : null;
    let row = previous?.row ?? initial;
    /** The picked day sat fully in view before the window lost rows: it must not fall out. */
    const shrunk =
      previous !== null &&
      previous.mounted &&
      visibleRows < previous.visibleRows &&
      picked >= previous.row &&
      picked + 1 <= previous.row + previous.visibleRows + 0.01;
    if (previous?.anchor !== anchor || shrunk) {
      if (picked < row) row = picked;
      else if (picked + 1 > row + visibleRows + 0.01) row = Math.ceil(picked + 1 - visibleRows);
    }
    if (!previous?.mounted || previous.rowHeight !== rowHeight || row !== previous.row) {
      el.scrollTop = Math.max(0, Math.min(maxRow, row)) * rowHeight;
      row = el.scrollTop / rowHeight;
    }
    setPosition((prev) => positionAt(prev, first, row, visibleRows));
    before.current = { owner, mounted: true, first, rowHeight, anchor, row, visibleRows };
  }, [el, anchor, room.height, first, rowHeight, initial, picked, maxRow, visibleRows, owner]);

  if (anchor === null) return null;
  const end = Math.min(total, top + roomInRows);
  const start = Math.max(0, Math.floor(top / BUFFER) * BUFFER - BUFFER);
  const stop = Math.min(total, Math.ceil(end / BUFFER) * BUFFER + BUFFER);
  const weekAt = (row: number) => addDays(first, row * DAYS);
  return {
    first: weekAt(start),
    last: addDays(weekAt(stop - 1), DAYS - 1),
    month: room.height === 0 || top === initial ? monthOfDay(anchor) : position!.month,
    visibleFirst: weekAt(Math.floor(top)),
    visibleLast: addDays(weekAt(Math.ceil(end) - 1), DAYS - 1),
    start,
    count: stop - start,
    rowHeight,
    height: total * rowHeight,
    scrollRef,
    scrollElement: el,
    onScroll: (event) => {
      const current = before.current;
      if (!current || current.first !== first || current.rowHeight !== rowHeight) return;
      // A bounce past either end must not move the heading or the visible weeks.
      const row = Math.max(0, Math.min(maxRow, event.currentTarget.scrollTop / rowHeight));
      current.row = row;
      setPosition((prev) => positionAt(prev, first, row, visibleRows));
    },
    jump: (day) => {
      // A short viewport may show fewer than six rows of the requested month.
      const start = monthStart(day);
      const target = Math.max(start, Math.ceil(rowOf(day) + 1 - visibleRows));
      if (!el || room.height === 0 || target < 0 || target >= total) return;
      const row = Math.max(0, Math.min(maxRow, target));
      if (motionReduced(el)) {
        el.scrollTop = row * rowHeight;
        if (before.current) before.current.row = row;
        setPosition((prev) => positionAt(prev, first, row, visibleRows));
      } else {
        el.scrollTo({ top: row * rowHeight, behavior: "smooth" });
      }
      // The explicit jump owns this scroll. The route change only updates the picked day.
      if (before.current) before.current.anchor = day;
      return row * rowHeight;
    },
  };
}
