import type { MouseEvent } from "react";
import { cssPoint } from "../ui-zoom.js";

/** Keep a repeat press off controls exposed when an overlay closes. */
export function guardRepeatPress(event: MouseEvent<HTMLButtonElement>): void {
  const win = event.currentTarget.ownerDocument.defaultView;
  if (!win || event.detail === 0) return;
  const first = cssPoint(event, win.document);
  const stop = () => win.removeEventListener("click", repeat, true);
  const repeat = (next: globalThis.MouseEvent) => {
    if (next.detail === 0) return;
    stop();
    win.clearTimeout(timer);
    const point = cssPoint(next, win.document);
    if (Math.hypot(point.x - first.x, point.y - first.y) > 16) return;
    next.preventDefault();
    next.stopImmediatePropagation();
  };
  const timer = win.setTimeout(stop, 350);
  win.addEventListener("click", repeat, true);
}
