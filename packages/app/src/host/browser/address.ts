/** The browser's fragment is the frame address on web, desktop, paired and phone. */
import type { AddressMark, HostAddress, ListEntryPosition, ReaderEntryPosition } from "../device.js";
import { historyPosition, type EntryPosition } from "./history-position.js";
import { historyListPosition } from "./list-history.js";
import { layerHistory } from "./layer-history.js";
import { markEntry, pageMarks, tryHistoryMark } from "./page-marks.js";
import { leaveHold } from "../leave-hold.js";

/** Write the address and preserve the browser entry's position and frame state. */
function writeFragment(
  window: Window,
  position: ReturnType<typeof historyPosition>,
  next: string,
  how: "push" | "replace",
  mark?: AddressMark,
): EntryPosition {
  if (how === "push") {
    const [opener] = window.location.hash.split("?", 1);
    const previous = position.current();
    const marks = pageMarks(window);
    window.location.hash = next;
    const current = position.pushed(previous);
    const flag =
      mark === "preview"
        ? { ohmailPreviewFrom: opener }
        : mark === "closed"
          ? { ohmailReaderClosed: true }
          : mark === "open-dialog"
            ? { ohmailOpenedDialog: true }
            : {};
    if (Object.keys({ ...marks, ...flag }).length > 0) {
      tryHistoryMark(() => markEntry(window, flag));
      position.returned(current);
    }
    return current;
  }
  const current = position.current();
  const state = window.history.state;
  if (
    mark === "closed" ||
    state?.ohmailReaderClosed ||
    state?.ohmailOpenedDialog ||
    state?.ohmailPreviewFrom
  ) {
    const {
      ohmailReaderClosed: _reader,
      ohmailOpenedDialog: _dialog,
      ohmailPreviewFrom,
      ...rest
    } = state ?? {};
    if (mark === "closed") rest.ohmailReaderClosed = true;
    if (mark === "preview" && ohmailPreviewFrom !== undefined) rest.ohmailPreviewFrom = ohmailPreviewFrom;
    window.history.replaceState({ ...pageMarks(window), ...rest }, "", next);
  } else {
    // An entry made from outside (a pasted link) has no words of the page. Written bare, the page's router takes the
    // address for its own and puts it back a moment later, over whatever was opened meanwhile.
    const words = { ...pageMarks(window), ...state };
    window.history.replaceState(Object.keys(words).length > 0 ? words : state, "", next);
  }
  position.returned(current);
  return current;
}

function subscribeToFragment(
  window: Window,
  read: () => string,
  captureDeparting: () => void,
  changed: () => void,
) {
  // The page's words are read while its own entry stands: one made from outside has none to read.
  pageMarks(window);
  let last = read();
  const notify = () => {
    const selected = read();
    if (selected === last) return;
    captureDeparting();
    last = selected;
    changed();
  };
  // A page returned from the browser's cache carries a changed address with no hashchange or popstate.
  const restored = (event: PageTransitionEvent) => {
    if (event.persisted) notify();
  };
  window.addEventListener("hashchange", notify);
  window.addEventListener("popstate", notify);
  window.addEventListener("pageshow", restored);
  return () => {
    window.removeEventListener("hashchange", notify);
    window.removeEventListener("popstate", notify);
    window.removeEventListener("pageshow", restored);
  };
}

/** The browser's own question before the page goes. A listener of each address's own: another may still hold. */
function unloadQuestion(window: Window) {
  const ask = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };
  return {
    stand: () => window.addEventListener("beforeunload", ask),
    leave: () => window.removeEventListener("beforeunload", ask),
  };
}

/** A way through the history that was held back for an edit: where it led, by its entry, and from which. */
interface Visit {
  readonly next: string;
  readonly from: number;
  readonly to: number;
  approved: boolean;
}

/** The way that was held back is taken after all, from the entry that stands now. */
function replayVisit(
  window: Window,
  position: ReturnType<typeof historyPosition>,
  { from, to }: Visit,
  push: () => void,
) {
  const { index } = position.current();
  // A layer over the edit, as the question itself, has taken the place of the entries ahead of it.
  if (to > from && index > from) push();
  else window.history.go(to - index);
}

