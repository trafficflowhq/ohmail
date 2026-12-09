/** The list's pointer: the long press that starts a selection on a phone, and the modifier clicks that pick. */
import type * as React from "react";
import { useCallback, useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { DRAG_SLOP_PX } from "../lists/drag-slop.js";
import type { PickSet } from "./picks.js";
import type { OhboxListInput, OhboxPointer } from "./types.js";

/**
 * How long a finger must rest on a row before it starts a selection.
 *
 * 450ms is the figure both mobile platforms use for the same gesture, and the two directions of
 * error are not symmetric: shorter and a tap that lingers picks a row somebody meant to open;
 * longer and the gesture feels like a wait rather than a press. A constant and not a setting —
 * a knob here would be a knob about whether a tap means what it says.
 */
const LONG_PRESS_MS = 450;

/**
 * SHIFT-CLICK RANGES, intercepted in the CAPTURE phase.
 *
 * `MessageRow` lives in `@ohmail/ui` and its `onClick` takes no event, so the modifier is
 * unreachable from the row itself — and widening a shared design-system primitive for one
 * view's selection model is the wrong trade. Capture runs before the row's own handler, so
 * `stopPropagation` here means a shift-click extends the range INSTEAD of moving the cursor,
 * rather than doing both.
 */
/**
 * Entering a selection on a phone — a long press on a row. A phone had NO way in: `x` needs a
 * keyboard, ⇧-click a modifier, and a tap is the open — every verb the selection bar offers
 * was desktop-only. The hold is the gesture both platforms already use for "start selecting"
 * in a list, so it is the one to implement: a checkbox on every row would cost the row its
 * lead alignment for a mark the rail already makes, and a hover-reveal has no touch
 * equivalent.
 */

/**
 * Four conditions, each keeping this gesture out of another's way: `pointerType === "touch"` — a mouse hold is a
 * click somebody is taking their time over, and the desktop has `x` and ⌘-click; 450ms — long enough not to fire on
 * a lingering tap, the figure both platforms use; no travel past `DRAG_SLOP_PX` — a moving finger is scrolling, and
 * a selection mid-scroll would be the worst surprise (same threshold the drag-to-file gesture uses, imported — and
 * `drag-file.ts` returns early on touch, so the two cannot both arm on one pointer); and the press that fired is
 * not also a TAP — the `click` after a hold would open the reader over the selection that just appeared, so the
 * next one is swallowed. `contextmenu` is prevented while the timer runs: Android fires it on a long press, and
 * iOS's callout is covered by `-webkit-touch-callout: none` on `.row`.
 */
export function useRowHold(
  holdAt: (event: React.PointerEvent<HTMLElement>) => (() => void) | undefined,
  fireOnRelease = false,
): OhboxPointer {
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
  useEffect(
    () => () => {
      cancelHold();
      releaseAction.current = null;
    },
    [cancelHold],
  );

  return {
    onPointerDownCapture: (e) => {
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
          holdRef.current = null;
          heldRef.current = true;
          if (fireOnRelease) releaseAction.current = fire;
          else fire();
        }, LONG_PRESS_MS),
      };
    },
    onPointerMoveCapture: (e) => {
      const h = holdRef.current;
      if (h && h.pointer === e.pointerId && Math.hypot(e.clientX - h.x, e.clientY - h.y) >= DRAG_SLOP_PX) {
        cancelHold();
      }
    },
    onClickCapture: (e) => {
      if (!heldRef.current) return;
      heldRef.current = false;
      e.preventDefault();
      e.stopPropagation();
      fireReleased();
    },
    onPointerUpCapture: () => {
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
      releaseAction.current = null;
    },
    onContextMenuCapture: (e) => {
      if (holdRef.current || heldRef.current) e.preventDefault();
    },
  };
}

export function useOhboxPointer(input: OhboxListInput, { togglePick, pickRangeTo }: PickSet): OhboxPointer {
  const hold = useRowHold((e) => {
    const target = e.target as HTMLElement;
    const id = target.closest<HTMLElement>(input.rowSelector)?.dataset.id;
    if (!id || (input.avatarSelector !== null && target.closest(input.avatarSelector))) return;
    return () => togglePick(id);
  });

  const onRangeClickCapture = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      /* ⌘/Ctrl TOGGLES ONE ROW AND NEVER MOVES THE CURSOR — the standard single-pick every list
       on both platforms has, and until now the only modifier-less way to pick was the keyboard
       (`x` at the cursor), so a mouse user could build a RANGE and could not build a scattered
       set. ⇧ still extends. Both are additive; neither opens the message. */
      const pick = e.shiftKey ? pickRangeTo : e.metaKey || e.ctrlKey ? togglePick : null;
      if (!pick) return;
      const id = (e.target as HTMLElement).closest<HTMLElement>(input.rowSelector)?.dataset.id;
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      pick(id);
    },
    [pickRangeTo, togglePick, input.rowSelector],
  );

  return {
    ...hold,
    onClickCapture: (e) => {
      hold.onClickCapture(e);
      if (!e.defaultPrevented) onRangeClickCapture(e);
    },
  };
}
