"use client";

import { scopeSuffix, type StorageScope } from "../storage/scope.js";

/** Asking for a lock is all this needs of the browser's own. */
export interface PressLocks extends Pick<LockManager, "request"> {
  /** Hold a name this tab has just made up, from this moment: nothing to ask, nobody else can have it. */
  own?(name: string, hold: () => Promise<void>): void;
}

/** The browser's locks, or null where a page has none: plain http, an old browser. */
export function pressLocks(): PressLocks | null {
  try {
    // By a cast, as `browser-online` reads the connection: this asks the runtime what it can do, and nothing of the page.
    const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
    return typeof locks?.request === "function" ? locks : null;
  } catch {
    return null;
  }
}

/**
 * WHICH TAB HOLDS A PRESS, BY A LOCK OF THE TAB'S OWN NAME. It is held until the tab lets go or is gone, so the tab
 * that is given it knows that nobody counts down on that name any more. The same pattern as the outbox's owner
 * (`holdOwnerLock` in the engine).
 */
export interface PressOwner {
  readonly name: string;
  /** False where the lock could not be had: refused, or let go before it came. */
  readonly held: Promise<boolean>;
  /** Be told once when the tab of that name is gone. */
  watch(owner: string): void;
  dispose(): void;
}

export function createPressOwner(o: {
  locks: PressLocks;
  scope: StorageScope;
  id: string;
  takeOver: (owner: string) => Promise<void>;
}): PressOwner {
  const name = `ohmail.screener.press.${scopeSuffix(o.scope)}.${o.id}`;
  const watched = new Set<string>();
  const leaving = new AbortController();
  let release: (() => void) | null = null;

  const held = new Promise<boolean>((said) => {
    const hold = (): Promise<void> => {
      said(true);
      return new Promise<void>((done) => {
        release = done;
      });
    };
    try {
      if (o.locks.own) return o.locks.own(name, hold);
      o.locks
        .request(name, { signal: leaving.signal }, () => (leaving.signal.aborted ? said(false) : hold()))
        .then(
          () => said(false),
          () => said(false),
        );
    } catch {
      said(false);
    }
  });

  const takeOver = async (owner: string): Promise<void> => {
    if (leaving.signal.aborted) return;
    try {
      await o.takeOver(owner);
    } catch {
      console.error("ohmail: a press could not be taken over", { class: "screener.press.takeover" });
    }
  };

  return {
    name,
    held,
    watch(owner) {
      if (owner === name || leaving.signal.aborted || watched.has(owner)) return;
      watched.add(owner);
      const over = (): void => {
        watched.delete(owner);
      };
      try {
        o.locks.request(owner, { signal: leaving.signal }, () => takeOver(owner)).then(over, over);
      } catch {
        over();
      }
    },
    dispose() {
      if (leaving.signal.aborted) return;
      leaving.abort();
      release?.();
      release = null;
    },
  };
}
