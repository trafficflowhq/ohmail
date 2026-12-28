import { cssRect } from "@ohmail/ui/viewport";
import type { CSSProperties } from "react";

export const DROP = "[data-cal-drop-day]";

export function dayTarget(
  view: HTMLElement,
  point: Pick<PointerEvent, "clientX" | "clientY">,
  kind?: string,
) {
  const doc = view.ownerDocument;
  const hits = doc.elementsFromPoint?.(point.clientX, point.clientY) ?? [
    doc.elementFromPoint?.(point.clientX, point.clientY),
  ];
  for (const hit of hits) {
    const target = hit?.closest<HTMLElement>(DROP);
    if (target && (!kind || target.dataset.calDropKind === kind) && view.contains(target)) return target;
    const lane = hit?.closest("[data-cal-all-day-lane]");
    if (lane && (!kind || kind === "all-day") && view.contains(lane)) {
      for (const column of lane.querySelectorAll<HTMLElement>(DROP)) {
        const rect = column.getBoundingClientRect();
        if (rect.left <= point.clientX && point.clientX < rect.right) return column;
      }
    }
  }
  return null;
}

export function dayDelta(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / 86_400_000;
}

export function dragScrollArea(view: HTMLElement, kind: string) {
  return view.querySelector<HTMLElement>(kind === "time" ? "[data-today-scroll]" : ".oh-mo-weeks");
}

export function rangeBoxes(
  view: HTMLElement,
  kind: "month" | "all-day",
  days: { first: string; last: string },
  rowOffset: number,
  height: number,
): (CSSProperties & { top: number })[] {
  const month = kind === "month";
  const origin = cssRect(view);
  const scroller = month && dragScrollArea(view, kind);
  const viewport = scroller ? cssRect(scroller) : origin;
  const rows = new Map<number, { left: number; right: number; top: number; height: number }>();
  for (const cell of view.querySelectorAll<HTMLElement>(DROP)) {
    const day = cell.dataset.calDropDay;
    if (!day || day < days.first || day > days.last || cell.dataset.calDropKind !== kind) continue;
    const rect = cssRect(cell);
    const top = Math.max(rect.top, viewport.top);
    const bottom = Math.min(rect.bottom, viewport.bottom);
    if (!rect.width || top >= bottom) continue;

    const rowTop = month && cell.parentElement ? cssRect(cell.parentElement).top : origin.top;
    const preferred = rowTop + rowOffset;
    const copyHeight = month ? Math.min(height, bottom - top) : height;
    const row = rows.get(rowTop);
    rows.set(rowTop, {
      left: Math.min(row?.left ?? rect.left, rect.left),
      right: Math.max(row?.right ?? rect.right, rect.right),
      top: month ? Math.max(top, Math.min(preferred, bottom - copyHeight)) : preferred,
      height: copyHeight,
    });
  }
  return [...rows.values()].map((row) => ({
    left: row.left - origin.left,
    top: row.top - origin.top,
    width: row.right - row.left,
    height: row.height,
    overflow: row.height < height ? "hidden" : undefined,
  }));
}

