/**
 * The opening's release: the anchor that holds the open letter in place stands down at the person's own gesture —
 * Tab anywhere, a scroll key in the column, a hand scroll or touch, a press or a wheel outside it — or after the ceiling.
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
      if (!releasesReaderPosition(event)) return;
      if (event.type === "keydown") {
        const { key, target } = event as KeyboardEvent;
        // An ordinary Tab always lets the open go; other keys count only when they scroll the column
        // itself — a typing target or a pane beside it leaves the open held.
        if (key === "Tab") {
          release();
          return;
        }
        if (!SCROLL_KEYS.has(key) || isTypingTarget(target)) return;
        // Space on a button or summary belongs to the control, not to the column's scroll.
        if (
          (key === " " || key === "Spacebar") &&
          target instanceof win.Element &&
          target.matches("button,summary")
        )
          return;
      }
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
