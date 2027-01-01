import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { resizeSlot } from "@ohmail/app-logic/calendar";
import { dayDelta, dayTarget, dragScrollArea, listenDrag, scrollDrag } from "./calendar-drag-target.js";
import type { CalendarMenuTarget } from "./event-menu-trigger.js";
import type { useNewEvent } from "./use-new-event.js";

const DAY_MINUTES = 24 * 60;
const STEP = 15;
const DRAG_DISTANCE = 4;
const HOLD_MS = 420;
/** A finger that rests still rolls a little: only past this does it draw a length. */
const FINGER_ROLL = 12;

type SlotMenuTarget = Extract<CalendarMenuTarget, { kind: "date" }>;
type Create = NonNullable<ReturnType<typeof useNewEvent>>;
type SlotPreview =
  { kind: "time"; day: string; from: number; to: number } | { kind: "month"; first: string; last: string };

export function useSlotDraft(
  create: Create | null,
  page: string,
  stepDay?: (direction: -1 | 1) => void,
  endDrag?: () => void,
  phone = false,
) {
  const [context, openMenu] = useState<SlotMenuTarget | null>(null);
  const [preview, showPreview] = useState<SlotPreview | null>(null);
  const stop = useRef<(() => void) | null>(null);
  const step = useRef(stepDay);
  step.current = stepDay;
  const enabled = create !== null;
  // The date menu belongs to the month on a phone; a view or device change closes it.
  const dateMenu = phone && enabled && page === "month";
  useLayoutEffect(() => () => stop.current?.(), [page, enabled, phone]);
  useLayoutEffect(() => {
    if (!dateMenu) openMenu(null);
  }, [dateMenu]);

  const startSlot = create
    ? (day: string, event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0 || event.altKey || !event.isPrimary || stop.current) return;
        const cell = event.currentTarget;
        const kind = cell.dataset.calDropKind;
        if (kind !== "time" && kind !== "month") return;
        if (kind === "time" && (event.target as Element).closest("button, a")) return;
        if (kind === "month" && event.pointerType !== "touch") event.preventDefault();
        const opens = clickEndsWithTouch(event.nativeEvent);
        stop.current = trackSlot(
          day,
          kind,
          cell,
          event.nativeEvent,
          opens(create),
          stepDay && ((direction) => step.current?.(direction)),
          showPreview,
          dateMenu ? opens(openMenu) : undefined,
          () => {
            stop.current = null;
            endDrag?.();
          },
        );
      }
    : undefined;
  return {
    startSlot,
    preview,
    menu: { context: dateMenu ? context : null, close: () => openMenu(null) },
  };
}

/**
 * A finger or a pen ends its press in three steps: pointerup, touchend and a click, and the click goes to whatever
 * stands under it by then, a control of the form its pointerup has opened. Once a press has opened something its own end
 * is taken back, so no click follows; the next press is its own. Returns the wrapper for what this press may open.
 */
function clickEndsWithTouch(press: PointerEvent) {
  let opened = false;
  if (press.pointerType !== "mouse") {
    const over = new AbortController();
    const end = (event: Event) => {
      if (opened && event.cancelable) event.preventDefault();
      over.abort();
    };
    press.target?.addEventListener("touchend", end, { passive: false, signal: over.signal });
    press.target?.addEventListener("touchcancel", () => over.abort(), { signal: over.signal });
    // Some pens end without a touchend: the next press is not theirs.
    const next = (event: PointerEvent) => event.isPrimary && over.abort();
    press.view?.document.addEventListener("pointerdown", next, { capture: true, signal: over.signal });
  }
  return <Args extends unknown[]>(open: (...args: Args) => void) =>
    (...args: Args) => {
      opened = true;
      open(...args);
    };
}

