import type { HostAddress, ListEntryPosition } from "../device.js";
import type { historyPosition } from "./history-position.js";
import { markEntry } from "./page-marks.js";

const TRAVERSED_LISTS = "ohmail:list-visits";

// A popstate can still reach the departing list after this tab signs out.
let generation = 0;

export function forgetListVisits(window: Window): string[] {
  generation++;
  try {
    window.sessionStorage.removeItem(TRAVERSED_LISTS);
    if (window.sessionStorage.getItem(TRAVERSED_LISTS) === null) return [];
  } catch {
    // A private window can refuse access to the store itself.
  }
  return [TRAVERSED_LISTS];
}

/** Keeps an unchanged record whole; a damaged one is nothing rather than a broken position. */
function intact(value: unknown): ListEntryPosition | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const view = value as Record<string, unknown>;
  if (typeof view.key !== "string") return undefined;
  if (view.id !== null && typeof view.id !== "string") return undefined;
  if (typeof view.offset !== "number" || !Number.isFinite(view.offset)) return undefined;
  if (typeof view.top !== "number" || !Number.isFinite(view.top)) return undefined;
  if (
    view.footerOffset !== null &&
    (typeof view.footerOffset !== "number" || !Number.isFinite(view.footerOffset))
  ) {
    return undefined;
  }
  return value as ListEntryPosition;
}

function pendingIn(storage: Storage): Record<string, ListEntryPosition> {
  const raw = storage.getItem(TRAVERSED_LISTS);
  if (raw === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  // A damaged record (an array, a number) must not swallow the visits beside it.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  return parsed as Record<string, ListEntryPosition>;
}

type WatchedVisit = {
  generation: number;
  id: string;
  capture: () => ListEntryPosition | undefined;
  lost: boolean;
};

/** A save the entry refuses: its view stays for the watching visit until a fresh save supersedes it. */
function keepRefusedSave(
  id: string | undefined,
  view: ListEntryPosition,
  watched: WatchedVisit | undefined,
  record: (id: string, view: ListEntryPosition) => void,
): void {
  if (id === undefined || !watched || watched.id !== id || watched.generation !== generation) return;
  record(id, view);
  watched.lost = true;
}

/** Popstate reaches the old list after the browser has selected the next entry. */
export function historyListPosition(
  window: Window,
  position: ReturnType<typeof historyPosition>,
): NonNullable<HostAddress["listPosition"]> & { traversed(): void } {
  const history = window.history;
  const visited = new Map<string, { generation: number; view: ListEntryPosition | undefined }>();
  let watched: WatchedVisit | undefined;

  function visit(): string | undefined {
    const id: unknown = history.state?.ohmailListVisit;
    return typeof id === "string" ? id : undefined;
  }

  function write(state: object): boolean {
    try {
      const entry = position.current();
      markEntry(window, state);
      history.scrollRestoration = "manual";
      position.returned(entry);
      return true;
    } catch {
      // The entry refuses the mark (a rate limit can answer this); the caller decides what to keep.
      return false;
    }
  }

  function pending(id: string | undefined): ListEntryPosition | undefined {
    if (id === undefined) return;
    const local = visited.get(id);
    if (local?.generation === generation) return local.view;
    try {
      return intact(pendingIn(window.sessionStorage)[id]);
    } catch {
      return undefined;
    }
  }

  function record(id: string, view: ListEntryPosition) {
    try {
      const storage = window.sessionStorage;
      const pending = pendingIn(storage);
      pending[id] = view;
      storage.setItem(TRAVERSED_LISTS, JSON.stringify(pending));
      // The store carries the fresh view now; nothing local may shadow it.
      visited.delete(id);
    } catch {
      visited.set(id, { generation, view });
    }
  }

  function drop(id: string) {
    visited.delete(id);
    try {
      const storage = window.sessionStorage;
      const pending = pendingIn(storage);
      delete pending[id];
      if (Object.keys(pending).length === 0) storage.removeItem(TRAVERSED_LISTS);
      else storage.setItem(TRAVERSED_LISTS, JSON.stringify(pending));
    } catch {
      // The rewrite failed, so the old record on the store is stale; the visit entry holds the place.
      visited.set(id, { generation, view: undefined });
    }
  }

  return {
    read: () => pending(visit()) ?? intact(history.state?.ohmailListPosition),
    save(view) {
      if (!write({ ohmailListPosition: view })) {
        keepRefusedSave(visit(), view, watched, record);
        return;
      }
      const id = visit();
      if (id === undefined) return;
      if (watched?.id === id) {
        // This watcher failed to copy its pending place; the fresh save supersedes it.
        if (watched.lost) {
          drop(id);
          watched.lost = false;
        }
        return;
      }
      // A pending visit watch has not consumed yet would still beat the fresh save.
      if (pending(id)) drop(id);
    },
    capture: () => (watched?.generation === generation ? watched.capture() : undefined),
    traversed() {
      if (!watched || watched.generation !== generation || visit() === watched.id) return;
      const { id, capture } = watched;
      watched = undefined;
      const view = capture();
      if (view) record(id, view);
    },
    watch(capture) {
      const existing = visit();
      const id = existing ?? Math.random().toString(36).slice(2);
      let lost = false;
      if (!existing) {
        if (!write({ ohmailListVisit: id })) return () => {};
      } else {
        const returned = pending(existing);
        if (returned) {
          if (write({ ohmailListVisit: id, ohmailListPosition: returned })) drop(id);
          // The copy was refused: keep the pending place and still watch this visit.
          else lost = true;
        }
      }

      const current = { generation, id, capture, lost };
      watched = current;
      return () => {
        if (watched === current) watched = undefined;
      };
    },
  };
}
