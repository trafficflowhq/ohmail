import { useCallback, useLayoutEffect, useRef } from "react";

/** A card that loses its focused control leaves the keys on the body; the article takes them back. */
export function useReturnKeys(showClip: boolean | undefined) {
  const sheet = useRef<HTMLElement>(null);
  const lostKeys = useRef(false);
  const keepKeys = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button.ownerDocument.activeElement === button) lostKeys.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (!lostKeys.current) return;
    lostKeys.current = false;
    const paper = sheet.current;
    if (!showClip && paper && paper.ownerDocument.activeElement === paper.ownerDocument.body) {
      // Focusable from here on only: a click on any other card stays a click.
      paper.tabIndex = -1;
      paper.focus({ preventScroll: true });
    }
  });
  return { sheet, keepKeys };
}
