/**
 * THE BROWSER'S BACK AND WHAT LIES OVER THE PAGE. Every open layer stands on a history entry of its own, at the same
 * address, so Back leaves that entry and closes the layer, and only then the place. The entry is made while the
 * press that opened the layer still counts: a browser skips entries nobody's press made.
 *
 * A layer closed by hand leaves its entry where it is. Taking it away is a step through the history that arrives some
 * time later, and whatever is opened meanwhile would be taken back with it. The next layer stands on the same entry
 * again, and a way through the history that finds nothing to close passes over it, Back and Forward alike. The
 * listener that does the passing stays when the layers are dropped, so entries left behind are passed over at any
 * moment.
 */
import type { HostAddress, LayerStack } from "../device.js";
import type { EntryPosition, historyPosition } from "./history-position.js";
import { markEntry, pageMarks, tryHistoryMark } from "./page-marks.js";

/** Whose turn the window's popstate is: the last list kept there answers it. An earlier list keeps its
 * listener but hears nothing; the entries it left behind are passed over by whoever answers now. */
const hearing = new WeakMap<Window, symbol>();

/** How long a step through the history may take to arrive before it is taken for one that leads nowhere. */
const NOTHING_AHEAD_MS = 250;

/** What this list wrote on the entry that stands: the page it belongs to, and how many layers' entries lie under it. */
function entryOf({ history, location }: Window) {
  const { state } = history;
  const page: string | null = typeof state?.ohmailPage === "string" ? state.ohmailPage : null;
  const depth: number = typeof state?.ohmailLayer === "number" ? state.ohmailLayer : 0;
  return { page, depth, state: state as { ohmailPosition?: unknown } | null, address: location.hash };
}

/** Forward stands on an entry a layer closed by hand left: on by one, and back to the page's own entry where nothing
 * lies ahead. A browser says nothing about a step it cannot make, and a page read anew does not remember what lies
 * ahead, so a step that does not arrive is taken for one that leads nowhere. */
function forwardOver(history: History, ours: () => boolean) {
  let trying: ReturnType<typeof setTimeout> | null = null;
  /** The way back this made itself: how far, from which place, and whether the step on arrived after all. */
  let back: { depth: number; from: number; late: boolean } | null = null;
  /** A step that arrives ends the wait, and so does a fresh page: its way is its own. */
  const cancelWait = () => {
    if (trying !== null) clearTimeout(trying);
    trying = null;
  };
  return {
    /** An arrival at the place `index`: the step led somewhere. Answers whether it is one this made itself. */
    arrived(index: number) {
      cancelWait();
      if (back === null) return false;
      if (index > back.from) back.late = true;
      else {
        // The step on was only slow, and the way back is taken: on again to where it led.
        if (back.late) history.go(back.depth);
        back = null;
      }
      return true;
    },
    pass(depth: number, known: boolean, from: number) {
      if (!known)
        trying = setTimeout(() => {
          trying = null;
          // Another list hears the window by now: the way it goes on is its own.
          if (!ours()) return;
          back = { depth, from, late: false };
          history.go(-depth);
        }, NOTHING_AHEAD_MS);
      history.go(1);
    },
    /** A wait for a step that leads nowhere ends here: whoever writes the address now takes the page with it. */
    cancelWait,
  };
}

/** Pushes one entry for each open layer, from the depth the entry that stands carries, and gives back the top. */
function pushEntries(
  window: Window,
  history: History,
  position: ReturnType<typeof historyPosition>,
  open: number,
  top: number,
) {
  for (let { page, depth } = entryOf(window); depth < open; depth++) {
    const previous = position.current();
    if (page === null) {
      page = Math.random().toString(36).slice(2);
      markEntry(window, { ohmailPage: page, ohmailLayer: 0 });
      position.returned(previous);
    }
    // The page's words go with it, but not its place in the history: it has its own, known again on the way back.
    const { ohmailPosition: _, ...words } = history.state;
    history.pushState({ ...pageMarks(window), ...words, ohmailLayer: depth + 1 }, "");
    const own = position.pushed(previous);
    top = own.index;
    if (own.sequence !== "browser") {
      markEntry(window, { ohmailPosition: own });
      position.returned(own);
    }
  }
  return top;
}

