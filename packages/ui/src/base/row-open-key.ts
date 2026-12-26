import type { KeyboardEvent } from "react";
import { isComposingKey } from "./Overlays/composing-key.js";

/** One press opens a row: the first Enter or unshifted Space, never a repeat and not a composing key. */
export function rowOpenKey(event: KeyboardEvent<HTMLDivElement>): boolean {
  if (
    event.defaultPrevented ||
    event.target !== event.currentTarget ||
    isComposingKey(event.nativeEvent) ||
    (event.key !== "Enter" && (event.key !== " " || event.shiftKey))
  )
    return false;
  event.preventDefault();
  return !event.repeat;
}
