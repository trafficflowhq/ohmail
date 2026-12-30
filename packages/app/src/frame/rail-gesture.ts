import { motionEase, motionMs, motionReduced } from "@ohmail/ui/base";
import { cssPoint, cssRect, cssViewport } from "@ohmail/app-logic/geometry";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

const INTENT = 12;
const FLICK = 0.45;
const FLICK_TRAVEL = 20;
const FLICK_AGE = 80;

interface Drag {
  id: number;
  x: number;
  y: number;
  direction: 1 | -1;
  time: number;
  velocity: number;
  travel: number;
  width: number;
  claimed: boolean;
}

function draw(panel: HTMLElement, drag: Drag): void {
  const offset = drag.direction === 1 ? drag.travel - drag.width : -drag.travel;
  panel.style.transform = `translateX(${offset}px)`;
  panel.parentElement?.style.setProperty("--oh-drawer-scrim", String(1 + offset / drag.width));
}

function primaryTouch(event: PointerEvent): event is PointerEvent & { target: Element } {
  return (
    event.pointerType === "touch" && event.isPrimary && event.button === 0 && event.target instanceof Element
  );
}

/** Where the finger came down, in the page's px: the travel is measured from here, in the px the panel moves in. */
function startDrag(event: PointerEvent, open: boolean): Drag {
  return {
    id: event.pointerId,
    x: cssPoint(event).x,
    y: cssPoint(event).y,
    direction: open ? -1 : 1,
    time: event.timeStamp,
    velocity: 0,
    travel: 0,
    width: 0,
    claimed: false,
  };
}

function snapDestination(drag: Drag, event: PointerEvent): boolean {
  // Judge the release where the finger let go; a slow last move must not hide it.
  const travel = Math.max(0, Math.min(drag.width, (cssPoint(event).x - drag.x) * drag.direction));
  // The flick counts only while the finger has not pulled back far since the last move.
  const flick =
    travel >= FLICK_TRAVEL &&
    drag.velocity > FLICK &&
    event.timeStamp - drag.time < FLICK_AGE &&
    drag.travel - travel < INTENT;
  const flip = event.type !== "pointercancel" && (travel >= drag.width / 3 || flick);
  return drag.direction === 1 ? flip : !flip;
}

function trackDrag(drag: Drag, event: PointerEvent, width: () => number): "vertical" | "waiting" | "moving" {
  const dx = (cssPoint(event).x - drag.x) * drag.direction;
  const dy = Math.abs(cssPoint(event).y - drag.y);
  if (!drag.claimed) {
    if (dy >= INTENT && dy >= Math.abs(dx)) {
      return "vertical";
    }
    if (dx < INTENT || dx < dy * 1.6) return "waiting";
    drag.claimed = true;
    drag.width = width();
  }
  const travel = Math.max(0, Math.min(drag.width, dx));
  const dt = event.timeStamp - drag.time;
  if (dt > 0) drag.velocity = (travel - drag.travel) / dt;
  drag.travel = travel;
  drag.time = event.timeStamp;
  return "moving";
}

function clearDrawerMotion(target: HTMLElement): void {
  target.style.removeProperty("transform");
  target.parentElement?.removeAttribute("data-drawer-snap");
  target.parentElement?.style.removeProperty("--oh-drawer-scrim");
}

function snapDrawer(target: HTMLElement, next: boolean, finish: () => void): Animation {
  const end = next ? "translateX(0)" : "translateX(-100%)";
  const from = target.style.transform || "translateX(0)";
  const timing = { duration: motionMs(target, "--d-pop"), easing: motionEase(target, "--e-out") };
  target.style.transform = end;
  const scrim = target.parentElement;
  scrim?.setAttribute("data-drawer-snap", "");
  scrim?.style.setProperty("--oh-drawer-scrim", next ? "1" : "0");
  const animation = target.animate([{ transform: from }, { transform: end }], timing);
  animation.onfinish = finish;
  return animation;
}

/** The strip at the window's edge that is the drawer's: it ends where a row's picture starts. */
const EDGE = 14;

