import type { MouseEvent } from "react";

/** Keep a repeat press off controls exposed when an overlay closes. */
export function guardRepeatPress(event: MouseEvent<HTMLButtonElement>): void {
  const win = event.currentTarget.ownerDocument.defaultView;
  if (!win || event.detail === 0) return;
  const { clientX, clientY } = event;
  const stop = () => win.removeEventListener("click", repeat, true);
  const repeat = (next: globalThis.MouseEvent) => {
    if (next.detail === 0) return;
    stop();
    win.clearTimeout(timer);
    if (Math.hypot(next.clientX - clientX, next.clientY - clientY) > 16) return;
    next.preventDefault();
    next.stopImmediatePropagation();
  };
  const timer = win.setTimeout(stop, 350);
  win.addEventListener("click", repeat, true);
}
