import { describe, expect, it, vi } from "vitest";
import * as store from "@trafficflow/db";
import { queueSection } from "../src/start/queue.js";
import type { WorkerScope } from "../src/start/scope.js";

describe("background work counters", () => {
  it("counts only short writes across drivers and reports the missing part of a batch", () => {
    const warn = vi.fn();
    const before = store.backgroundWriteStats().shortWrites;
    for (const result of [{ rowCount: 2 }, { affectedRows: 2 }, { count: 2 }, [{}, {}]]) {
      expect(store.checkBackgroundWrite("sync_stamp", result, 2, { warn })).toBe(true);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(store.checkBackgroundWrite("sync_stamp", { count: 1 }, 2, { warn })).toBe(false);
    expect(warn).toHaveBeenCalledWith("background_write_short", {
      operation: "sync_stamp", expected: 2, actual: 1, missing: 1,
    });
    expect(store.backgroundWriteStats().shortWrites).toBe(before + 1);
  });

  it("counts every wake but a completed check breaks a mailbox's streak", () => {
    const scope = { config: {}, runtimes: new Map([["busy", { wokenAt: null }], ["stuck", { wokenAt: null }]]) } as unknown as WorkerScope;
    queueSection(scope);
    for (let i = 0; i < 24; i++) {
      scope.noteWake("busy");
      scope.noteCheckCompleted("busy");
      if (i < 12) scope.noteWake("stuck");
    }
    expect(scope.wakeStats()).toEqual({ wakeLoops: 0, wakes: 36 });
    scope.noteWake("stuck");
    expect(scope.wakeStats()).toEqual({ wakeLoops: 1, wakes: 37 });
  });

  it("counts wakes of one attached mailbox across minute boundaries and forgets a burst", () => {
    const scope = { config: {}, runtimes: new Map([["a", { wokenAt: null }], ["b", { wokenAt: null }]]) } as unknown as WorkerScope;
    queueSection(scope);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(59_000);
      for (let i = 0; i < 12; i++) scope.noteWake("a");
      scope.noteWake("b");
      scope.noteWake("gone");
      expect(scope.wakeStats().wakeLoops).toBe(0);
      vi.setSystemTime(61_000);
      scope.noteWake("a");
      expect(scope.wakeStats()).toMatchObject({ wakeLoops: 1, wakes: 14 });
      vi.setSystemTime(121_000);
      expect(scope.wakeStats()).toMatchObject({ wakeLoops: 0, wakes: 14 });
    } finally {
      vi.useRealTimers();
    }
  });
});