/** The frame reserves rightward starts in this strip for the drawer. */
export function startsAtDrawerEdge(target: Element, x: number): boolean {
  const frame = target.closest("[data-drawer-edge]");
  return frame !== null && x - frame.getBoundingClientRect().left <= EDGE;
}

function fromDrawerStart(frame: HTMLElement, target: Element, x: number): boolean {
  if (target.closest("[data-drawer-edge]") !== frame) return false;
  if (
    target.closest("[data-touch-walk], [data-calendar-swipe], input, textarea, select, [contenteditable]")
  ) {
    return false;
  }
  if (frame.ownerDocument.getSelection()?.isCollapsed === false) return false;
  if (target.closest("[data-swipe-right]") && !startsAtDrawerEdge(target, x)) return false;
  for (let element: Element | null = target; element && element !== frame; element = element.parentElement) {
    if (element.scrollWidth <= element.clientWidth) continue;
    const { overflowX } = getComputedStyle(element);
    if (overflowX === "auto" || overflowX === "scroll") return false;
  }
  return true;
}

function listenForDrag(
  win: Window,
  down: (event: PointerEvent) => void,
  move: (event: PointerEvent) => void,
  finish: (event: PointerEvent) => void,
  click: (event: MouseEvent) => void,
): () => void {
  win.addEventListener("pointerdown", down, { passive: true });
  win.addEventListener("pointermove", move, { passive: true });
  win.addEventListener("pointerup", finish, { passive: true });
  win.addEventListener("pointercancel", finish, { passive: true });
  win.addEventListener("click", click, true);
  return () => {
    win.removeEventListener("pointerdown", down);
    win.removeEventListener("pointermove", move);
    win.removeEventListener("pointerup", finish);
    win.removeEventListener("pointercancel", finish);
    win.removeEventListener("click", click, true);
  };
}

/** Losing focus, leaving the page or a window width change mid-drag ends it where the finger stands: no drop, no destination. */
function listenForInterruption(win: Window, dragging: () => boolean, end: () => void): () => void {
  const stop = (): void => {
    if (dragging()) end();
  };
  let width = win.innerWidth;
  const resized = (): void => {
    const next = win.innerWidth;
    const changed = next !== width;
    width = next;
    if (changed) stop();
  };
  win.addEventListener("blur", stop);
  win.addEventListener("pagehide", stop);
  win.addEventListener("resize", resized);
  return () => {
    win.removeEventListener("blur", stop);
    win.removeEventListener("pagehide", stop);
    win.removeEventListener("resize", resized);
  };
}

/**
 * A tap just after the drawer snaps open can have a touch end without a click.
 * Consume that tap before taking the scrim away, so no click reaches the row under it.
 */
function listenForScrimTap(scrim: HTMLElement, close: () => void): () => void {
  let first: Touch | undefined;
  const start = (event: TouchEvent) => {
    first = event.target === scrim && event.touches.length === 1 ? event.touches[0] : undefined;
  };
  const move = (event: TouchEvent) => {
    const point = event.changedTouches[0];
    if (
      !first ||
      !point ||
      point.identifier !== first.identifier ||
      Math.hypot(point.clientX - first.clientX, point.clientY - first.clientY) >= INTENT
    ) {
      first = undefined;
    }
  };
  const finish = (event: TouchEvent) => {
    move(event);
    if (!first || event.target !== scrim || event.touches.length || !event.cancelable) return;
    first = undefined;
    event.preventDefault();
    close();
  };
  scrim.addEventListener("touchstart", start, { passive: true });
  scrim.addEventListener("touchmove", move, { passive: true });
  scrim.addEventListener("touchend", finish, { passive: false });
  return () => {
    scrim.removeEventListener("touchstart", start);
    scrim.removeEventListener("touchmove", move);
    scrim.removeEventListener("touchend", finish);
  };
}

