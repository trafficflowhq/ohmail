"use client";

import { cssRect } from "../geometry/index.js";

/**
 * A window over a long list — render the rows somebody can see, reserve the height of the rest.
 * History is the one pile with no upper bound, and a 5 000-row mirror window still holds far more
 * rows than a viewport: measured under jsdom at 20 000 rows, mount 4 050 ms → 44 ms, DOM nodes
 * 242 904 → 423, a click 1 409 ms → 6 ms (the derivation was measured separately at ~30 ms and is
 * not the problem).
 */

/**
 * It answers "which slice is on screen" from the scroller's own `scrollTop`/`clientHeight`, and
 * the caller renders that slice between two spacers, so scroll height, scrollbar and position are
 * what they would have been with every row mounted. A list whose items carry `data-index` windows
 * above {@link MEASURED_FULL_RANGE_MAX_ROWS}; one that stamps none renders whole up to
 * {@link FULL_RANGE_MAX_ROWS}. `clientHeight` of 0 reads as {@link FALLBACK_VIEWPORT_PX} —
 * over-render, never hide mail.
 */

/**
 * ROWS NEED NOT BE OF ONE HEIGHT. Every item the caller stamps with `data-index` is measured as
 * it renders, and the reserved height is the prefix sum of those measurements — the running mean
 * for indices nobody has drawn yet, never one row's height for all of them. No dependency, no
 * absolute rows: rows stay normal children in document order, so selection styling,
 * `useSeenOnScroll`'s `[data-id]` contract and focus order work as before.
 */

/**
 * AND THE CONTENT HOLDS STILL UNDER THE READER. An estimate is frozen once its row stands above
 * the rendered slice, so a later measurement cannot re-price the rows already scrolled past —
 * that moved the spacer under a fixed `scrollTop`, and the rows at the top edge left before they
 * reached it (reported live on 0.19.3, after any jump). When a measurement moves the offset of
 * the item under the top edge, `scrollTop` moves by exactly that delta in the same layout
 * effect, before paint: the scroller's `overflow-anchor` is off (app.css), so this is the anchor.
 */

/**
 * SLOT 0 STARTS WHERE THE TOP SPACER STARTS, NOT AT THE SCROLLER'S TOP. A note, a banner or a
 * pinned group above the rows used to shift which rows mounted by its own height, and the anchor
 * held the row that far below the top edge. The caller renders the top spacer ALWAYS, carrying
 * {@link WINDOW_TOP}; its place is read before paint, every offset counts from it, and a change
 * above it while the top edge is inside the rows moves `scrollTop` with it.
 */
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

/** The first frame's guess at a mail row's height. Replaced by a measurement immediately. */
export const ESTIMATED_ROW_PX = 80;

/** Read for a scroller that has not been laid out yet (and for jsdom, which never will be). */
export const FALLBACK_VIEWPORT_PX = 1200;

/** Rows rendered above and below the viewport, so a scroll reveals mail rather than a gap. */
const OVERSCAN_ROWS = 8;
/** Keep the rows near the viewport at their real height, with room to scroll before recentering. */
const MEASURED_RADIUS = 128;
/** How often a held row outside the slice is looked for: each time its slot is nearer, by rows measured meanwhile. */
const SEEK_TRIES = 4;

interface RowPosition {
  index: number;
  within: number;
  bottom?: boolean;
}

interface MeasuredRange {
  center: number;
  target?: RowPosition;
}

function measuredOffsets(
  count: number,
  center: number,
  mean: number,
  limit: number,
  heights: ReadonlyMap<number, number>,
) {
  const start = Math.max(0, Math.min(count, center) - MEASURED_RADIUS);
  const end = Math.min(count, center + MEASURED_RADIUS + 1);
  const offsets = new Float64Array(end - start + 1);
  for (let i = start; i < end; i++) {
    offsets[i - start + 1] = offsets[i - start]! + (heights.get(i) ?? mean);
  }
  const bandHeight = offsets[end - start]!;
  const outside = count - (end - start);
  const total = Math.min(limit, bandHeight + outside * mean);
  const outsideRow = outside > 0 ? Math.max(0, (total - bandHeight) / outside) : mean;
  const head = start * outsideRow;
  return {
    start,
    end,
    scale: outsideRow / mean,
    at(index: number): number {
      if (index === count) return total;
      if (index < start) return index * outsideRow;
      if (index >= end) return head + bandHeight + (index - end) * outsideRow;
      return head + offsets[index - start]!;
    },
  };
}

