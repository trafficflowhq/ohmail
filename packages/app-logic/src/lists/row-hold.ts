import { useCallback, useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { DRAG_SLOP_PX } from "./drag-slop.js";

const LONG_PRESS_MS = 450;

/** A touch hold cancels when the finger scrolls and swallows the click after it fires. */
export function useRowHold(
  holdAt: (event: PointerEvent<HTMLElement>) => (() => void) | undefined,
  fireOnRelease = false,
) {
  const holdRef = useRef<{
    pointer: number;
    x: number;
    y: number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const heldRef = useRef(false);
  const releaseAction = useRef<(() => void) | null>(null);
  const cancelHold = useCallback(() => {
    if (holdRef.current) clearTimeout(holdRef.current.timer);
    holdRef.current = null;
  }, []);
  const fireReleased = () => {
    const action = releaseAction.current;
    releaseAction.current = null;
    action?.();
  };
  const trackDrag = (e: PointerEvent<HTMLElement>) => {
    const h = holdRef.current;
    if (h && h.pointer === e.pointerId && Math.hypot(e.clientX - h.x, e.clientY - h.y) >= DRAG_SLOP_PX) {
      releaseAction.current = null;
      cancelHold();
    }
  };
  useEffect(
    () => () => {
      cancelHold();
      releaseAction.current = null;
    },
    [cancelHold],
  );

  return {
    onPointerDownCapture: (e: PointerEvent<HTMLElement>) => {
      cancelHold();
      // A fresh tap keeps its click even if the browser skipped the hold's click.
      heldRef.current = false;
      releaseAction.current = null;
      if (e.pointerType !== "touch") return;
      if (e.defaultPrevented || e.isPrimary === false) return;
      const fire = holdAt(e);
      if (!fire) return;
      holdRef.current = {
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        timer: setTimeout(() => {
          heldRef.current = true;
          if (fireOnRelease) {
            // Keep the origin: a later scroll may still turn the hold into a drag.
            releaseAction.current = fire;
          } else {
            holdRef.current = null;
            fire();
          }
        }, LONG_PRESS_MS),
      };
    },
    onPointerMoveCapture: trackDrag,
    onClickCapture: (e: MouseEvent<HTMLElement>) => {
      // A click with no detail is not a pointer click; keep it away from the hold's suppression.
      if (e.detail === 0) return;
      if (!heldRef.current) return;
      heldRef.current = false;
      e.preventDefault();
      e.stopPropagation();
      fireReleased();
    },
    onPointerUpCapture: (e?: PointerEvent<HTMLElement>) => {
      // The final move can arrive only with the release; it still counts as a drag.
      if (e) trackDrag(e);
      cancelHold();
      const action = releaseAction.current;
      // Keep the menu's veil off the release click. Some browsers omit that click altogether.
      if (action)
        requestAnimationFrame(() => {
          if (releaseAction.current === action) fireReleased();
        });
    },
    onPointerCancelCapture: () => {
      cancelHold();
      // A cancelled pointer has no release click, so nothing may swallow the next one.
      heldRef.current = false;
      releaseAction.current = null;
    },
    onContextMenuCapture: (e: MouseEvent<HTMLElement>) => {
      if (holdRef.current || heldRef.current) e.preventDefault();
    },
  };
}
