import { useLayoutEffect, useRef } from "react";
import {
  releasesReaderPosition,
  scrollProgrammatically,
} from "@ohmail/app-logic/session/programmatic-scroll";
import { keepsPositionKey } from "../keys/modifier-keys.js";
/** A cleared filter returns to the original scroll position, even while the body loads. */
export function useFilterPosition(scroller: HTMLElement | null, top: number | undefined) {
  const applied = useRef(false);
  useLayoutEffect(() => {
    if (!scroller || applied.current || top === undefined) return;
    // The letter's body can arrive after its sheet. Stop as soon as the offset fits or the person moves.
    let disposed = false;
    // A replaced sheet only detaches: the pending offset belongs to the sheet that follows, not this end.
    const dispose = () => {
      disposed = true;
      observer?.disconnect();
      for (const event of gestures) scroller.removeEventListener(event, stop);
      scroller.removeEventListener("keydown", onKey);
    };
    const stop = (event?: Event) => {
      if (disposed) return;
      if (event && !releasesReaderPosition(event)) return;
      applied.current = true;
      dispose();
    };
    const restore = () => {
      if (disposed) return;
      scrollProgrammatically(scroller, top);
      if (Math.abs(scroller.scrollTop - top) < 1) stop();
    };
    const gestures = ["wheel", "touchstart", "pointerdown"];
    // A lone modifier or lock key, and a zoom chord, are not a move away from the letter.
    const onKey = (event: KeyboardEvent) => {
      if (keepsPositionKey(event)) return;
      stop(event);
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);
    // The heading and the letter run are direct children: the heading can grow after the pane settled.
    for (const child of scroller.children) observer?.observe(child);
    // The pane itself may grow: a saved offset that clamped before can fit again.
    observer?.observe(scroller);
    for (const event of gestures) scroller.addEventListener(event, stop, { passive: true });
    scroller.addEventListener("keydown", onKey, { passive: true });
    restore();
    return dispose;
  }, [top, scroller]);
}