function measureRows(
  el: HTMLElement,
  count: number,
  heights: Map<number, number>,
  frozen: Map<number, number>,
  compact: { start: number; end: number } | null,
): { moved: boolean; found: boolean } {
  let moved = false;
  let found = false;
  if (compact) {
    for (const index of heights.keys()) {
      if (index < compact.start || index >= compact.end) moved = heights.delete(index) || moved;
    }
  }
  const nodes = el.querySelectorAll<HTMLElement>("[data-index]");
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes.item(index);
    const i = Number(node.dataset.index);
    if (!Number.isInteger(i) || i < 0 || i >= count) continue;
    found = true;
    if (compact && (i < compact.start || i >= compact.end)) continue;
    const h = node.offsetHeight;
    if (h <= 0 && !node.hasAttribute("data-folded-row")) continue;
    const was = heights.get(i);
    if (was === undefined || Math.abs(was - h) >= 1) {
      heights.set(i, h);
      frozen.delete(i);
      moved = true;
    }
  }
  return { moved, found };
}

/** A drawn row: the letters it stands for, its slot, and where it stood in the scroller's content. */
interface DrawnRow {
  ids: readonly string[];
  index: number;
  top: number;
  height: number;
}

function drawnRows(el: HTMLElement, topOf: (index: number) => number, heightOf: (index: number) => number) {
  const rows: DrawnRow[] = [];
  for (const node of el.querySelectorAll<HTMLElement>("[data-index]")) {
    const named = node.dataset.id ? node : node.querySelector<HTMLElement>("[data-id]");
    const id = named?.dataset.id;
    if (!id) continue;
    const index = Number(node.dataset.index);
    const ids = named.dataset.ids?.split(" ") ?? [id];
    rows.push({ ids, index, top: topOf(index), height: heightOf(index) });
  }
  return rows;
}

/**
 * WHAT IS BEING READ STANDS STILL when rows come or go above it: how far the scroller has to follow. The first row
 * in view that kept its place among the others is held; a row in view that left was put away, and those under it
 * rise into its place. 0 at the list's top, where arrivals show themselves, and where the list became another one
 * (a filter): then too few of its rows are left to hold on to. `seek`: the held row stands at that slot now, further
 * than the slice drawn reaches; `slotOf` is what the list knows of a letter that is not drawn.
 */
export function followRows(
  was: readonly DrawnRow[],
  now: readonly DrawnRow[],
  edge: number,
  slotOf: (id: string) => number = () => -1,
): number | { seek: number } {
  if (!was.some((row) => row.top < edge)) return 0;
  const drawn = new Map(now.flatMap((row) => row.ids.map((id) => [id, row] as const)));
  /* ONE PASS REMEMBERS EACH ANSWER: a letter's slot is asked of the list once, however many rows
     name it and however often the pass looks; a letter the list does not hold is remembered as
     gone and not asked again. */
  const asked = new Map<string, number>();
  const find = (row: DrawnRow) => {
    const at = row.ids.map((id) => drawn.get(id)).find((it) => it !== undefined);
    if (at !== undefined) return { row, slot: at.index, top: at.top };
    let slot: number | undefined;
    for (const id of row.ids) {
      if (!asked.has(id)) asked.set(id, slotOf(id));
      const answer = asked.get(id)!;
      if (answer >= 0) {
        slot = answer;
        break;
      }
    }
    return { row, slot, top: undefined };
  };
  const inView = was.filter((row) => row.top + row.height > edge).map(find);
  const moved = ({ row, slot }: (typeof inView)[number]) => (slot === undefined ? NaN : slot - row.index);
  /* A row that moved alone is no hold: its neighbour under it moved another way. */
  const first = inView.findIndex((it, i) => {
    const next = inView.slice(i + 1).find(({ slot }) => slot !== undefined);
    return it.slot !== undefined && (next === undefined || moved(next) === moved(it));
  });
  const held = inView[first];
  if (held?.slot === undefined) return 0;
  const left = inView
    .slice(0, first)
    .filter(({ slot }) => slot === undefined || slot > held.slot!)
    .reduce((sum, { row }) => sum + row.height, 0);
  if (moved(held) === 0 && left === 0) return 0;
  /* IS THIS STILL THIS LIST? At least half of its rows stand among the letters it holds. The
     counting starts from what the rows under the edge already found, and the looking stops as soon
     as half of the rows are found, or as soon as half can no longer be reached. */
  let reach = inView.filter((it) => it.slot !== undefined).length;
  const above = was.filter((row) => row.top + row.height <= edge);
  /* A lone row under the edge moving up: if the nearest surviving row above now stands under it,
     the conversation passed its neighbour — the scroller stays at the foot. */
  if (moved(held) < 0 && reach === 1) {
    for (let k = above.length - 1; k >= 0; k -= 1) {
      const prev = find(above[k]!);
      if (prev.slot !== undefined && prev.slot > held.slot!) return 0;
      if (prev.slot !== undefined) break;
    }
  }
  for (let k = 0; k < above.length; k += 1) {
    if (reach * 2 >= was.length || (reach + above.length - k) * 2 < was.length) break;
    if (find(above[k]!).slot !== undefined) reach += 1;
  }
  if (reach * 2 < was.length) return 0;
  return held.top === undefined ? { seek: held.slot } : held.top - held.row.top + left;
}

