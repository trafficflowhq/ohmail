"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { dayValueIn, firstDayAtIn } from "../reader/resurface-times.js";
import { documentHidden } from "./document-hidden.js";

/**
 * THE DAY A HOST SAYS IT IS, where it says one: the demo's frozen day (its invented letters are dated around it). Null on
 * every real host: the clock is the device's. Provided once above the panes by the mail ground.
 */
export const HandedDay = createContext<Date | null>(null);

/** The instant a dated sentence is made at: the handed day where a host says one, else now. */
export function useNowAt(): () => Date {
  const fixed = useContext(HandedDay);
  return fixed === null ? currentInstant : () => fixed;
}
const currentInstant = (): Date => new Date();

/**
 * REFRESH ON A WAKING PAGE: a tab thawed from the bfcache arrives by a persisted pageshow, and one whose
 * timers slept shows its check times expired when it becomes visible again. `refresh` runs for those
 * events; a pageshow counts only when persisted, a visibilitychange only when the page is not hidden.
 * The returned disposer takes both listeners off again.
 */
export function watchClockRestore(refresh: () => void): () => void {
  if (typeof globalThis.addEventListener !== "function") return () => {};
  const wake = (event: Event) => {
    if ((event as PageTransitionEvent).persisted === true) refresh();
  };
  const shown = () => {
    if (!documentHidden()) refresh();
  };
  globalThis.addEventListener("pageshow", wake);
  globalThis.addEventListener("visibilitychange", shown);
  return () => {
    globalThis.removeEventListener("pageshow", wake);
    globalThis.removeEventListener("visibilitychange", shown);
  };
}

/**
 * THE SHELL'S RENDERED CLOCK, AND IT MOVES.
 *
 * It was `useMemo(() => new Date(), [])`: frozen at mount, so an app left open overnight kept
 * yesterday and "Tomorrow" was minted from a day that had already passed. `fixed` is the fixture
 * world's instant — a demo whose clock moves changes under a frame — and it arms no timer at
 * all. Otherwise one timer waits for the next midnight of the reader's zone, and the value moves
 * only when the calendar DAY there differs from the one on screen: one re-render a day. `zone` is
 * that zone, told by whoever mounts the clock: this file reads no shell's own.
 */
export function useDayClock(given: Date | null, zone: string): Date {
  /* The day a host says it is (the demo's), handed above the panes, stands where the caller hands none. */
  const handed = useContext(HandedDay);
  const fixed = given ?? handed;
  const [now, setNow] = useState<Date>(() => fixed ?? new Date());
  useEffect(() => {
    if (fixed !== null) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /* The look, and the wait for the midnight ahead: the first instant of the next day, also where its 00:00 is skipped.
       Both read one instant: two could stand on either side of midnight, and the day between them would be missed. */
    const look = () => {
      clearTimeout(timer);
      const now = new Date();
      const day = dayValueIn(now.toISOString(), zone);
      setNow((prev) => (dayValueIn(prev.toISOString(), zone) === day ? prev : now));
      timer = setTimeout(look, Math.max(1, Date.parse(firstDayAtIn(now, "00:00", zone).iso) - now.getTime()));
    };
    /* A zone chosen late can already be on a new day: look once now, not at the next midnight. */
    look();
    /* A sleeping tab has its timers suspended: coming back must look at once, and aim at midnight again.
       The globals stay behind the host: listeners on the global object, the looking read shared. */
    if (typeof globalThis.addEventListener !== "function") return () => clearTimeout(timer);
    const stopRestore = watchClockRestore(look);
    globalThis.addEventListener("focus", look);
    return () => {
      clearTimeout(timer);
      stopRestore();
      globalThis.removeEventListener("focus", look);
    };
  }, [fixed, zone]);
  return fixed ?? now;
}

/** Today for a line worked out at `drawn`: the day the line stands on, turned with the reader's midnight since. */
export function useTodayFrom(drawn: Date, zone: string): Date {
  const turned = useDayClock(null, zone);
  return turned > drawn ? turned : drawn;
}
