/**
 * WHAT A DAY'S HOURS SAY BESIDE THE EVENTS: what lies out of sight above and below the hours in view, and, for the
 * day alone, the free stretch between two events an hour or more apart.
 */
import type { GridItem, Segment } from "./place.js";

export interface OutOfSight<T extends GridItem = GridItem> {
  /** Wholly above the view, the nearest first. */
  readonly above: readonly Segment<T>[];
  /** Wholly below it, the nearest first. */
  readonly below: readonly Segment<T>[];
}

/**
 * What of one day's segments lies wholly outside the minutes in view (`from` to `to`). An event is reckoned as tall
 * as it is drawn: no shorter than `shortest` minutes. `cover`: the minutes a line that names them covers at its edge.
 * The line stands only once something is out of sight without it, and then what it hides is named with the rest.
 */
export function outOfSight<T extends GridItem>(
  segments: readonly Segment<T>[],
  view: { from: number; to: number },
  shortest: number,
  cover = 0,
): OutOfSight<T> {
  const foot = (s: Segment<T>): number => Math.max(s.to, s.from + shortest);
  const above = (from: number) => segments.filter((s) => foot(s) <= from);
  const below = (to: number) => segments.filter((s) => s.from >= to);
  return {
    above: above(above(view.from).length ? view.from + cover : view.from).sort((a, b) => foot(b) - foot(a)),
    below: below(below(view.to).length ? view.to - cover : view.to).sort((a, b) => a.from - b.from),
  };
}

/** The free stretch between two events: its middle minute, where its words stand, and how long it is. */
export interface FreeStretch {
  readonly at: number;
  readonly minutes: number;
}

const FREE_FROM = 60;

/** The free stretches of one day of an hour or more, between events (only segments with real length count to their end; a zero-length reminder cuts nothing). `elapsed` replaces a gap's wall length by the real one; `null` keeps the wall length. */
export function freeStretches(
  segments: readonly Segment[],
  elapsed?: (s: FreeStretch) => number | null,
): FreeStretch[] {
  const out: FreeStretch[] = [];
  let busyTo: number | null = null;
  for (const s of segments.filter((s) => s.to > s.from).sort((a, b) => a.from - b.from)) {
    if (busyTo !== null && s.from > busyTo) {
      const gap: FreeStretch = { at: (busyTo + s.from) / 2, minutes: s.from - busyTo };
      const minutes = elapsed?.(gap) ?? gap.minutes;
      if (minutes >= FREE_FROM) out.push({ at: gap.at, minutes });
    }
    busyTo = Math.max(busyTo ?? 0, s.to);
  }
  return out;
}

/**
 * What is out of sight on these days in this view, as a word to compare: a scroll that leaves it as it was moves nothing
 * but the scroll itself. The events of a day leave the view in one order, so their number says which they are.
 */
export function sightOf(
  days: readonly { readonly blocks: readonly Segment[] }[],
  view: { readonly from: number; readonly to: number },
  shortest: number,
  cover = 0,
): string {
  return days
    .map(({ blocks }) => {
      let [above, below, coveredAbove, coveredBelow] = [0, 0, 0, 0];
      for (const block of blocks) {
        const from = block.from;
        const foot = Math.max(block.to, from + shortest);
        if (foot <= view.from) above++;
        if (foot <= view.from + cover) coveredAbove++;
        if (from >= view.to) below++;
        if (from >= view.to - cover) coveredBelow++;
      }
      return `${above && coveredAbove}:${below && coveredBelow}`;
    })
    .join(" ");
}
