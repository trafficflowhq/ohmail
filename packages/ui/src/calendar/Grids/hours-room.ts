import { useLayoutEffect, type RefObject } from "react";

/** What stands between an hour and the sheet's edge, or the hours of a second time zone, at the least. */
const EDGE = 2;

/**
 * THE HOURS' COLUMN IS AS WIDE AS ITS WORDS. A phone's larger text makes the hours wider than the column the tokens
 * give them, and no length can ask for it: the first hours ran out of the sheet, and those of two time zones into each
 * other. Where a label needs more, the whole grid takes that width, its heads and the all-day lane with it.
 */
export function useHoursRoom(
  axis: RefObject<HTMLDivElement | null>,
  twoZones: boolean,
  withNow: boolean,
): void {
  useLayoutEffect(() => {
    const column = axis.current;
    const grid = column?.closest<HTMLElement>(".oh-tg");
    if (!column || !grid || typeof ResizeObserver !== "function") return;
    const all = (which: string) => [...column.querySelectorAll<HTMLElement>(which)];
    const watch = new ResizeObserver(() => {
      grid.style.removeProperty("--oh-tg-gutter");
      const width = column.offsetWidth;
      const own = Math.max(...all(".oh-tg-hr:not([data-second])").map((label) => width - label.offsetLeft));
      if (!twoZones) {
        if (own + EDGE > width) grid.style.setProperty("--oh-tg-gutter", `${own + EDGE}px`);
        return;
      }
      const second = all(".oh-tg-hr[data-second]");
      const from = Math.min(...second.map((label) => label.offsetLeft));
      const to = Math.max(...second.map((label) => label.offsetLeft + label.offsetWidth));
      if (from >= EDGE && width - own >= to + EDGE) return;
      // Each zone's hours end at the end of their half: the wider of the two sets both.
      grid.style.setProperty("--oh-tg-gutter", `${2 * (Math.max(own, width / 2 - from) + EDGE)}px`);
    });
    // Every one of them: an hour leaves where the current time comes near it.
    for (const label of all(".oh-tg-hr")) watch.observe(label);
    return () => {
      watch.disconnect();
      grid.style.removeProperty("--oh-tg-gutter");
    };
    // The current time is the widest of them: it is asked again when that comes or goes.
  }, [axis, twoZones, withNow]);
}
