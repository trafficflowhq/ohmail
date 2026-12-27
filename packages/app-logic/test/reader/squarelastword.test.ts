/** @vitest-environment jsdom */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThreadWalk } from "../../src/reader/thread-walk.js";
import { createThreadWalkChannel } from "../../src/reading/thread-walk-channel.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * A queued press for a square a column with no height could not land: once it has room, the press must enter
 * once, and the owed press must still land where the walk left the reader when no jump came from the column.
 */

const messages = [
  { id: "a", unread: false },
  { id: "b", unread: false },
] as EngineMessage[];

function world() {
  const scroller = document.createElement("div");
  let height = 0;
  Object.defineProperty(scroller, "clientHeight", { get: () => height });
  Object.defineProperty(scroller, "scrollHeight", { value: 1600 });
  const bands: Array<[string, number, number]> = [
    ["a", 0, 500],
    ["b", 500, 1300],
  ];
  for (const [id, top, bottom] of bands) {
    const letter = document.createElement("div");
    letter.setAttribute("data-conv-id", id);
    letter.setAttribute("data-body-ready", "");
    letter.getBoundingClientRect = () => {
      const t = top - scroller.scrollTop;
      const b = bottom - scroller.scrollTop;
      return new DOMRect(0, t, 400, b - t);
    };
    scroller.append(letter);
  }
  return {
    scroller,
    grow: (h: number): void => {
      height = h;
    },
  };
}

function open(w: ReturnType<typeof world>) {
  const channel = createThreadWalkChannel();
  channel.pending = "a";
  const onEnter = vi.fn();
  const walk = renderHook(() =>
    useThreadWalk({ scroller: w.scroller, messages, openedId: "b", channel, onEnter }),
  ).result;
  return { channel, onEnter, walk };
}

describe("a queued square press while the column opens", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("takes one column press once: no second entry from the queued one", () => {
    const w = world();
    const { channel, onEnter, walk } = open(w);
    w.grow(400);
    act(() => {
      expect(walk.current.jump(1)).toBe(true);
    });
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(walk.current.here).toBe(1);
    expect(channel.pending).toBeNull();
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  it("keeps the queued press when the column had no room, and lands it once", () => {
    const w = world();
    const { channel, onEnter, walk } = open(w);
    act(() => {
      expect(walk.current.jump(1)).toBe(false);
    });
    expect(channel.pending).toBe("a");
    w.grow(400);
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(walk.current.here).toBe(0);
    expect(channel.pending).toBeNull();
    expect(onEnter).toHaveBeenCalledTimes(1);
  });
});
