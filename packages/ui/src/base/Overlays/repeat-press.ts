import type { MouseEvent } from "react";
import { cssPoint } from "../ui-zoom.js";

/** Keep a repeat press off controls exposed by a change, including a newly opened scrim when requested. */
export function guardRepeatPress(event: MouseEvent<HTMLButtonElement>, { scrim = false } = {}): void {
  const win = event.currentTarget.ownerDocument.defaultView;
  if (!win || event.detail === 0) return;
  const first = cssPoint(event, win.document);
  const samePosition = (next: globalThis.MouseEvent) => {
    const point = cssPoint(next, win.document);
    return Math.hypot(point.x - first.x, point.y - first.y) <= 16;
  };
  const stop = () => {
    win.removeEventListener("click", repeat, true);
    win.removeEventListener("pointerdown", backdrop, true);
    win.removeEventListener("pagehide", stop);
    win.clearTimeout(timer);
  };
  const swallow = (next: globalThis.MouseEvent) => {
    next.preventDefault();
    next.stopImmediatePropagation();
  };
  const repeat = (next: globalThis.MouseEvent) => {
    if (next.detail === 0) return;
    const same = samePosition(next);
    if (!scrim || !same) stop();
    if (same) swallow(next);
  };
  const backdrop = (next: PointerEvent) => {
    if ((next.target as Element | null)?.matches?.("[data-scrim]") && samePosition(next)) swallow(next);
  };
  const timer = win.setTimeout(stop, 350);
  win.addEventListener("click", repeat, true);
  win.addEventListener("pagehide", stop);
  if (scrim) win.addEventListener("pointerdown", backdrop, true);
}
