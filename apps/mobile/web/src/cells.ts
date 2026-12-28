/**
 * WHAT A PAGE HOLDS OF WHAT NATIVE LAST TOLD IT, as the host contract's signals: a cell (the value, read and
 * subscribed to, set by the bridge's events), and back's handlers, newest first. Both pages stand on these, the
 * scoped page (`signals.ts`) and the door's (`door/handle.ts`). This file imports nothing, so the door's bundle takes
 * it without the scoped page's engine, which `signals.ts` reaches.
 */
import type { BackSignal, Signal } from "@ohmail/app/host";

/** One dispatch: each callback still registered is told once, in insertion order, with the given argument tuple. */
export function dispatchAll<A extends unknown[]>(listeners: ReadonlySet<(...args: A) => void>, ...args: A): void {
  // A snapshot, so a callback that leaves and returns inside this very call is not told twice; a callback
  // that has left is skipped.
  for (const listener of [...listeners]) {
    if (listeners.has(listener)) listener(...args);
  }
}

export function cell<T>(initial: T): Signal<T> & { set(next: T): void } {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    subscribe(changed) {
      listeners.add(changed);
      return () => listeners.delete(changed);
    },
    set(next) {
      value = next;
      dispatchAll(listeners);
    },
  };
}

/** Back's handlers: `took()` asks them newest first, and the first to answer true took it. */
export function backHandlers(): BackSignal & { took(): boolean } {
  const backs = new Set<() => boolean>();
  return {
    subscribe(handle) {
      // A fresh wrapper per subscription: the same function subscribed twice removes only its own registration.
      const wrapper = () => handle();
      backs.add(wrapper);
      return () => void backs.delete(wrapper);
    },
    // A reversed snapshot per gesture: a handler that leaves inside the gesture is skipped, one that joins late waits for the next.
    took: () => [...backs].reverse().some((handle) => backs.has(handle) && handle()),
  };
}
