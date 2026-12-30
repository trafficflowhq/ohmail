import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * When a reply's verbs give the panel back (it was sent, discarded or closed) and the press that did it took the
 * keyboard with it, the keyboard goes to the letter's Reply: the verb that opened it, standing where it stood.
 */
export function useKeyboardBack(replying: boolean, stop: RefObject<HTMLDivElement | null>): void {
  const was = useRef(replying);
  /* The keyboard last stood in this letter. A reply put away while the person walks the list gives nothing back. */
  const stood = useRef(false);
  useEffect(() => {
    const page = stop.current?.ownerDocument;
    if (!page) return;
    const note = (at: EventTarget | null) => {
      const column = stop.current?.closest(".fr-reading") ?? stop.current;
      stood.current = column?.contains(at as Node | null) === true;
    };
    const onFocus = (event: FocusEvent) => note(event.target);
    if (page.activeElement !== page.body) note(page.activeElement);
    page.addEventListener("focusin", onFocus);
    return () => page.removeEventListener("focusin", onFocus);
  }, [stop, replying]);
  useLayoutEffect(() => {
    const back = was.current && !replying && stood.current;
    was.current = replying;
    const panel = stop.current;
    if (!back || panel === null) return;
    const page = panel.ownerDocument;
    const at = page.activeElement;
    if (at !== null && at !== page.body && at.isConnected) return;
    const verb =
      panel.querySelector<HTMLButtonElement>('button[data-id="reply"]:not([hidden])') ??
      panel.querySelector<HTMLButtonElement>("button:not([hidden])");
    /* No scroll of the column: scroll-to-read would count one under a resting pointer as the person's. */
    verb?.focus({ preventScroll: true });
  }, [replying, stop]);
}
