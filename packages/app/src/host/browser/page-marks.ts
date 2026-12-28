/**
 * WHAT THE PAGE ITSELF KEEPS ON A HISTORY ENTRY, beside this app's own `ohmail…` words. A page framework marks the
 * entries it can go back to where it stands, and starts the whole page again at one that carries a state without its
 * mark. An entry made by an address change is born bare, so the first word the app wrote on it turned the way back
 * into a start: the window went empty for three seconds, and a report with its Undo was gone. Every state this app writes therefore
 * carries the page's words of the entry it came from; where the page has none there is nothing to carry.
 */
const kept = new WeakMap<Window, object>();

/** The page's words: of the entry that stands, else the last ones seen in this window. */
export function pageMarks(window: Window): object {
  const state: unknown = window.history.state;
  if (state !== null && typeof state === "object") {
    const words = Object.entries(state).filter(([name]) => !name.startsWith("ohmail"));
    if (words.length > 0) kept.set(window, Object.fromEntries(words));
  }
  return kept.get(window) ?? {};
}

/** Write this app's words on the entry that stands, over what is there already. */
export function markEntry(window: Window, words: object): void {
  window.history.replaceState({ ...pageMarks(window), ...window.history.state, ...words }, "");
}

/** A state write on the entry is optional: a browser may refuse it, and that must not break the turn. */
export function tryHistoryMark(write: () => void): void {
  try {
    write();
  } catch {
    // Refused: the entry keeps its earlier state.
  }
}
