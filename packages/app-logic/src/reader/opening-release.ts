/**
 * The opening's release: the anchor that holds the open letter in place stands down at the person's own gesture —
 * a scroll key or Tab, a hand scroll or touch, a press or a wheel outside the column — or after the ceiling.
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { isTypingTarget } from "../keys/keymap.js";
import { SCROLL_KEYS } from "../keys/scroll-keys.js";
import { releasesReaderPosition } from "../session/programmatic-scroll.js";

/** What may be a person's intent, heard first (capture) on the column's own window. */
const HANDOVER = ["wheel", "touchmove", "keydown", "pointerdown"] as const;

/** The opening gives way to the visible letter after a gesture or the ceiling. */
export function useAnchorRelease(
  scroller: HTMLElement | null,
  anchored: { current: boolean },
  requested: boolean,
  pin: { current: string | null },
  initialId: string | undefined,
  measure: () => void,
  landingTop: { current: number | null },
  release: () => void,
  ceiling: number,
): void {
  const prior = useRef(requested);
  useLayoutEffect(() => {
    if (prior.current === requested) return;
    prior.current = anchored.current = requested;
    if (requested) {
      pin.current = initialId ?? null;
      landingTop.current = null;
      measure();
    }
  }, [requested, anchored, pin, initialId, measure, landingTop]);
  useEffect(() => {
    const win = scroller?.ownerDocument.defaultView;
    if (!win || !requested || (!anchored.current && landingTop.current === null)) return;
    const timer = win.setTimeout(() => (anchored.current = false), ceiling);
    const handover = (event: Event): void => {
      if (event.type === "keydown") {
        const key = (event as KeyboardEvent).key;
        // A key typed into a field, the space and the arrows included, scrolls nothing: the open stays held.
        if (key === "Tab" || (SCROLL_KEYS.has(key) && !isTypingTarget(event.target))) release();
        return;
      }
      if (!releasesReaderPosition(event)) return;
      const own = !scroller || event.composedPath().includes(scroller);
      if (own || !(event.target instanceof win.Element)) release();
    };
    for (const ev of HANDOVER) win.addEventListener(ev, handover, true);
    return () => {
      win.clearTimeout(timer);
      for (const ev of HANDOVER) win.removeEventListener(ev, handover, true);
    };
  }, [scroller, anchored, requested, landingTop, release, ceiling]);
}
