/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStreamWindow } from "../../src/lists/stream-window.js";

/** The latest frame callback the hook asked for; run it to trigger the after-paint sample. */
let frame: FrameRequestCallback | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  frame = null;
  vi.stubGlobal("innerHeight", 636);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const many = (count: number): string[] => Array.from({ length: count }, (_, i) => `card-${i}`);

function mount(ids: string[]) {
  const root = document.createElement("div");
  Object.defineProperty(root, "clientHeight", { value: 636 });
  root.scrollTop = 0;
  const h = renderHook(({ list }) => useStreamWindow({ ids: list, getRoot: () => root }), {
    initialProps: { list: ids },
  });
  return h;
}

/** Run the frame the hook last scheduled, then its timer — the after-paint sample. */
function paintSample() {
  const run = frame;
  frame = null;
  act(() => {
    run?.(0);
    vi.advanceTimersByTime(0);
  });
}

describe("a jump whose pile shrinks underneath it", () => {
  it("mounts the whole shrunken result when the pinned index is gone", () => {
    const h = mount(many(100));
    act(() => h.result.current.ensure(80));
    h.rerender({ list: many(5) });
    paintSample();
    expect(h.result.current.start).toBe(0);
    expect(h.result.current.end).toBe(5);
    expect(h.result.current.padTopPx).toBe(0);
  });

  it("does the same for a result of just two cards", () => {
    const h = mount(many(100));
    act(() => h.result.current.ensure(80));
    h.rerender({ list: many(2) });
    paintSample();
    expect(h.result.current.start).toBe(0);
    expect(h.result.current.end).toBe(2);
    expect(h.result.current.padTopPx).toBe(0);
  });

  it("still holds the window for a jump whose pile is unchanged", () => {
    const h = mount(many(100));
    act(() => h.result.current.ensure(80));
    paintSample();
    const { start, end } = h.result.current;
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThanOrEqual(80);
    expect(end).toBeGreaterThan(80);
  });
});
