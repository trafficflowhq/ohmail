import type { KeyboardEvent } from "react";
import { isComposingKey } from "./Overlays/composing-key.js";

/** One press opens a row: the first Enter or unshifted Space, never a repeat and not a composing key. */
export function rowOpenKey(event: KeyboardEvent<HTMLElement>): boolean {
  if (
    event.defaultPrevented ||
    event.target !== event.currentTarget ||
    isComposingKey(event.nativeEvent) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    (event.key !== "Enter" && (event.key !== " " || event.shiftKey))
  )
    return false;
  event.preventDefault();
  return !event.repeat;
}

/** A find line's Enter belongs to the line only when no modifier is held; the browser keeps the rest. */
export function folderFindEnter(event: KeyboardEvent<HTMLInputElement>): boolean {
  if (event.key !== "Enter" || event.shiftKey) return false;
  return rowOpenKey(event);
}
