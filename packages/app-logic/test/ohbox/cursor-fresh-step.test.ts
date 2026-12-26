import { describe, expect, it } from "vitest";
import { HELD_REST_MS, stagedCursor, type CursorStaging } from "../../src/ohbox/index.js";

/*
 * After a held step key is let go, a fresh step of the same way rides a frame like any ordinary step, not the rest
 * timer of the held walk; a key still repeating keeps waiting for the rest.
 */

/** A page whose frames and timers run only when the test says so. */
function page() {
  let frames: Array<() => void> = [];
  let timers: Array<{ ms: number; run: () => void }> = [];
  const staging: CursorStaging = {
    afterPaint(run) {
      frames.push(run);
      return () => {
        frames = frames.filter((f) => f !== run);
      };
    },
    after(ms, run) {
      const timer = { ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    },
    now: (run) => run(),
  };
  return {
    staging,
    paint() {
      const due = frames;
      frames = [];
      for (const run of due) run();
    },
    drain() {
      const due = timers;
      timers = [];
      for (const timer of due) timer.run();
    },
    waiting: () => ({ frames: frames.length, timers: timers.map((t) => t.ms) }),
  };
}

function walked() {
  const p = page();
  const committed: string[] = [];
  const cursor = stagedCursor(() => p.staging);
  return { p, committed, cursor, commit: (id: string) => () => committed.push(id) };
}

describe("a fresh step after a held key", () => {
  it("a step of the same way taken as the key is let go rides one frame, not the rest timer", () => {
    const { p, committed, cursor, commit } = walked();
    cursor.key(1, true);
    cursor.stage("b", commit("b"), 1);
    cursor.key(1, false);
    cursor.stage("c", commit("c"), 1);
    cursor.rest();
    expect(committed).toEqual([]);
    expect(p.waiting()).toEqual({ frames: 1, timers: [] });
    p.paint();
    expect(committed).toEqual(["c"]);
    expect(cursor.read()).toBeNull();
    p.drain();
    expect(committed).toEqual(["c"]);
  });

  it("a key still repeating waits for the rest before the frame it rides", () => {
    const { p, committed, cursor, commit } = walked();
    cursor.key(1, true);
    cursor.stage("b", commit("b"), 1);
    cursor.key(1, true);
    cursor.stage("c", commit("c"), 1);
    expect(p.waiting()).toEqual({ frames: 0, timers: [HELD_REST_MS] });
    cursor.rest();
    expect(p.waiting()).toEqual({ frames: 1, timers: [] });
    p.paint();
    expect(committed).toEqual(["c"]);
  });
});
