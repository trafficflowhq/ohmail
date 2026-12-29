import { useEffect, useState } from "react";
import { useFrameElement } from "../FrameRoot.js";
import { watchViewport } from "../../host/browser/window-facts.js";
import { watchPointer } from "./pointer-watch.js";

export const SHEET_CHORD = "?";
export const TOUCH_ONLY = "(pointer: coarse) and (hover: none)";

/** The opening key acts only on a fresh press: a held `?` auto-repeats and must not toggle or close. */
export function runSheetKey(event: Pick<KeyboardEvent, "repeat">, run: () => void): void {
  if (!event.repeat) run();
}

export function useKeyboardHelpAvailable(phone: boolean): boolean {
  const frame = useFrameElement();
  const [touchOnly, setTouchOnly] = useState(false);
  useEffect(() => {
    const view = frame?.current?.ownerDocument.defaultView;
    const query = view?.matchMedia?.(TOUCH_ONLY);
    if (!query || !view) return;
    const update = () => setTouchOnly(query.matches);
    /* A parked or sleeping tab can return with a different pointer and no media change delivered. */
    update();
    const unwatch = watchPointer(query, update);
    const stopViewport = watchViewport(view, update);
    return () => {
      unwatch();
      stopViewport();
    };
  }, [frame]);
  return !phone && !touchOnly;
}
