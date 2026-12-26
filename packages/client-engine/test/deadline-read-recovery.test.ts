import { describe, expect, it, vi } from "vitest";
import { createSessionReask, type DrainDoor, type StoreReadSource } from "../src/session-reask.js";
import { errorClassOf } from "../src/engine/server-wire.js";

/**
 * A native fetch timeout aborts as a `DOMException` named `TimeoutError`, which `errorClassOf`
 * reads as the bare class `TimeoutError`. That is the wire failing — no answer reached us — so a
 * drain that completes must ask the read again; a `TimeoutError` carrying a status is an answer.
 */
const timeoutError = new DOMException("", "TimeoutError");

function fixture(cause: string) {
  const reask = vi.fn();
  let completed = 0;
  let drainCb: (() => void) | null = null;
  const drains: DrainDoor = {
    completed: () => completed,
    subscribe: (cb) => { drainCb = cb; return () => { drainCb = null; }; },
  };
  const read: StoreReadSource = {
    subscribe: () => () => undefined,
    cause: () => cause,
    answered: () => false,
    reask,
    drains,
  };
  const detach = createSessionReask(null, read).attach();
  return {
    reask,
    /** One drain completes. */
    complete: () => { completed += 1; },
    /** The engine says so. */
    notify: () => { drainCb?.(); },
    detach,
  };
}

describe("a native timeout on a store read is asked again when the server answers again", () => {
  it("the first drain after a DOMException timeout asks once, and a repeat at the same count does not", () => {
    const f = fixture(errorClassOf(timeoutError));
    try {
      expect(errorClassOf(timeoutError), "control: the class is the bare name").toBe("TimeoutError");
      f.complete();
      f.notify();
      f.notify();
      expect(f.reask).toHaveBeenCalledTimes(1);
    } finally {
      f.detach();
    }
  });

  it("a timeout that carries a status is an answer, never asked again on a drain", () => {
    const f = fixture("TimeoutError 503");
    try {
      f.complete();
      f.notify();
      f.notify();
      expect(f.reask).not.toHaveBeenCalled();
    } finally {
      f.detach();
    }
  });
});