export function scrollDrag(
  view: HTMLElement,
  kind: string,
  refresh: (point: PointerEvent) => void,
  stepDay?: (direction: -1 | 1) => void,
) {
  const window = view.ownerDocument.defaultView;
  let frame = 0;
  let latest: PointerEvent | null = null;
  let nextStep = 0;
  let armed: -1 | 0 | 1 = 0;
  const tick = (now: number) => {
    frame = 0;
    const scroller = dragScrollArea(view, kind);
    if (!latest || !scroller) return;
    const { clientX: x, clientY: y } = latest;
    const { top, bottom, left, right } = scroller.getBoundingClientRect();
    if (x < left || x >= right || y < top || y >= bottom) {
      nextStep = 0;
      armed = 0;
      return;
    }
    const before = scroller.scrollTop;
    scroller.scrollTop += y < top + 36 ? -10 : y > bottom - 36 ? 10 : 0;
    const cols = stepDay && scroller.querySelectorAll<HTMLElement>('[data-cal-drop-kind="time"]');
    const first = cols && cols[0]?.getBoundingClientRect();
    const last = cols && cols[cols.length - 1]?.getBoundingClientRect();
    const side =
      first && x >= first.left && x < first.left + 20
        ? -1
        : last && x < last.right && x >= last.right - 20
          ? 1
          : 0;
    if (!side) {
      nextStep = 0;
      armed = 0;
    } else if (side !== armed) {
      armed = side;
      nextStep = now + 550;
    } else if (!nextStep) nextStep = now + 550;
    else if (now >= nextStep) {
      nextStep = now + 550;
      const offset = scroller.scrollTop;
      stepDay?.(side);
      window?.requestAnimationFrame(() => {
        if (!latest) return;
        const next = dragScrollArea(view, kind);
        if (next) next.scrollTop = offset;
        refresh(latest);
      });
    }
    if (scroller.scrollTop !== before) refresh(latest);
    if (side || scroller.scrollTop !== before) frame = window?.requestAnimationFrame(tick) ?? 0;
  };
  const onScroll = () => latest && refresh(latest);
  view.addEventListener("scroll", onScroll, true);
  return {
    move(point: PointerEvent) {
      latest = point;
      refresh(point);
      if (!frame) frame = window?.requestAnimationFrame(tick) ?? 0;
    },
    stop() {
      if (frame) window?.cancelAnimationFrame(frame);
      latest = null;
      view.removeEventListener("scroll", onScroll, true);
    },
  };
}

/* blur, pagehide, hidden park and a width change all end a pointer's meaning: clear. */
export function watchCalendarPoint(doc: Document, clear: () => void) {
  const view = doc.defaultView;
  let width = view?.innerWidth;
  // A phone can park the page with no blur: hide means the point is over.
  const parked = () => {
    if (doc.visibilityState === "hidden") clear();
  };
  // A width change moves the day columns: note it first, then drop the stale point.
  const resize = () => {
    if (view && view.innerWidth !== width) {
      width = view.innerWidth;
      clear();
    }
  };
  view?.addEventListener("blur", clear);
  view?.addEventListener("pagehide", clear);
  doc.addEventListener("visibilitychange", parked);
  view?.addEventListener("resize", resize);
  return () => {
    view?.removeEventListener("blur", clear);
    view?.removeEventListener("pagehide", clear);
    doc.removeEventListener("visibilitychange", parked);
    view?.removeEventListener("resize", resize);
  };
}

export function listenDrag(
  doc: Document,
  touchmove: ((event: TouchEvent) => void) | null,
  listeners: {
    move: (event: PointerEvent) => void;
    end: (event: PointerEvent) => void;
    cancel: (event: PointerEvent) => void;
    escape: (event: KeyboardEvent) => void;
    cleanup: () => void;
  },
) {
  const { move, end, cancel, escape, cleanup } = listeners;
  const stopWatch = watchCalendarPoint(doc, cleanup);
  doc.addEventListener("pointermove", move, { passive: false });
  doc.addEventListener("pointerup", end);
  doc.addEventListener("pointercancel", cancel);
  if (touchmove) doc.addEventListener("touchmove", touchmove, { passive: false });
  // A second finger on another spot means the first drag is a pinch, not a move.
  const secondFinger = (event: PointerEvent) => {
    if (event.pointerType === "touch" && event.isPrimary === false) cleanup();
  };
  if (touchmove) doc.addEventListener("pointerdown", secondFinger, true);
  doc.addEventListener("keydown", escape, true);
  return () => {
    doc.removeEventListener("pointermove", move);
    doc.removeEventListener("pointerup", end);
    doc.removeEventListener("pointercancel", cancel);
    if (touchmove) doc.removeEventListener("touchmove", touchmove);
    if (touchmove) doc.removeEventListener("pointerdown", secondFinger, true);
    doc.removeEventListener("keydown", escape, true);
    stopWatch();
  };
}