function trackSlot(
  day: string,
  kind: "time" | "month",
  cell: HTMLElement,
  press: PointerEvent,
  create: Create,
  stepDay: ((direction: -1 | 1) => void) | undefined,
  preview: (slot: SlotPreview | null) => void,
  openMenu: ((target: SlotMenuTarget) => void) | undefined,
  stopped: () => void,
) {
  const doc = cell.ownerDocument;
  const window = doc.defaultView;
  const view = cell.closest<HTMLElement>(".cal-body-view");
  if (!window || !view) return null;
  const monthScroll = kind === "month" ? dragScrollArea(view, kind) : null;
  const monthTop = monthScroll?.scrollTop ?? 0;
  const touch = press.pointerType === "touch";
  const stopPresses = !touch && kind === "time" ? stopBrowserPresses(doc, cell) : null;
  const { pointerId, clientX: x, clientY: y } = press;
  const pressed = kind === "time" ? minuteAt(cell, press) : 0;
  const first = Math.max(0, Math.min(DAY_MINUTES - STEP, Math.floor(pressed / STEP) * STEP));
  const tapStart = Math.max(0, Math.min(DAY_MINUTES - STEP, snap(pressed)));
  let held = false;
  let moved = false;
  let cancelled = false;
  let slot: SlotPreview | null = null;

  const rangeAt = (point: PointerEvent) => slotRangeAt(view, day, kind, first, point);
  const scroller = scrollDrag(
    view,
    kind,
    (point) => {
      slot = rangeAt(point);
      preview(slot);
    },
    stepDay,
  );

  const activate = () => {
    held = true;
    view.dataset.calRangeHeld = "";
    if (cell.isConnected) cell.setPointerCapture?.(pointerId);
    slot =
      kind === "time"
        ? { kind, day, from: first, to: Math.min(DAY_MINUTES, first + (touch ? 60 : STEP)) }
        : { kind, first: day, last: day };
    preview(slot);
  };
  const timer = touch ? setTimeout(activate, HOLD_MS) : undefined;

  const done = () => {
    clearTimeout(timer);
    stopPresses?.();
    scroller.stop();
    detach();
    if (held) monthScroll?.scrollTo({ top: monthTop, behavior: "instant" });
    delete view.dataset.calRangeHeld;
    if (held) preview(null);
    stopped();
  };
  const cancel = (point: PointerEvent) => {
    if (point.pointerId === pointerId) done();
  };
  const escape = (key: KeyboardEvent) => {
    if (key.key !== "Escape" || cancelled) return;
    key.preventDefault();
    key.stopPropagation();
    cancelled = true;
    clearTimeout(timer);
    scroller.stop();
    if (held) preview(null);
  };
  const keepTouch = touch ? keepTouchWhile(() => held) : null;
  const distance = (point: PointerEvent) => Math.abs(point.clientX - x) + Math.abs(point.clientY - y);
  const move = (point: PointerEvent) => {
    if (point.pointerId !== pointerId || cancelled || (!held && distance(point) < DRAG_DISTANCE)) return;
    if (!held && touch) return done();
    if (touch && !moved && distance(point) < FINGER_ROLL) return point.preventDefault();
    if (!held) activate();
    moved = true;
    point.preventDefault();
    scroller.move(point);
  };
  const release = (point: PointerEvent) => {
    if (point.pointerId !== pointerId) return;
    const range = !cancelled && !point.altKey && held && (moved ? rangeAt(point) : slot);
    done();
    if (kind === "month" && held) suppressMonthClick(view);
    // A day of the month has two ways on; an empty hour makes an event there.
    if (range && range.kind === "month" && touch && !moved && openMenu)
      return openMenu({ at: { x, y }, opener: cell, day, kind: "date" });
    if (range) return createRange(range, create);
    if (
      !held &&
      !cancelled &&
      !point.altKey &&
      kind === "time" &&
      (!touch || distance(point) < DRAG_DISTANCE)
    ) {
      const target = dayTarget(view, point, kind);
      if (!target || target.dataset.calDropDay !== day) return;
      const last =
        distance(point) < DRAG_DISTANCE
          ? Math.min(DAY_MINUTES, tapStart + 60)
          : Math.min(DAY_MINUTES, snap(minuteAt(target, point)));
      create(day, Math.min(tapStart, last), tapStart === last ? last + STEP : Math.max(tapStart, last));
    }
  };

  if (!touch && kind === "time") cell.setPointerCapture?.(pointerId);
  const detach = listenDrag(doc, keepTouch, {
    move,
    end: release,
    cancel,
    escape,
    cleanup: done,
  });
  return done;
}

