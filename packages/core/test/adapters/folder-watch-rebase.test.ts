import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderChangeGate } from "../../src/adapters/imap-notify.js";

describe("the folder gate when the clock moves back", () => {
  let clock: number;
  let wakes: number;
  const gate = () => new FolderChangeGate({
    ignore: () => false,
    ownWrite: () => false,
    onChange: () => { wakes++; },
    now: () => clock,
    burst: 1,
    debounceMs: 10,
    refillMs: 3_000,
  });
  beforeEach(() => {
    vi.useFakeTimers();
    clock = 3_600_000;
    wakes = 0;
  });
  afterEach(() => { vi.useRealTimers(); });

  it("measures the capped wait from the new time after an hour rolls back", () => {
    const g = gate();
    g.notice({ path: "Work", messages: 1 });
    vi.advanceTimersByTime(10);
    expect(wakes).toBe(1);
    clock = 0;
    g.notice({ path: "Work", messages: 2 });
    vi.advanceTimersByTime(10);
    expect(wakes).toBe(1); // the rollback itself grants nothing
    clock = 2_999;
    vi.advanceTimersByTime(2_999);
    expect(wakes).toBe(1);
    clock = 3_000;
    vi.advanceTimersByTime(1);
    expect(wakes).toBe(2);
  });

  it("grants one catch-up after a rollback, however many updates arrive while capped", () => {
    const g = gate();
    g.notice({ path: "Work", messages: 1 });
    vi.advanceTimersByTime(10);
    expect(wakes).toBe(1);
    clock = 0;
    g.notice({ path: "Work", messages: 2 });
    vi.advanceTimersByTime(10); // capped, and one wait is armed
    g.notice({ path: "Archive", messages: 1 }); // pending already, so no second wait
    clock = 3_000;
    vi.advanceTimersByTime(3_000);
    expect(wakes).toBe(2);
    vi.advanceTimersByTime(4_000_000);
    expect(wakes).toBe(2); // the catch-up happened once and no more
  });

  it("keeps no wake after a close while the capped wait is pending", () => {
    const g = gate();
    g.notice({ path: "Work", messages: 1 });
    vi.advanceTimersByTime(10);
    clock = 0;
    g.notice({ path: "Work", messages: 2 });
    vi.advanceTimersByTime(10); // capped, wait pending
    g.close();
    vi.advanceTimersByTime(4_000_000);
    expect(wakes).toBe(1);
  });

  it("still replenishes normally when the time moves forward", () => {
    const g = gate();
    g.notice({ path: "Work", messages: 1 });
    vi.advanceTimersByTime(10);
    expect(wakes).toBe(1);
    g.notice({ path: "Work", messages: 2 });
    vi.advanceTimersByTime(10); // capped, one refill away
    clock = 3_603_000;
    vi.advanceTimersByTime(3_000);
    expect(wakes).toBe(2);
  });
});