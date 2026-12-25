/**
 * THE PRESS THAT OPENED AN EVENT FROM OUTSIDE THE CALENDAR may be the first of two: the second
 * click of a double click lands on the Calendar that has just appeared under the pointer, on its
 * backdrop or its canvas, and would close the event it opened. A repeated click that soon after is
 * taken for the rest of that press; a Close button or Escape always closes.
 */
import { useRef } from "react";
import { isCalendarPlace } from "./product.js";
import type { Route } from "./contract.js";

/** How long after an event is opened from outside the Calendar a close is taken for the rest of the press that opened it. */
export const ARRIVAL_PRESS_MS = 400;

export function useArrivalPress() {
  const at = useRef<number | null>(null);
  return useRef({
    /** A move from `from` to `to`: an event opened in the Calendar from another place starts the window. */
    moved(from: Pick<Route, "place">, to: Pick<Route, "place" | "open">) {
      at.current =
        to.open !== null && isCalendarPlace(to.place) && !isCalendarPlace(from.place) ? Date.now() : null;
    },
    /** Is a close now still part of the press that opened the event? */
    pressing() {
      if (at.current === null) return false;
      const elapsed = Date.now() - at.current;
      /* A clock that moved back, or a window past, disarms the press for good. */
      if (elapsed < 0 || elapsed >= ARRIVAL_PRESS_MS) {
        at.current = null;
        return false;
      }
      return true;
    },
  }).current;
}
