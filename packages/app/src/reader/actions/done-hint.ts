/** Done's printed key hint stays compact: the live hint's key, without its spaces and in upper case. */
export function doneHint(hint: { keyHint?: string; shortcut?: string } = {}) {
  return hint.keyHint ? { ...hint, keyHint: hint.keyHint.replace(/\s/g, "").toUpperCase() } : hint;
}