/**
 * Chromium scrolls the hours by itself while the press rests near an edge of the box, and goes on after Escape. Its
 * part starts from the mousedown of the press, and so do the focus and the selection it moves: those go by hand.
 * Everybody else on the page still hears the press. Returns the removal: one press, whatever way it ends.
 */
function stopBrowserPresses(doc: Document, cell: HTMLElement) {
  const stop = (event: MouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const active = doc.activeElement;
    const next = cell.closest<HTMLElement>("[tabindex]");
    if (next) next.focus({ preventScroll: true });
    else if (active instanceof HTMLElement) active.blur();
    doc.getSelection()?.removeAllRanges();
  };
  doc.addEventListener("mousedown", stop, true);
  return () => doc.removeEventListener("mousedown", stop, true);
}

function keepTouchWhile(held: () => boolean) {
  return (point: TouchEvent) => {
    if (held() && point.cancelable) point.preventDefault();
  };
}

function createRange(range: SlotPreview, create: Create) {
  if (range.kind === "time") return create(range.day, range.from, range.to);
  const days = dayDelta(range.first, range.last);
  if (days) create(range.first, 9 * 60, days * DAY_MINUTES + 10 * 60);
  else create(range.first, range.last);
}

function suppressMonthClick(view: HTMLElement) {
  const doc = view.ownerDocument;
  const consume = (click: MouseEvent) => {
    if (!click.detail || !(click.target instanceof Node) || !view.contains(click.target)) return;
    click.preventDefault();
    click.stopPropagation();
  };
  doc.addEventListener("click", consume, true);
  doc.defaultView?.setTimeout(() => doc.removeEventListener("click", consume, true), 0);
}

function minuteAt(target: HTMLElement, point: PointerEvent) {
  const { top, height } = target.getBoundingClientRect();
  return ((point.clientY - top) / height) * DAY_MINUTES;
}

function slotRangeAt(
  view: HTMLElement,
  day: string,
  kind: "time" | "month",
  first: number,
  point: PointerEvent,
): SlotPreview | null {
  const target = !point.altKey && dayTarget(view, point, kind);
  const last = target && target.dataset.calDropDay;
  if (!last) return null;
  if (kind === "month") return day <= last ? { kind, first: day, last } : { kind, first: last, last: day };
  const minute = minuteAt(target, point);
  const offset = dayDelta(day, last);
  if (offset < 0) {
    const from = Math.max(0, Math.min(DAY_MINUTES - STEP, snap(minute)));
    return { kind, day: last, from, to: first - offset * DAY_MINUTES };
  }
  if (offset > 0)
    return { kind, day, from: first, to: offset * DAY_MINUTES + Math.min(DAY_MINUTES, snap(minute)) };
  const edge = minute < first ? "start" : "end";
  const grip = edge === "start" ? first : first + STEP;
  const { minute: from, length } = resizeSlot({ edge, from: first, to: first + STEP }, minute - grip);
  return { kind, day, from, to: from + length };
}

function snap(minute: number) {
  return Math.round(minute / STEP) * STEP;
}

export function slotOnDay(slot: { day: string; from: number; to: number }, day: string) {
  const offset = dayDelta(slot.day, day);
  if (offset < 0) return null;
  const from = offset === 0 ? slot.from : 0;
  const to = Math.min(DAY_MINUTES, slot.to - offset * DAY_MINUTES);
  return to > from ? { from, to, before: offset > 0, after: slot.to > (offset + 1) * DAY_MINUTES } : null;
}
