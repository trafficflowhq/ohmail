import { useLayoutEffect, useRef } from "react";
import { scrollProgrammatically } from "@ohmail/app-logic/session/programmatic-scroll";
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
    };
    const stop = () => {
      if (disposed) return;
      applied.current = true;
      dispose();
    };
    const restore = () => {
      if (disposed) return;
      scrollProgrammatically(scroller, top);
      if (Math.abs(scroller.scrollTop - top) < 1) stop();
    };
    const gestures = ["wheel", "touchstart", "pointerdown", "keydown"];
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);
    if (scroller.lastElementChild) observer?.observe(scroller.lastElementChild);
    for (const event of gestures) scroller.addEventListener(event, stop, { passive: true });
    restore();
    return dispose;
  }, [top, scroller]);
}
