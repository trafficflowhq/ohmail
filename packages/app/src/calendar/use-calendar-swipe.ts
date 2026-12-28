import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

/** Date surfaces take a horizontal swipe while leaving vertical scrolling to their sheet. */
export function useCalendarSwipe(step?: (direction: -1 | 1) => void, fold?: (folded: boolean) => void) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null);
  const consumed = useRef(false);
  /** Take the start of the tracked swipe; a different pointer leaves it alone. */
  const takeStart = (event?: PointerEvent<HTMLElement>) => {
    if (event && start.current && event.pointerId !== start.current.id) return null;
    const began = start.current;
    start.current = null;
    return began;
  };
  /** A second finger means a pinch, not a swipe: drop the tracked start of this gesture. */
  const cancelSecondTouch = useCallback((event: { pointerType: string; isPrimary: boolean }) => {
    if (event.pointerType !== "touch" || event.isPrimary) return false;
    start.current = null;
    return true;
  }, []);
  const guard = useRef<(() => void) | null>(null);
  const enabled = Boolean(step);
  useEffect(() => {
    if (!enabled) return;
    // A pinch may straddle the grid and a sibling button, so the whole document watches for it.
    return () => {
      if (guard.current) guard.current();
      guard.current = null;
      start.current = null;
    };
  }, [enabled]);
  if (!step) return undefined;
  return {
    "data-calendar-swipe": "",
    onPointerDown(event: PointerEvent<HTMLElement>) {
      consumed.current = false;
      if (!guard.current && event.target instanceof Element) {
        const doc = event.target.ownerDocument;
        const win = doc.defaultView;
        const listener = (native: Event) => {
          // The document hands a plain Event; a real pointerdown always carries the two fields we read.
          cancelSecondTouch(native as Event & { pointerType: string; isPrimary: boolean });
        };
        // Losing focus mid-gesture means the touch no longer belongs to us: drop the tracked start.
        const loseFocus = () => {
          start.current = null;
        };
        doc.addEventListener("pointerdown", listener, true);
        win?.addEventListener("blur", loseFocus);
        guard.current = () => {
          doc.removeEventListener("pointerdown", listener, true);
          win?.removeEventListener("blur", loseFocus);
        };
      }
      if (cancelSecondTouch(event)) return;
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      start.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    },
    onPointerCancel(event?: PointerEvent<HTMLElement>) {
      takeStart(event);
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      const began = takeStart(event);
      if (!began || (event.target instanceof Element && event.target.closest("[data-cal-range-held]")))
        return;
      const x = event.clientX - began.x;
      const y = event.clientY - began.y;
      if (Math.abs(x) >= 40 && Math.abs(x) > Math.abs(y)) {
        consumed.current = true;
        step(x < 0 ? 1 : -1);
      } else if (fold && Math.abs(y) >= 24 && Math.abs(y) > Math.abs(x)) {
        consumed.current = true;
        fold(y < 0);
      }
    },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (!consumed.current || event.detail === 0) return;
      consumed.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