interface DrawnView {
  rows: readonly DrawnRow[];
  /** The height a row nobody has measured is reserved at. */
  mean: number;
  slotOf?: (id: string) => number;
  /** Where the top edge stood when the held row went out of the slice's reach, and how often it was looked for. */
  owed: { edge: number; asked: number } | null;
}

/**
 * Scrolls `el` so that the held row stands where it stood, and keeps `now` as the rows drawn. `seeking`: it is
 * further than the slice reaches, so the scroller went to about its place (`away`: how many slots on), and the next
 * pass, before paint, draws it and holds it exactly. `jump`: the list goes somewhere itself, and nothing is held.
 */
function holdRow(
  el: HTMLElement,
  view: DrawnView,
  now: readonly DrawnRow[],
  jump: boolean,
  away: (slot: number) => number,
): "still" | "moved" | "seeking" {
  const top = el.scrollTop;
  const { edge, asked } = view.owed ?? { edge: top, asked: 0 };
  const follow = jump ? 0 : followRows(view.rows, now, edge, view.slotOf);
  view.owed = null;
  if (typeof follow === "object" && asked < SEEK_TRIES) {
    el.scrollTop = top + away(follow.seek) * view.mean;
    if (el.scrollTop !== top) {
      view.owed = { edge, asked: asked + 1 };
      return "seeking";
    }
  }
  view.rows = now;
  const to = edge + (typeof follow === "object" ? 0 : follow);
  if (jump || Math.abs(to - top) < 0.5) return "still";
  el.scrollTop = to;
  return "moved";
}

/**
 * A list whose items carry no `data-index` renders whole up to this: the window could price its
 * rows only at one measured height, and rows of mixed height then drift past the reader — the
 * 0.19.2 defect. Above it such a list windows anyway; an unbounded render is worse.
 */
export const FULL_RANGE_MAX_ROWS = 500;

/**
 * A list whose items carry `data-index` is measured row by row and windows above this — a
 * switch into a pile of a few hundred rows then mounts a screenful. Which floor applies is read
 * in the first layout pass, before paint: the first render assumes the stamp, and a list that
 * turns out to stamp nothing re-renders whole before anything is drawn.
 */
export const MEASURED_FULL_RANGE_MAX_ROWS = 50;

/** The attribute on the list's top spacer, which is where slot 0 starts. */
export const WINDOW_TOP = "data-window-top";

/**
 * Where this section starts in `el`'s scroll content: its top spacer's place. 0 when the list marks no
 * spacer, or when the scroller has no box to measure (not laid out yet, or jsdom).
 */
export function listOrigin(el: HTMLElement, section = el): number {
  const top = section.querySelector<HTMLElement>(`[${WINDOW_TOP}]`);
  if (!top) return 0;
  const box = cssRect(el);
  if (box.width === 0 && box.height === 0) return 0;
  // CSS px throughout, the units of `scrollTop` (`ui-zoom.ts` in @ohmail/ui).
  return cssRect(top).top - box.top - el.clientTop + el.scrollTop;
}

