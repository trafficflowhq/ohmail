import type { KeyboardEvent } from "react";
import { isComposingKey } from "../Overlays/composing-key.js";

/** The keys a one-line field acts on. A composing or held key finishes the typing, so it says nothing. */
export function fieldKey(
  e: KeyboardEvent<HTMLInputElement>,
  onEnter?: () => void,
  onEscape?: () => void,
): void {
  if (e.repeat || isComposingKey(e.nativeEvent)) return;
  if (e.key === "Enter") onEnter?.();
  else if (e.key === "Escape") onEscape?.();
}
