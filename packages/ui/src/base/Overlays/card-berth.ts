import type { FocusEvent, RefObject } from "react";
import { useReplacementFocus } from "../use-replacement-focus.js";

/**
 * Keeps the keyboard in a card when a control only turns off: the focused control gives its place to
 * the dialog itself, which can already take it (tabIndex −1). Only focus inside the box is
 * remembered, so a nested portal's stays independent.
 */
export function useCardBerth(box: RefObject<HTMLElement | null>) {
  const berth = useReplacementFocus(box, (host) => host, undefined, true);
  return {
    onFocusCapture: (e: FocusEvent<HTMLDivElement>) => {
      if (e.currentTarget.contains(e.target as Node | null)) berth.onFocus(e);
    },
    onBlurCapture: berth.onBlur,
  };
}
