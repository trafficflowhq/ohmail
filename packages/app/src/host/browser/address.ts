/** The browser's fragment is the frame address on web, desktop, paired and phone. */
import type { AddressMark, HostAddress, ListEntryPosition, ReaderEntryPosition } from "../device.js";
import { historyPosition, type EntryPosition } from "./history-position.js";
import { historyListPosition } from "./list-history.js";
import { markEntry, pageMarks } from "./page-marks.js";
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
      markEntry(window, flag);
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
  } else window.history.replaceState(state, "", next);
  position.returned(current);
  return current;
}

function subscribeToFragment(
  window: Window,
  read: () => string,
  captureDeparting: () => void,
  changed: () => void,
) {
  let last = read();
  const notify = () => {
    const selected = read();
    if (selected === last) return;
    captureDeparting();
    last = selected;
    changed();
  };
  window.addEventListener("hashchange", notify);
  window.addEventListener("popstate", notify);
  return () => {
    window.removeEventListener("hashchange", notify);
    window.removeEventListener("popstate", notify);
  };
}

export function fragmentAddress(window: Window): HostAddress {
  const position = historyPosition(window);
  let standing = window.location.hash;
  let origin: EntryPosition | null = null;
  let parked: string | null = null;
  const href = () => window.location.href ?? window.location.hash;
  let returning: { delta: number; approved: boolean } | null = null;
  let holding = false;
  const listPosition = historyListPosition(window, position);
  const dismissDialog = dialogBack(window);
  const preview = previewBack(window, position);
  const hold = leaveHold((held) => {
    holding = held;
    if (held) {
      standing = window.location.hash;
      origin = position.current();
      window.addEventListener("beforeunload", beforeUnload);
      window.addEventListener("hashchange", external, true);
      window.addEventListener("popstate", external, true);
    } else {
      window.removeEventListener("beforeunload", beforeUnload);
      if (!returning) stopWatching();
      if (parked !== null) {
        parked = null;
        queueMicrotask(() => window.dispatchEvent(new Event("hashchange")));
      }
    }
  });
  const { heldBefore } = hold;

  function beforeUnload(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = "";
  }

  function stopWatching() {
    window.removeEventListener("popstate", external, true);
    window.removeEventListener("hashchange", external, true);
  }

  function external() {
    const next = window.location.hash;
    if (returning && next === standing) {
      const visit = returning;
      returning = null;
      if (origin) position.returned(origin);
      if (!holding) stopWatching();
      if (visit.approved) window.history.go(visit.delta);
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
    const visit = { delta: index.index - origin.index, approved: false };
    // Go back to the edit without rewriting the entry the person visited. A confirmed leave replays the traversal.
    if (visit.delta !== 0) {
      returning = visit;
      window.history.go(-visit.delta);
      heldBefore(next, () => {
        if (returning === visit) visit.approved = true;
        else window.history.go(visit.delta);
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
    openOverlay: (dismiss) => overlayBack(window, position, dismiss),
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
      window.history.replaceState(next, "");
    },
    readReaderPosition(scope, fragment) {
      const held = window.history.state?.ohmailReaderPosition;
      return held?.scope === scope &&
        held.fragment === fragment &&
        typeof held.square === "string" &&
        held.square !== "" &&
        Number.isFinite(held.offset)
        ? { square: held.square, offset: held.offset }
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
        held.offset === position.offset
      )
        return;
      markEntry(window, { ohmailReaderPosition: { scope, fragment, ...position } });
    },
  };
}

/** A fragment pushed to open a dialog should be unwound once, even across repeated presses. */
function dialogBack(window: Window): () => boolean {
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
      window.history.back();
    }
    return true;
  };
}

/** Finish the traversal before showing the list's new address to the frame. */
function previewBack(window: Window, position: ReturnType<typeof historyPosition>) {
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
    window.history.back();
    return true;
  }

  return { dismiss, from: () => pending?.from };
}

function overlayBack(window: Window, position: ReturnType<typeof historyPosition>, dismiss: () => void) {
  const { history } = window;
  const previous = position.current();
  const marker = Math.random().toString(36);
  history.pushState({ ...pageMarks(window), ...history.state, ohmailOverlay: marker }, "");
  position.pushed(previous);
  const leave = () => {
    position.arrived();
    dismiss();
  };
  window.addEventListener("popstate", leave, { once: true });
  return () => {
    window.removeEventListener("popstate", leave);
    // A route change or Back may already have left this entry.
    if (history.state?.ohmailOverlay === marker) history.back();
  };
}
