/** A key fired while a composition is running: it finishes the candidate, not the control. */
export function isComposingKey(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return event.isComposing === true || event.keyCode === 229;
}

/** The caller owns the key: take its default, and only the first press counts. */
export function consumeFirstPress(event: { repeat: boolean; preventDefault: () => void }): boolean {
  event.preventDefault();
  return !event.repeat;
}
