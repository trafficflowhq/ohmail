import { useEffect, useState } from "react";
import { watchClockRestore } from "@ohmail/app-logic/session/day-clock";

/**
 * Wakes at a deadline so the reading component re-checks the clock when it falls due.
 * Pass Infinity when nothing is due: no listener or timer is set. A persisted pageshow
 * (a tab thawed from the bfcache with its timers asleep) refreshes for that event too.
 */
export function useCheckDeadline(deadline: number): void {
  const [tick, arm] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    // One increment for the timer and the restore: a timer that fired before the deadline
    // (the clock moved back) still re-arms for the remainder.
    const refresh = () => arm((n) => n + 1);
    // The cap keeps the delay inside the timer's safe range.
    const timer = setTimeout(refresh, Math.min(2147483647, Math.max(0, deadline - Date.now())));
    const stopRestore = watchClockRestore(refresh);
    return () => {
      clearTimeout(timer);
      stopRestore();
    };
  }, [deadline, tick]);
}