function useScrimTap(
  panel: RefObject<HTMLDivElement | null>,
  open: boolean,
  setOpen: (open: boolean) => void,
) {
  useLayoutEffect(() => {
    const scrim = panel.current?.parentElement;
    if (open && scrim?.hasAttribute("data-scrim")) {
      return listenForScrimTap(scrim, () => setOpen(false));
    }
  }, [open, panel, setOpen]);
}

/** Read a finger from unused ground in the compact frame or from the open drawer. */
export function useRailGesture(
  frame: RefObject<HTMLDivElement | null>,
  panel: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  open: boolean,
  setOpen: (open: boolean) => void,
): boolean {
  const [preview, setPreview] = useState(false);
  const current = useRef({ open, setOpen });
  current.current = { open, setOpen };

  useScrimTap(panel, open, setOpen);
  const cancelSnap = useRef<() => void>(() => {});
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (!enabled || wasOpen.current !== open) cancelSnap.current();
    wasOpen.current = open;
  }, [enabled, open]);

  useEffect(() => {
    const el = frame.current;
    const win = el?.ownerDocument.defaultView;
    if (!enabled || !el || !win) return;
    let drag: Drag | null = null;
    let swallow = 0;
    let animation: Animation | undefined;
    let movingPanel: HTMLElement | null = null;
    const reset = () => {
      drag = null;
      animation?.cancel();
      animation = undefined;
      if (movingPanel) clearDrawerMotion(movingPanel);
      movingPanel = null;
    };
    cancelSnap.current = () => {
      reset();
      setPreview(false);
    };

    const down = (event: PointerEvent): void => {
      swallow = 0;
      if (drag && event.pointerType === "touch" && event.pointerId !== drag.id) {
        cancelSnap.current();
        return;
      }
      if (drag || animation || !primaryTouch(event)) return;
      const open = current.current.open;
      if (open ? !panel.current?.contains(event.target) : !fromDrawerStart(el, event.target, event.clientX))
        return;
      drag = startDrag(event, open);
    };
    const move = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.id) return;
      const claimed = drag.claimed;
      const result = trackDrag(drag, event, () =>
        // The panel's width in the page's px, as its travel: the shares between them hold at any text size.
        panel.current ? cssRect(panel.current).width : Math.min(300, cssViewport(win).width * 0.8),
      );
      if (result === "vertical") drag = null;
      if (result !== "moving") return;
      if (!drag) return;
      if (motionReduced(el)) return;
      // Place the first preview at the finger before the browser can paint it.
      if (!claimed && drag.direction === 1) flushSync(() => setPreview(true));
      const target = panel.current;
      if (!target) return;
      if (movingPanel !== target) {
        movingPanel = target;
        target.style.animationName = "none";
      }
      draw(target, drag);
    };
    const finish = (event: PointerEvent): void => {
      const done = drag;
      if (!done || event.pointerId !== done.id) return;
      drag = null;
      if (!done.claimed) return;
      swallow = event.timeStamp;
      const next = snapDestination(done, event);
      const settle = () => {
        current.current.setOpen(next);
        setPreview(false);
      };
      const target = panel.current;
      if (motionReduced(el) || !target) {
        reset();
        settle();
        return;
      }

      movingPanel = target;
      const snap = snapDrawer(target, next, () => {
        if (animation !== snap || panel.current !== target) return;
        if (current.current.open !== (done.direction === -1)) return;
        animation = undefined;
        movingPanel = null;
        // Keep both layers at the end of the snap until React has shown or removed the drawer.
        flushSync(settle);
        clearDrawerMotion(target);
      });
      animation = snap;
    };
    const click = (event: MouseEvent): void => {
      if (!event.detail || !swallow || event.timeStamp - swallow > 400) return;
      swallow = 0;
      event.preventDefault();
      event.stopPropagation();
    };
    const stop = listenForDrag(win, down, move, finish, click);
    const stopInterruption = listenForInterruption(win, () => drag !== null, cancelSnap.current);
    return () => {
      reset();
      stop();
      stopInterruption();
    };
  }, [frame, panel, enabled]);

  return enabled && preview;
}
