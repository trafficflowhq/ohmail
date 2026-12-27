/**
 * THE CLOCK THAT TURNS AT MIDNIGHT: reads Date.now() and arms the next minute boundary, refreshing on a
 * persisted pageshow, a visibility change back to visible, and foreground wake, so a frozen or sleeping
 * tab does not leave a stale day on screen.
 */
import { useEffect, useState } from "react";
import { documentHidden } from "@ohmail/app-logic/session/document-hidden";
import type { WakeSignal } from "../host/index.js";

/** A minute: the clock the body reads now by. */
const MINUTE_MS = 60_000;

export function useNow(active = true, signal?: WakeSignal): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    let next: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      if (next !== undefined) clearTimeout(next);
      const stamp = Date.now();
      setNow(stamp);
      next = setTimeout(tick, MINUTE_MS - (stamp % MINUTE_MS));
    };
    const wake = (event: Event) => {
      const ready =
        event.type === "visibilitychange"
          ? !documentHidden()
          : event instanceof PageTransitionEvent && event.persisted;
      if (ready) tick();
    };
    if (typeof self !== "undefined") {
      self.addEventListener("pageshow", wake);
      self.addEventListener("visibilitychange", wake);
    }
    const unsubscribe = signal?.subscribe((why) => {
      if (why === "foreground") tick();
    });
    tick();
    return () => {
      if (typeof self !== "undefined") {
        self.removeEventListener("pageshow", wake);
        self.removeEventListener("visibilitychange", wake);
      }
      if (next !== undefined) clearTimeout(next);
      unsubscribe?.();
    };
  }, [active, signal]);
  return now;
}
