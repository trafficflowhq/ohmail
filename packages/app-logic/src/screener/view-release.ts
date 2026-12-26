/**
 * A pressed filter whose group emptied stays cleared: the whole queue shows again, never an empty pane, and a new
 * sender joining the emptied group does not bring the filter back on its own.
 */
import { useEffect } from "react";
import type { ScreenerFilterId } from "./filter.js";
import type { KeySegment } from "./keys.js";

/** Clear the stored filter once the queue has settled with it showing nothing. */
export function useReleasedFilter(
  segment: KeySegment,
  settled: boolean,
  filter: ScreenerFilterId | null,
  active: ScreenerFilterId | null,
  setFilter: (id: ScreenerFilterId | null) => void,
): void {
  useEffect(() => {
    if (segment === "waiting" && settled && filter !== null && active === null) setFilter(null);
  }, [segment, settled, filter, active, setFilter]);
}
