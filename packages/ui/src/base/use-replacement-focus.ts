import { useLayoutEffect, useRef, type FocusEventHandler, type RefObject } from "react";

/**
 * Keeps the place when a control changes shape: the element that had focus is remembered while it
 * stands, and when a re-render takes it away the replacement inside the root takes the place. No
 * timers, no global listeners; the root and the selector say where to look. With `includeDisabled`,
 * a control that only turned off gives its place up too: the browser's early blur is kept, and the
 * replacement takes over while the control still stands.
 */
export function useReplacementFocus(
  root: RefObject<HTMLElement | null>,
  selector: string | ((host: HTMLElement) => HTMLElement | undefined),
  fallback?: string,
  includeDisabled = false,
): { onFocus: FocusEventHandler; onBlur: FocusEventHandler } {
  const remembered = useRef<HTMLElement | null>(null);
  /** The browser turned this control off while it still stands in the page. */
  const turned = (el: Element | null) => !!el && includeDisabled && el.matches(":disabled");
  /** The element left the page, or the browser turned it off where it stands. */
  const givesUp = (el: HTMLElement | null) => el !== null && (!el.isConnected || turned(el));
  useLayoutEffect(() => {
    const from = remembered.current;
    if (!givesUp(from)) return;
    const off = turned(from);
    remembered.current = null;
    const host = root.current;
    if (!host?.isConnected) return;
    const doc = host.ownerDocument;
    const where = doc.activeElement;
    if (where !== doc.body && !(off && where === from)) return;
    const landed =
      typeof selector === "function" ? selector(host) : host.querySelector<HTMLElement>(selector);
    (landed ?? (fallback === undefined ? null : host.querySelector<HTMLElement>(fallback)))?.focus({
      preventScroll: true,
    });
  });
  return {
    onFocus: (event) => {
      remembered.current = event.target as HTMLElement | null;
    },
    onBlur: (event) => {
      const from = event.target as HTMLElement | null;
      const to = event.relatedTarget as HTMLElement | null;
      const kept = turned(from) && (to === null || to === from?.ownerDocument?.body);
      if (!kept) remembered.current = null;
    },
  };
}
