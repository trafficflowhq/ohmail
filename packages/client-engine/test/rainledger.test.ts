import { describe, expect, it, vi } from "vitest";
import { createSessionReask, type StoreReadSource } from "../src/index.js";

/**
 * A drain completing while History is still loading must not spend a re-ask: the count is remembered
 * even while the read has no failure cause, so a drain that completed before the failure never
 * re-triggers a re-ask afterwards.
 */
function makeRead() {
  let cause: string | null = null;
  let count = 0;
  const drainSubs = new Set<() => void>();
  const readSubs = new Set<() => void>();
  const reask = vi.fn();
  const read: StoreReadSource = {
    subscribe: (cb) => { readSubs.add(cb); return () => { readSubs.delete(cb); }; },
    cause: () => cause,
    answered: () => false,
    reask,
    drains: {
      completed: () => count,
      subscribe: (cb) => { drainSubs.add(cb); return () => { drainSubs.delete(cb); }; },
    },
  };
  return {
    read, reask,
    setCause: (c: string | null) => { cause = c; },
    setCount: (n: number) => { count = n; },
    notifyDrains: () => { for (const cb of [...drainSubs]) cb(); },
    notifyRead: () => { for (const cb of [...readSubs]) cb(); },
  };
}

const offline = "network failure: TypeError: Failed to fetch";

describe("a drain that completed while History was loading", () => {
  it("spends no re-ask on a drain counted before the failure", () => {
    const t = makeRead();
    const stop = createSessionReask(null, t.read).attach();
    try {
      t.setCount(1);
      t.notifyDrains(); // a drain completed while the cause is still null
      t.setCause(offline);
      t.notifyRead();
      t.notifyDrains(); // the same count again
      expect(t.reask).toHaveBeenCalledTimes(0);
    } finally {
      stop();
    }
  });

  it("asks once for the first count newer than the failure, and not again at the same count", () => {
    const t = makeRead();
    const stop = createSessionReask(null, t.read).attach();
    try {
      t.setCause(offline);
      t.setCount(2);
      t.notifyDrains();
      t.notifyDrains();
      expect(t.reask).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });
});