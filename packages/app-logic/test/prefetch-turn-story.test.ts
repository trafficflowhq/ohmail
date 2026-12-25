/** @vitest-environment jsdom */
/**
 * Rows passed on the way down are not fetched after turning up the list or leaving it (bodies-ahead.ts): the cursor
 * walks, clears and unmounts before any idle callback fires, so only the newest direction is ever read ahead. The
 * turns are drawn from a fixed seed so a failure names the seed and the step that broke.
 */
import type { ContextType, ReactNode } from "react";
import { createElement } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EngineContext } from "../src/engine/context.js";
import { useBodiesAhead } from "../src/lists/bodies-ahead.js";

const ROWS = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

type Deadline = { timeRemaining: () => number; didTimeout: boolean };
type IdleRun = (deadline: Deadline) => void;
type IdleHost = {
  requestIdleCallback?: (run: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

const idleHost = globalThis as unknown as IdleHost;
const savedRequest = idleHost.requestIdleCallback;
const savedCancel = idleHost.cancelIdleCallback;

let live: Map<number, IdleRun>;
let calls: string[][];

const engine = { bodiesAhead: (ids: string[]) => void calls.push(ids) };
const binding = { engine } as unknown as ContextType<typeof EngineContext>;
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(EngineContext.Provider, { value: binding }, children);

beforeEach(() => {
  calls = [];
  live = new Map();
  let nextHandle = 1;
  idleHost.requestIdleCallback = (run) => {
    const handle = nextHandle++;
    live.set(handle, run);
    return handle;
  };
  idleHost.cancelIdleCallback = (handle) => void live.delete(handle);
});

afterEach(() => {
  cleanup();
  idleHost.requestIdleCallback = savedRequest;
  idleHost.cancelIdleCallback = savedCancel;
});

/** Removes the one live idle callback and invokes it with an idle deadline. */
function flush(): void {
  expect(live.size, "one idle callback lives at a time").toBe(1);
  for (const [handle, run] of live) {
    live.delete(handle);
    run({ timeRemaining: () => 50, didTimeout: false });
  }
}

describe("the turn before background reads", () => {
  it("fetches only the newest direction after turning up, and down again after", () => {
    const view = renderHook(({ cursor }) => useBodiesAhead(ROWS, cursor), {
      wrapper,
      initialProps: { cursor: null as string | null },
    });
    // Down two, then up one, all before idle.
    view.rerender({ cursor: ROWS[2] });
    view.rerender({ cursor: ROWS[4] });
    view.rerender({ cursor: ROWS[3] });
    expect(calls, "nothing is fetched before the browser is idle").toEqual([]);
    expect(live.size, "the newest turn leaves one callback").toBe(1);
    flush();
    expect(calls, "up: the three preceding, nearest first, then the one following").toEqual([
      ["c", "b", "a", "e"],
    ]);
    // Down two from where the list stands, then flush.
    view.rerender({ cursor: ROWS[5] });
    flush();
    expect(calls, "down: the next three in range, then the one before").toEqual([
      ["c", "b", "a", "e"],
      ["g", "h", "i", "e"],
    ]);
  });

  it("asks nothing when the list is left or the view unmounts, and holds the outermost starts", () => {
    const view = renderHook(({ cursor }) => useBodiesAhead(ROWS, cursor), {
      wrapper,
      initialProps: { cursor: null as string | null },
    });
    view.rerender({ cursor: ROWS[ROWS.length - 1] });
    view.rerender({ cursor: null });
    expect(live.size, "clearing before idle leaves no callback").toBe(0);
    view.rerender({ cursor: ROWS[0] });
    expect(live.size, "the first row schedules one callback").toBe(1);
    view.unmount();
    expect(live.size, "unmounting cancels the callback").toBe(0);
    expect(calls, "no call was made").toEqual([]);

    const zero = renderHook(({ cursor }) => useBodiesAhead(ROWS, cursor), {
      wrapper,
      initialProps: { cursor: null as string | null },
    });
    zero.rerender({ cursor: ROWS[0] });
    zero.rerender({ cursor: ROWS[2] });
    zero.rerender({ cursor: ROWS[1] });
    flush();

    const four = renderHook(({ cursor }) => useBodiesAhead(ROWS, cursor), {
      wrapper,
      initialProps: { cursor: null as string | null },
    });
    four.rerender({ cursor: ROWS[4] });
    four.rerender({ cursor: ROWS[6] });
    four.rerender({ cursor: ROWS[5] });
    flush();
    expect(calls, "start zero reads only what exists, start four the full three").toEqual([
      ["a", "c"],
      ["e", "d", "c", "g"],
    ]);
  });

  it("draws each turn from a fixed seed and fetches only the newest direction", () => {
    let seed = 127;
    for (let step = 0; step < 24; step++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const start = Math.floor((seed / 4294967296) * 5);
      const where = `seed ${seed}, step ${step}`;
      calls = [];
      const view = renderHook(({ cursor }) => useBodiesAhead(ROWS, cursor), {
        wrapper,
        initialProps: { cursor: null as string | null },
      });
      view.rerender({ cursor: ROWS[start] });
      view.rerender({ cursor: ROWS[start + 2] });
      view.rerender({ cursor: ROWS[start + 1] });
      expect(calls, `${where}: nothing before idle`).toEqual([]);
      expect(live.size, `${where}: one callback lives`).toBe(1);
      flush();
      const at = start + 1;
      const expected = [ROWS[at - 1], ROWS[at - 2], ROWS[at - 3], ROWS[at + 1]].filter(
        (id) => id !== undefined,
      );
      expect(calls, `${where}: only the way back`).toEqual([expected]);
      view.unmount();
    }
  });
});