export function layerHistory(
  window: Window,
  position: ReturnType<typeof historyPosition>,
  /** The address is on a way of its own through the history: its arrival is awaited before an entry is made. */
  travelling: () => boolean,
) {
  const { history } = window;
  let stack: LayerStack | null = null;
  let last = entryOf(window);
  // The place of the entry that stands, and the highest seen: ways through the history are told from these.
  let stood: EntryPosition | null = null;
  let top = -1;
  const onward = forwardOver(history, () => hearing.get(window) === token);
  let due: ReturnType<typeof setTimeout> | null = null;
  let current: (() => void) | null = null;
  // This list's turn to hear the window: taken when a layer is kept, and kept when the layers are dropped.
  const token = Symbol("layer-list");
  let installed = false;

  /** The address wrote on the entry that stands: known here for the way back over the entries under it. */
  function rememberEntry(pushed = false) {
    last = entryOf(window);
    const before = stood?.sequence;
    stood = position.current();
    // A new entry, or a new counting whose indices share no order with the old, takes the place of what lay ahead.
    const crossed = before !== undefined && before !== stood.sequence;
    top = pushed || crossed ? stood.index : Math.max(top, stood.index);
  }

  /** One entry for each open layer: asked after the paint that opened it, when a menu's next step stands. */
  function settle() {
    // An earlier list on this window keeps its timer but pushes nothing: the last one to stand answers.
    if (hearing.get(window) !== token || stack === null || travelling()) return;
    // A layer open now owns this window's entry: a step that leads nowhere must not take it back.
    const open = stack.open();
    if (open > 0) onward.cancelWait();
    top = pushEntries(window, history, position, open, top);
    rememberEntry();
  }

  function later() {
    due ??= setTimeout(() => {
      due = null;
      settle();
    }, 0);
  }

  /** Back went from `from` to an entry under it, of the same page: it closes the newest layer, or leaves the page. */
  function under(from: typeof last, at: EntryPosition | null) {
    const { depth, address, state } = entryOf(window);
    if (address !== from.address) {
      // The page was given another address while it stood on a layer's entry. A browser may refuse the write;
      // the entry keeps its address and the menu still closes.
      const { pathname, search } = window.location;
      const words = { ...from.state, ohmailPosition: state?.ohmailPosition, ohmailLayer: depth };
      tryHistoryMark(() => {
        history.replaceState(words, "", from.address || pathname + search);
        if (at) position.returned(at);
      });
    }
    const open = stack === null ? 0 : stack.open();
    if (stack !== null && open > 0) stack.close(Math.min(depth, open - 1));
    else history.go(-1 - depth);
  }

  function arrived() {
    // An earlier list on this window keeps its listener but hears nothing: the last one to stand answers.
    if (hearing.get(window) !== token) return;
    const { page, depth } = entryOf(window);
    const open = stack === null ? 0 : stack.open();
    const at = position.arrived();
    // Indices order only against their own counting: a step into a sequence the app has left is not ahead.
    const counted = at !== null && stood !== null && at.sequence === stood.sequence;
    if (onward.arrived(at?.index ?? -1)) last = entryOf(window);
    else if (page !== null && page === last.page && depth < last.depth && !travelling()) under(last, at);
    else if (depth > 0 && open < depth && at && stood && counted && at.index > stood.index)
      onward.pass(depth, top > at.index, at.index);
    rememberEntry();
    later();
  }

  const stand: NonNullable<HostAddress["layers"]> = (next) => {
    stack = next;
    rememberEntry();
    // Each stand keeps a watcher of its own: dropping this one leaves the later registration still watched.
    const mine: () => void = () => void (current === mine && later());
    current = mine;
    const unwatch = next.watch(mine);
    // Before the frame hears of it: the address may still have to be put right. Once, and it stays: with no stack
    // it only passes over the entries a dropped stack left behind.
    hearing.set(window, token);
    if (!installed) {
      installed = true;
      window.addEventListener("popstate", arrived, true);
    }
    later();
    return () => {
      unwatch();
      // Only the current registration takes down what stands; a replacement owns it by now.
      if (current !== mine) return;
      current = null;
      if (due !== null) clearTimeout(due);
      due = null;
      stack = null;
    };
  };

  /** An external write ends any wait for a step that leads nowhere: the address has taken the entry with it. */
  const note = (pushed = false) => {
    onward.cancelWait();
    rememberEntry(pushed);
  };

  return { stand, note, depth: () => entryOf(window).depth };
}
