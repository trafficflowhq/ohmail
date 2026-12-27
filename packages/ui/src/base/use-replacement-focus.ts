import { useLayoutEffect, useRef, type FocusEventHandler, type RefObject } from "react";

/**
 * Keeps the place when a control changes shape: the element that had focus is remembered while it
 * stands, and when a re-render takes it away the replacement inside the root takes the place. No
 * timers, no global listeners; the root and the selector say where to look.
 */
export function useReplacementFocus(
  root: RefObject<HTMLElement | null>,
  selector: string | ((host: HTMLElement) => HTMLElement | undefined),
  fallback?: string,
): { onFocus: FocusEventHandler; onBlur: FocusEventHandler } {
  const remembered = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const was = remembered.current;
    if (was === null || was.isConnected) return;
    remembered.current = null;
    const host = root.current;
    if (!host?.isConnected || document.activeElement !== document.body) return;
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
    onBlur: () => {
      remembered.current = null;
    },
  };
}