/**
 * KEEP A MOUNTED ROW WHOLLY ON SCREEN, MOVING THE LIST AS LITTLE AS IT CAN — the list cursor's
 * rule after every move key. Only this scroller moves (`scrollIntoView` walks every ancestor),
 * and a sticky child pinned at its top (the standing notice) is not screen a row can stand
 * under. A row taller than the list shows its top.
 */
export function revealInScroller(scroller: HTMLElement, row: HTMLElement): void {
  // The list's own scroll is in CSS px, so its half reads CSS px (`ui-zoom.ts` in @ohmail/ui).
  const box = cssRect(scroller);
  let top = box.top + scroller.clientTop;
  const bottom = top + scroller.clientHeight;
  for (const child of Array.from(scroller.children)) {
    if (child === row || child.contains(row)) continue;
    if (getComputedStyle(child).position !== "sticky") continue;
    const at = cssRect(child);
    if (at.height > 0 && at.top <= top + 1) top = Math.max(top, at.bottom);
  }
  const r = cssRect(row);
  // Rounded outward: the browser snaps `scrollTop` to a device pixel and a fraction short clips.
  if (r.top < top) scroller.scrollTop = Math.floor(scroller.scrollTop - (top - r.top));
  else if (r.bottom > bottom)
    scroller.scrollTop = Math.ceil(scroller.scrollTop + Math.min(r.bottom - bottom, r.top - top));
  /* A SHORT VIEWPORT SCROLLS THE PAGE TOO (app.css, 200 % zoom): the list's box can run past the
     window, so the row is then kept inside the window the same minimal way. The ROOT scroller
     answers in viewport px under a stamped zoom (measured), so this half stays in viewport px. */
  const page = scroller.ownerDocument.scrollingElement;
  const tall = scroller.ownerDocument.defaultView?.innerHeight ?? 0;
  if (!page || tall <= 0) return;
  const s = row.getBoundingClientRect();
  if (s.top < 0) page.scrollTop = Math.floor(page.scrollTop + s.top);
  else if (s.bottom > tall) page.scrollTop = Math.ceil(page.scrollTop + Math.min(s.bottom - tall, s.top));
}

export interface ListWindow {
  /** First index to render, inclusive. */
  start: number;
  /** Last index to render, exclusive. */
  end: number;
  /** Pixels to reserve above the rendered slice. */
  padTop: number;
  /** Pixels to reserve below it. */
  padBottom: number;
  /** The height in force for an unmeasured row — the mean of what has been measured. */
  rowHeight: number;
  /** Where slot 0 starts in the scroller's content — the top spacer's place. */
  origin: number;
  /** Where index `i` starts, in scroller pixels: the origin plus the measured heights above it. */
  offsetOf: (index: number) => number;
  /** Bring a global slot into the measured range and put it at the top of the viewport. */
  scrollTo: (index: number) => void;
  /**
   * The slots the viewport shows, plus the overscan — whether or not the list renders whole. A
   * list that fetches its rows asks for these, never for every slot a short list mounts.
   */
  visibleStart: number;
  visibleEnd: number;
  /** Back to the top before paint, the window with it: where a fresh mount opens (`visit.ts`). */
  toTop: () => void;
}

export interface UseListWindowOptions {
  /** The element that scrolls — `ListPane`'s own, via its `scrollerRef` prop. */
  scrollerRef: RefObject<HTMLElement | null>;
  /** Measure only this section when several independent lists share a scroller. */
  sectionRef?: RefObject<HTMLElement | null>;
  /** How many items the list holds in total — rows, and any group header given its own index. */
  count: number;
  /** First-frame row height, before one has been measured. */
  estimate?: number;
  overscan?: number;
  /** A buffered list refreshes after this many slots, while its overscan still covers the viewport. */
  scrollStep?: number;
  /** Maximum pixel height for an unbounded store list. The active range still draws at actual height. */
  maxScrollHeight?: number;
  /** A changed list cursor must be mounted even when it jumps past the current slice. */
  cursor?: { readonly id: string; readonly index: number };
  /**
   * Rows placed ABOVE every index so far, counted up — History's arrivals. A move of `d` moves
   * every measured index down by `d` with its row, and holds the row under the top edge while
   * the top edge is inside the rows; above them, the chrome is read and the new rows show on top.
   */
  inserted?: number;
  /**
   * The slot a letter stands at, -1 for one the list does not hold. With it the row being read is held through more
   * arrivals than the slice drawn covers.
   */
  slotOf?: (id: string) => number;
  /**
   * WHICH LIST THIS IS — the place, the filter, the sort, the words searched: whatever makes the rows another list.
   * When it changes, the held view and any seek still owed for the row being read are dropped, and nothing of the
   * last list is held into this one. Letters that come or go by themselves — an arrival, a letter put away — keep
   * holding as they always have.
   */
  listKey?: string;
}

