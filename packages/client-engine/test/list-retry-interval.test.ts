import { describe, expect, it, vi } from "vitest";
import { askFaultOf, Reasks } from "../src/attachment-reask.js";
import { MutationRejectedError } from "../src/types.js";

const HELD_ID = "letter-held";
const offline = askFaultOf(new MutationRejectedError("offline", { code: "network", retryable: true }));

/** One outage under a sync every eight seconds that the server answers; every ask fails at once. */
function outage() {
  const start = Date.UTC(2026, 0, 5);
  let now = start;
  const reasks = new Reasks(() => now);
  const at: number[] = [];
  let up = false;
  const again = vi.fn(() => {
    at.push((now - start) / 1_000);
    if (up) reasks.forget(HELD_ID);
    else reasks.failed(HELD_ID, offline, again);
  });
  const syncs = (n: number): void => { for (let i = 0; i < n; i += 1) { now += 8_000; reasks.answered(); reasks.due(); } };
  return { reasks, again, at, syncs, fail: () => reasks.failed(HELD_ID, offline, again), recover: () => { up = true; } };
}

describe("attachment re-ask during a slow outage", () => {
  it("answered syncs take one ask early and never the ones after it, so the episode stops at three re-asks", () => {
    const { again, at, syncs, fail } = outage();
    fail();
    syncs(100);
    expect(again).toHaveBeenCalledTimes(3);
    expect(at).toEqual([8, 72, 312]);
  });

  it("an answer resets the count, so one fresh failure asks once more", () => {
    const { reasks, again, syncs, fail, recover } = outage();
    fail();
    syncs(100);
    expect(again).toHaveBeenCalledTimes(3);
    reasks.forget(HELD_ID);
    recover();
    fail();
    syncs(100);
    expect(again).toHaveBeenCalledTimes(4);
  });

  it("a line lost and found lets what waits go at once, without giving it more asks", () => {
    const { reasks, again, at, syncs, fail } = outage();
    fail();
    syncs(1);
    expect(at).toEqual([8]);
    reasks.lineLost();
    syncs(1);
    expect(at).toEqual([8, 16]);
    reasks.lineLost();
    syncs(1);
    reasks.lineLost();
    syncs(100);
    expect(again).toHaveBeenCalledTimes(3);
  });
});