export function fragmentAddress(window: Window): HostAddress {
  const position = historyPosition(window);
  let standing = window.location.hash;
  let origin: EntryPosition | null = null;
  let parked: string | null = null;
  const href = () => window.location.href ?? window.location.hash;
  let returning: Visit | null = null;
  let holding = false;
  const listPosition = historyListPosition(window, position);
  const unload = unloadQuestion(window);
  const layers = layerHistory(window, position, () => returning !== null || preview.from() !== undefined);
  const leavePage = () => window.history.go(-1 - layers.depth());
  const dismissDialog = dialogBack(window, leavePage);
  const preview = previewBack(window, position, leavePage);
  const hold = leaveHold((held) => {
    holding = held;
    if (held) {
      standing = window.location.hash;
      origin = position.current();
      unload.stand();
      window.addEventListener("hashchange", external, true);
      window.addEventListener("popstate", external, true);
    } else {
      unload.leave();
      if (!returning) stopWatching();
      if (parked !== null) {
        parked = null;
        queueMicrotask(() => window.dispatchEvent(new Event("hashchange")));
      }
    }
  });
  const { heldBefore } = hold;

  function stopWatching() {
    window.removeEventListener("popstate", external, true);
    window.removeEventListener("hashchange", external, true);
  }

  const replay = (visit: Visit) => replayVisit(window, position, visit, () => write(visit.next, "push"));
  function external() {
    const next = window.location.hash;
    if (returning && next === standing) {
      const visit = returning;
      returning = null;
      if (origin) position.returned(origin);
      if (!holding) stopWatching();
      if (visit.approved) replay(visit);
      return;
    }
    if (returning || !holding || parked === href()) return;
    if (next === standing) {
      parked = null;
      return;
    }
    const index = position.arrived();
    if (!hold.leaving(next)) {
      standing = next;
      origin = index;
      return;
    }
    if (!index || !origin || index.sequence !== origin.sequence) {
      // This traversal predates our history and the browser gives no direction. Keep the editor alive at the
      // selected URL. Its terminal answer releases the real destination without rewriting either entry.
      parked = href();
      heldBefore(next, () => {});
      return;
    }
    const visit = { next, from: origin.index, to: index.index, approved: false };
    // Go back to the edit without rewriting the entry the person visited. A confirmed leave replays the traversal.
    if (visit.to !== visit.from) {
      returning = visit;
      window.history.go(visit.from - visit.to);
      heldBefore(next, () => {
        if (returning === visit) visit.approved = true;
        else replay(visit);
      });
    } else {
      // A host replaced this same history entry; there is no traversal to replay.
      window.history.replaceState(
        window.history.state,
        "",
        standing || window.location.pathname + window.location.search,
      );
      heldBefore(next, () => write(next, "replace"));
    }
  }

  function write(next: string, how: "push" | "replace", mark?: AddressMark, view?: ListEntryPosition) {
    if (heldBefore(next, () => write(next, how, mark, view))) return;
    if (mark === "dismiss-dialog" && dismissDialog()) return;
    if (mark === "dismiss-preview" && preview.dismiss(next)) return;
    if (window.location.hash === next) return;
    if (holding) standing = next;
    const current = writeFragment(window, position, next, how, mark);
    if (view !== undefined) listPosition.save(view);
    layers.note(how === "push");
    if (holding && how === "push") origin = current;
    // A frame press has already written the selected fragment. Draw it in the same turn.
    window.dispatchEvent(new Event("hashchange"));
  }

  // A render between an external traversal and its events must still see the held pane.
  function read() {
    return returning || parked !== null || (holding && hold.leaving(window.location.hash))
      ? standing
      : (preview.from() ?? window.location.hash);
  }

  return {
    read,
    write,
    listPosition,
    layers: layers.stand,
    readerClosed: () => window.history.state?.ohmailReaderClosed === true,
    ...readerEntryPosition(window, read),
    holdLeave: hold.holdLeave,
    heldBefore,
    subscribe: (changed) => subscribeToFragment(window, read, listPosition.traversed, changed),
  };
}

function readerEntryPosition(
  window: Window,
  read: () => string,
): Pick<HostAddress, "readReaderPosition" | "keepReaderPosition" | "forgetReaderPosition"> {
  return {
    forgetReaderPosition(fragment) {
      const previous = window.history.state;
      if (read() !== fragment || previous?.ohmailReaderPosition?.fragment !== fragment) return;
      const next = { ...previous };
      delete next.ohmailReaderPosition;
      tryHistoryMark(() => window.history.replaceState(next, ""));
    },
    readReaderPosition(scope, fragment) {
      const held = window.history.state?.ohmailReaderPosition;
      return held?.scope === scope &&
        held.fragment === fragment &&
        typeof held.square === "string" &&
        held.square !== "" &&
        Number.isFinite(held.offset)
        ? { square: held.square, offset: held.offset, reply: held.reply }
        : null;
    },
    keepReaderPosition(scope, fragment, position: ReaderEntryPosition) {
      if (read() !== fragment) return;
      const previous = window.history.state;
      const held = previous?.ohmailReaderPosition;
      if (
        held?.scope === scope &&
        held.fragment === fragment &&
        held.square === position.square &&
        held.reply === position.reply &&
        held.offset === position.offset
      )
        return;
      tryHistoryMark(() => markEntry(window, { ohmailReaderPosition: { scope, fragment, ...position } }));
    },
  };
}

/** A fragment pushed to open a dialog should be unwound once, even across repeated presses. */
function dialogBack(window: Window, leavePage: () => void): () => boolean {
  let pending = false;
  return () => {
    if (window.history.state?.ohmailOpenedDialog !== true || window.history.length <= 1) return false;
    if (!pending) {
      pending = true;
      window.addEventListener(
        "popstate",
        () => {
          pending = false;
        },
        { once: true },
      );
      leavePage();
    }
    return true;
  };
}

/** Finish the traversal before showing the list's new address to the frame. */
function previewBack(window: Window, position: ReturnType<typeof historyPosition>, leavePage: () => void) {
  let pending: { from: string; opener: string; next: string } | null = null;

  function finish() {
    const visit = pending;
    pending = null;
    const hash = window.location.hash;
    if (visit !== null && hash !== visit.next && hash.split("?", 1)[0] === visit.opener) {
      const current = position.arrived();
      window.history.replaceState(window.history.state, "", visit.next);
      if (current) position.returned(current);
    }
    // replaceState does not notify the frame. Publish now, before another keystroke.
    window.dispatchEvent(new Event("hashchange"));
  }

  function dismiss(next: string): boolean {
    if (pending !== null) {
      pending.next = next;
      return true;
    }
    const opener = window.history.state?.ohmailPreviewFrom;
    if (typeof opener !== "string" || window.history.length <= 1) return false;
    pending = { from: window.location.hash, opener, next };
    window.addEventListener("popstate", finish, { capture: true, once: true });
    leavePage();
    return true;
  }

  return { dismiss, from: () => pending?.from };
}
