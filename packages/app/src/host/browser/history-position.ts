import { markEntry } from "./page-marks.js";

/** The runtime's index, or a relative index shared only by entries this app can identify. */
export interface EntryPosition {
  readonly sequence: string;
  readonly index: number;
}

export function historyPosition(window: Window) {
  const history = window.history;
  const sequence = "frame:" + Math.random().toString(36).slice(2);
  const remembered = new WeakMap<object, EntryPosition>();
  let last: EntryPosition = { sequence, index: 0 };
  let size = history.length;
  const initial = history.state;
  let first = true;

  function known(): EntryPosition | null {
    const navigation = (window as Window & { navigation?: { currentEntry?: { index: number } } }).navigation;
    const index = navigation?.currentEntry?.index;
    if (index !== undefined && Number.isSafeInteger(index) && index >= 0)
      return { sequence: "browser", index };
    const state = history.state;
    if (state == null || typeof state !== "object") return null;
    const entry = state.ohmailPosition;
    if (
      entry &&
      typeof entry.sequence === "string" &&
      entry.sequence.startsWith("frame:") &&
      Number.isSafeInteger(entry.index)
    )
      return { sequence: entry.sequence, index: entry.index };
    return remembered.get(state) ?? null;
  }

  /** A browser may refuse a write on the entry it stands; the entry then keeps its bare state and the position is kept in memory alone. */
  function stamp(position: EntryPosition) {
    try {
      markEntry(window, { ohmailPosition: position });
    } catch {
      // The mark is refused; nothing here needs the entry to carry it.
    }
  }

  function remember(position: EntryPosition, guessed = false): EntryPosition {
    first = false;
    last = position;
    size = history.length;
    if (!guessed && position.sequence !== "browser" && Number.isFinite(size)) {
      if (history.state == null) stamp(position);
      else if (typeof history.state === "object") remembered.set(history.state, position);
    }
    return position;
  }
  return {
    current: () => {
      // A back restores a copy of a state, so object memory cannot reach the first entry: mark it where it
      // stands, once, while the very state handed at construction is still the one that stands.
      if (first) {
        first = false;
        const state = history.state;
        if (
          state === initial &&
          state !== null &&
          typeof state === "object" &&
          !("ohmailPosition" in state) &&
          Number.isFinite(size) &&
          size === history.length &&
          !known()
        )
          stamp(last);
        return remember(known() ?? last);
      }
      const found = known();
      return found ? remember(found) : remember(last, true);
    },
    pushed: (from: EntryPosition) => remember(known() ?? { ...from, index: from.index + 1 }),
    returned: remember,
    arrived(): EntryPosition | null {
      first = false;
      const position = known() ?? (history.length > size ? { ...last, index: last.index + 1 } : null);
      return position && remember(position);
    },
  };
}