/**
 * The window for a scroller holding `count` items of any heights.
 *
 * Recomputes on scroll (once per animation frame), on resize, whenever `count` changes, and
 * whenever a measured height moves — a preview line arriving grows its row and the sums follow.
 */
export function useListWindow({
  scrollerRef,
  sectionRef,
  count,
  estimate = ESTIMATED_ROW_PX,
  overscan = OVERSCAN_ROWS,
  scrollStep = 0,
  maxScrollHeight,
  cursor,
  inserted = 0,
  slotOf,
  listKey,
}: UseListWindowOptions): ListWindow {
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(0);
  const [measured, setMeasured] = useState(0);
  const bounded = maxScrollHeight !== undefined;
  const [range, setRange] = useState<MeasuredRange>({ center: 0 });
  const appliedRange = useRef(range);
  const target = range === appliedRange.current ? undefined : range.target;
  /** index → the height that index was last drawn at. Never cleared: a row keeps its size. */
  const heights = useRef<Map<number, number>>(new Map());
  /**
   * index → the estimate an undrawn index was reserved at once it stood above the slice. Read
   * before the mean and replaced only by a measurement, so the rows the reader scrolled past keep
   * the price the spacer already paid for them.
   */
  const frozen = useRef<Map<number, number>>(new Map());
  /** Every unmeasured index below this has a frozen estimate; the freezing pass resumes here. */
  const frozenUpTo = useRef(0);
  /**
   * The item under the top edge at the last commit, where the DOM had it (from slot 0), at which
   * count and origin, and whether the top edge was inside the rows rather than above them.
   */
  const anchor = useRef<{
    index: number;
    offset: number;
    count: number;
    origin: number;
    inRows: boolean;
  } | null>(null);
  /**
   * Where slot 0 started at the last commit — {@link listOrigin}. State, so a move re-derives the
   * slice; and a ref, so an effect holding an older render's `offsetOf` still scrolls to the place.
   */
  const [origin, setOrigin] = useState(0);
  const originAt = useRef(0);
  /** Bumped when a measurement moves, which is what makes the sums below recompute. */
  const [samples, setSamples] = useState(0);
  /** Did the first layout pass find `data-index` items? `null` until a pass has drawn some. */
  const [stamped, setStamped] = useState<boolean | null>(null);
  /** The rows as the last layout pass drew them, by the letters they stand for ({@link followRows}). */
  const view = useRef<DrawnView>({ rows: [], mean: estimate, owed: null });
  /** The list key as the last layout pass saw it: a change tells the window it is another list now. */
  const listKeyAt = useRef(listKey);
  /** `inserted` as the last layout pass applied it. */
  const insertedAt = useRef(inserted);

  const drawAt = useRef<(top: number) => void>(setScrollTop);
  const sample = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    setViewport(el.clientHeight);
  }, [scrollerRef]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    sample();

    // Let native scrolling use the already drawn overscan before a buffered list supplies another slice.
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (bounded || scrollStep > 0) drawAt.current(el.scrollTop);
        else sample();
      });
    };
    const resize =
      (bounded || scrollStep > 0) && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(sample)
        : null;
    resize?.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", sample);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      resize?.disconnect();
      el.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", sample);
    };
  }, [scrollerRef, sample, scrollStep, bounded]);

  /**
   * THE HEIGHT OF A ROW NOBODY HAS DRAWN AND NOBODY HAS SCROLLED PAST. The mean of the
   * measurements, so a list of two- and three-line rows reserves the average of the two rather
   * than the first one's height for all of them; an index above the slice keeps its `frozen`
   * price instead. A caller that stamps no `data-index` measures nothing and falls back to the
   * one row this hook reads itself, which is what every equal-height list did before the cache.
   */
  const mean = useMemo(() => {
    let sum = 0;
    let n = 0;
    for (const h of heights.current.values()) {
      if (h === 0) continue;
      sum += h;
      n += 1;
    }
    if (n > 0) return sum / n;
    return measured > 0 ? measured : estimate;
    // `samples` is the signal that the map behind this changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [samples, measured, estimate]);

  /** Where a slot starts, omitting the chrome above the list. */
  const { compact, position } = useMemo(() => {
    if (maxScrollHeight !== undefined) {
      const compact = measuredOffsets(
        count,
        range.center,
        mean,
        Math.max(0, maxScrollHeight - origin),
        heights.current,
      );
      return { compact, position: compact.at };
    }
    const p = new Float64Array(count + 1);
    for (let i = 0; i < count; i += 1) {
      p[i + 1] = p[i]! + (heights.current.get(i) ?? frozen.current.get(i) ?? mean);
    }
    return { compact: null, position: (index: number): number => p[index] ?? 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, maxScrollHeight, mean, origin, range.center, samples]);

  const offsetOf = useCallback(
    (index: number): number => originAt.current + position(Math.max(0, Math.min(count, index))),
    [position, count],
  );

  const scrollTo = useCallback(
    (i: number): void => {
      const el = scrollerRef.current;
      if (!el) return;
      const index = Math.max(0, Math.min(count - 1, i));
      anchor.current = null;
      if (compact && Math.abs(index - range.center) > MEASURED_RADIUS / 2) {
        setRange({ center: index, target: { index, within: 0 } });
        return;
      }
      el.scrollTop = offsetOf(index);
      setScrollTop(el.scrollTop);
    },
    [compact, count, offsetOf, range.center, scrollerRef],
  );

  const toTop = useCallback(() => {
    const el = scrollerRef.current;
    anchor.current = null;
    if (el && el.scrollTop !== 0) el.scrollTop = 0;
    setScrollTop(0);
    if (bounded) setRange({ center: 0 });
  }, [bounded, scrollerRef]);

  const height = viewport > 0 ? viewport : FALLBACK_VIEWPORT_PX;
  /** The first index whose bottom edge lies below `px`. */
  const indexAt = (px: number): number => {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (position(mid + 1) <= px) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  // The floor only avoids extra work while layout is unknown. Once measured, even
  // a short list can extend several screens beyond a small viewport.
  // While the stamp is still unknown, a section floors at the fallback first slice: the rows
  // above it are the ones the window drops the moment the viewport arrives.
  const floor =
    sectionRef && stamped === null && estimate > 0
      ? Math.min(MEASURED_FULL_RANGE_MAX_ROWS, Math.floor(FALLBACK_VIEWPORT_PX / estimate) + 1 + overscan)
      : MEASURED_FULL_RANGE_MAX_ROWS;
  const windowed = (stamped && viewport > 0) || count > (stamped === false ? FULL_RANGE_MAX_ROWS : floor);
  // Measuring folded tail slots can shorten the list before the browser reports its clamped scroll position.
  const rowsEnd = position(count);
  const lastStart = rowsEnd === position(count - 1) ? Math.max(0, rowsEnd - height) : Infinity;
  /** The top edge in slot pixels: negative while the chrome above the rows is on screen. */
  const edgeAt = (top: number) => Math.min(top - origin, lastStart);
  const rel = target
    ? Math.min(
        target.bottom ? Infinity : position(target.index) + target.within,
        Math.max(0, rowsEnd - height),
      )
    : edgeAt(scrollTop);
  const visibleStart = Math.max(0, Math.min(count, indexAt(rel) - overscan));
  const visibleEnd = Math.min(count, indexAt(rel + height) + 1 + overscan);
  // At the foot, keep the unused lookahead above the viewport. Dropping a row
  // there can clamp the scroll before its spacer grows, covering the cursor.
  const lastWindow = Math.max(0, indexAt(rowsEnd - height) - 2 * overscan);
  const start = windowed ? Math.min(visibleStart, lastWindow) : 0;
  const end = windowed ? visibleEnd : count;
  const padTop = windowed ? position(start) : 0;

  useLayoutEffect(() => {
    if (compact) {
      drawAt.current = (top) => {
        const el = scrollerRef.current;
        if (!el) return;
        const edge = edgeAt(top);
        const maxTop = el.scrollHeight - el.clientHeight;
        const bottom = maxTop > 0 && top > 0 && top >= maxTop - 1;
        const index = bottom ? Math.max(0, count - 1) : Math.min(indexAt(edge), Math.max(0, count - 1));
        if (Math.abs(index - range.center) > MEASURED_RADIUS / 2) {
          const scale = index < compact.start || index >= compact.end ? compact.scale : 1;
          const within = scale > 0 ? Math.max(0, edge - position(index)) / scale : 0;
          anchor.current = null;
          setRange({ center: index, target: { index, within, bottom } });
        } else {
          setScrollTop(top);
        }
      };
      return;
    }
    if (scrollStep <= 0) return;
    const first = indexAt(rel);
    const last = indexAt(rel + height);
    const step = Math.min(scrollStep, Math.max(1, overscan));
    drawAt.current = (top) => {
      const edge = edgeAt(top);
      const moved = Math.max(Math.abs(indexAt(edge) - first), Math.abs(indexAt(edge + height) - last));
      if (moved >= step || edge > 0 !== rel > 0) setScrollTop(top);
    };
  });

  useLayoutEffect(() => {
    /* ANOTHER LIST: a changed filter, sort or search. What the last pass drew is not this list's
       rows, so nothing of it is held: the held view goes, and any seek still owed for the letter
       being read. Letters that came or went by themselves keep holding, as they always have. */
    if (listKeyAt.current !== listKey) {
      listKeyAt.current = listKey;
      view.current.rows = [];
      view.current.owed = null;
    }
    view.current.slotOf = slotOf;
    view.current.mean = mean;
  });

  /**
   * MEASURE WHAT IS ON SCREEN, BY INDEX. `useLayoutEffect` so corrected spacers are in place
   * before paint. Keying on the item's own `data-index` is what breaks the cycle the single
   * measurement had: a height read here can never depend on the `start` it feeds, so two rows
   * differing by a pixel cannot make it oscillate (that was "Maximum update depth exceeded" and
   * Next's error page, reported live from Receipts). A row that grows later is re-measured on
   * the next pass and the sums follow it.
   */
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    /* A LIST DRAWN WHOLE shows nothing the sums, the floor's stamp or the origin decide (no spacer,
       no slice), so what this pass learns re-renders it after paint, not inside the commit that
       mounted it. A window re-prices its slice before paint, as it always has. */
    const settle = (update: () => void): void => {
      if (windowed) update();
      else startTransition(update);
    };
    /* ROWS ARRIVED ABOVE EVERY INDEX. Heights and frozen prices move down with their rows, the
       new rows are frozen at the mean, and `scrollTop` moves by exactly that price while the top
       edge is inside the rows. The re-render this asks for is laid out before paint. */
    const d = inserted - insertedAt.current;
    insertedAt.current = inserted;
    if (d > 0) {
      const down = (m: Map<number, number>) => new Map([...m].map(([i, h]): [number, number] => [i + d, h]));
      heights.current = down(heights.current);
      const a = anchor.current;
      if (bounded) {
        anchor.current = null;
        if (a?.inRows) {
          const index = Math.min(a.index + d, count - 1);
          const within = el.scrollTop - a.origin - a.offset;
          setRange({ center: Math.max(0, index), target: { index: Math.max(0, index), within } });
        }
        setSamples((n) => n + 1);
        return;
      }
      frozen.current = down(frozen.current);
      for (let i = 0; i < d; i += 1) frozen.current.set(i, mean);
      frozenUpTo.current += d;
      if (a?.inRows) {
        el.scrollTop += d * mean;
        anchor.current = { ...a, index: a.index + d, offset: a.offset + d * mean, count };
      } else {
        anchor.current = null;
      }
      setScrollTop(el.scrollTop);
      setSamples((n) => n + 1);
      return;
    }
    const section = sectionRef?.current ?? el;
    if (target) {
      appliedRange.current = range;
      el.scrollTop = target.bottom ? el.scrollHeight - el.clientHeight : listOrigin(el, section) + rel;
      setScrollTop(el.scrollTop);
    }
    const { moved, found } = measureRows(section, count, heights.current, frozen.current, compact);
    if (moved) settle(() => setSamples((n) => n + 1));
    /* THE FLOOR, decided once and before paint: a list that drew items and stamped none is priced
       at one height, so it goes back to rendering whole below FULL_RANGE_MAX_ROWS. */
    if (stamped === null && count > 0) settle(() => setStamped(found));
    /* ONE ANCHOR. A measured list is anchored below (`scrollTop` follows the item under the top
       edge); the browser's own scroll anchoring on top of it corrects the same move twice — a
       row growing above the viewport moved the rows on screen by its growth, the other way. */
    if (found && el.style.overflowAnchor !== "none") el.style.overflowAnchor = "none";
    /* WHERE SLOT 0 IS — the top spacer's place, which moves with whatever stands above it. */
    const o = listOrigin(el, section);
    originAt.current = o;
    if (Math.abs(o - origin) >= 0.5) settle(() => setOrigin(o));

    if (heights.current.size === 0) {
      /* The pre-cache fallback, for a list that stamps no index: one row's height, taken only at
         the top where the leading row's identity does not depend on the height it produces. */
      const row = section.querySelector<HTMLElement>(".row");
      const rh = row?.offsetHeight ?? 0;
      if (rh > 0 && Math.abs(rh - measured) >= 1 && (measured === 0 || start === 0))
        settle(() => setMeasured(rh));
      return;
    }

    /* FREEZE what this commit reserved above the slice: the same `mean` the prefix priced it at,
       so the sums do not move, and the next mean cannot reach these indices. */
    if (!bounded) {
      for (let i = frozenUpTo.current; i < start; i += 1) {
        if (!heights.current.has(i) && !frozen.current.has(i)) frozen.current.set(i, mean);
      }
      if (start > frozenUpTo.current) frozenUpTo.current = start;
    }

    /* COMPENSATE. Where the DOM has item `i` of the slice: the spacer, then the drawn heights
       before it — measured this commit, so this is the true position, not the render's prefix.
       If the item that was under the top edge moved, `scrollTop` follows it by the same delta,
       and the slice is re-derived from the moved position in the same synchronous re-render. */
    const priced = (i: number): number => heights.current.get(i) ?? frozen.current.get(i) ?? mean;
    const drawnOffset = (i: number): number => {
      let y = padTop;
      for (let j = start; j < i; j += 1) y += priced(j);
      return y;
    };
    /* While the top edge was inside the rows, the item under it is held through a move of the
       origin too; above them, the chrome is what is being read and the rows follow it. */
    const rows = bounded ? [] : drawnRows(section, (i) => o + drawnOffset(i), priced);
    const held = holdRow(el, view.current, rows, !!target, (slot) => slot - indexAt(edgeAt(el.scrollTop)));
    if (held !== "still") {
      anchor.current = null;
      setScrollTop(el.scrollTop);
    }
    if (held === "seeking") return;
    const a = anchor.current;
    if (a && a.count === count && a.index >= start && a.index < end) {
      const delta = drawnOffset(a.index) - a.offset + (a.inRows ? o - a.origin : 0);
      if (Math.abs(delta) >= 0.5) {
        el.scrollTop += delta;
        setScrollTop(el.scrollTop);
      }
    }
    const edge = el.scrollTop - o;
    let idx = start;
    let off = padTop;
    while (idx + 1 < end && off + priced(idx) <= edge) {
      off += priced(idx);
      idx += 1;
    }
    anchor.current =
      sectionRef && (edge < 0 || edge >= rowsEnd)
        ? null
        : { index: idx, offset: off, count, origin: o, inRows: edge > 0 };
  });

  const cursorId = cursor?.id;
  const cursorIndex = cursor?.index ?? -1;
  const lastCursor = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (lastCursor.current === cursorId) return;
    lastCursor.current = cursorId;
    const el = scrollerRef.current;
    if (el === null || cursorIndex < 0 || (cursorIndex >= start && cursorIndex < end)) return;
    scrollTo(cursorIndex);
  }, [cursorId, cursorIndex, start, end, scrollTo, scrollerRef]);

  if (!windowed) {
    return {
      start: 0,
      end: count,
      padTop: 0,
      padBottom: 0,
      rowHeight: mean,
      origin,
      offsetOf,
      scrollTo,
      visibleStart,
      visibleEnd,
      toTop,
    };
  }

  return {
    start,
    end,
    padTop,
    padBottom: Math.max(0, rowsEnd - position(end)),
    rowHeight: mean,
    origin,
    offsetOf,
    scrollTo,
    visibleStart,
    visibleEnd,
    toTop,
  };
}
