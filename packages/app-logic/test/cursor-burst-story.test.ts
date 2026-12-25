/*
 * A walk over letters stages each row ahead of the selection; only the last row reached before the frame is
 * painted, or before another key, is ever selected. The host here keeps its frame and delayed callbacks by
 * handle so the test decides when each one runs.
 */
import { describe, expect, it } from "vitest";
import { HELD_REST_MS, stagedCursor, type CursorStaging } from "../src/ohbox/staged-cursor.js";

/** A host that holds frame and delayed callbacks by handle, and answers a cancellation by removing them. */
function fakeHost() {
  const frames = new Map<number, () => void>();
  const delays = new Map<number, { ms: number; run: () => void }>();
  let next = 0;
  const staging: CursorStaging = {
    afterPaint(run) {
      const handle = ++next;
      frames.set(handle, run);
      return () => {
        frames.delete(handle);
      };
    },
    after(ms, run) {
      const handle = ++next;
      delays.set(handle, { ms, run });
      return () => {
        delays.delete(handle);
      };
    },
    now(run) {
      run();
    },
  };
  return {
    staging,
    /** Run every frame callback still held, once each. */
    paint() {
      const due = [...frames.values()];
      frames.clear();
      for (const run of due) run();
    },
    /** Run every delayed callback still held, once each. */
    drain() {
      const due = [...delays.values()];
      delays.clear();
      for (const entry of due) entry.run();
    },
    pending: () => ({ frames: frames.size, delays: [...delays.values()].map((entry) => entry.ms) }),
  };
}

function freshCursor() {
  const host = fakeHost();
  const committed: string[] = [];
  const cursor = stagedCursor(() => host.staging);
  return { cursor, host, committed, select: (id: string) => () => committed.push(id) };
}

describe("a burst of steps selects only the letter reached last", () => {
  it("keeps one pending frame over a burst and selects the last letter when it paints", () => {
    const { cursor, host, committed, select } = freshCursor();
    const ids = ["alpha", "bravo", "charlie", "delta", "echo"];
    cursor.key(1, false);
    for (const id of ids) cursor.stage(id, select(id), 1);
    expect(host.pending()).toEqual({ frames: 1, delays: [] });
    expect(cursor.read()).toBe("echo");
    expect(committed).toEqual([]);
    host.paint();
    expect(committed).toEqual(["echo"]);
    expect(cursor.read()).toBeNull();
  });

  it("holds over many drawn bursts from a fixed seed", () => {
    let seed = 127;
    const draw = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * limit);
    };
    for (let step = 0; step < 24; step++) {
      const start = seed;
      const length = 2 + draw(8);
      const mark = draw(length);
      const ids = Array.from({ length }, (_, index) => `row-${index}`);
      const { cursor, host, committed, select } = freshCursor();
      try {
        cursor.key(1, false);
        for (const [index, id] of ids.entries()) {
          // A repeat of the same step mid-burst must not complete or reschedule.
          if (index === mark) cursor.key(1, false);
          cursor.stage(id, select(id), 1);
        }
        expect(host.pending()).toEqual({ frames: 1, delays: [] });
        expect(cursor.read()).toBe(ids[ids.length - 1]);
        expect(committed).toEqual([]);
        host.paint();
        expect(committed).toEqual([ids[ids.length - 1]]);
        expect(cursor.read()).toBeNull();
      } catch (error) {
        throw new Error(`seed ${start} step ${step}: ${String(error)}`);
      }
    }
  });

  it("waits for a held key to rest, then needs just one frame", () => {
    for (const finish of ["flush", "key"] as const) {
      const { cursor, host, committed, select } = freshCursor();
      const ids = ["echo", "delta", "charlie", "bravo", "alpha"];
      cursor.key(-1, true);
      for (const id of ids) {
        cursor.key(-1, true);
        cursor.stage(id, select(id), -1);
      }
      expect(host.pending()).toEqual({ frames: 0, delays: [HELD_REST_MS] });
      cursor.rest();
      expect(host.pending()).toEqual({ frames: 1, delays: [] });
      if (finish === "flush") cursor.flush();
      else cursor.key(0, false);
      expect(committed).toEqual(["alpha"]);
      expect(cursor.read()).toBeNull();
    }
  });

  it("selects nothing after a drop, and a host-less stage commits at once", () => {
    const { cursor, host, committed, select } = freshCursor();
    cursor.key(1, true);
    cursor.stage("alpha", select("alpha"), 1);
    cursor.drop();
    expect(cursor.read()).toBeNull();
    host.paint();
    host.drain();
    expect(committed).toEqual([]);
    expect(cursor.read()).toBeNull();

    const bare = stagedCursor(() => null);
    bare.stage("solo", () => committed.push("solo"));
    expect(committed).toEqual(["solo"]);
    expect(bare.read()).toBeNull();
  });
});
