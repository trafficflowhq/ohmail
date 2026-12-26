/** @vitest-environment jsdom */
/**
 * A computer clock that goes back must not keep a stale page alive: a return to the segment whose
 * last ask is IN THE FUTURE still reads, because "fresh" was judged by a clock the reader cannot
 * trust and only ever moves forward.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { JunkPageWire, JunkSweepWire } from "../../src/screener/junk-answers.js";
import { useJunkWindow, type JunkWire } from "../../src/screener/junk-window.js";

afterEach(cleanup);

const page: JunkPageWire = { items: [], mailboxes: [], nextCursor: null };
const preview: JunkSweepWire = { mailboxes: [], movable: 0, pending: false };

let now = 0;

afterEach(() => {
  vi.restoreAllMocks();
});

function mount() {
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const wire: JunkWire = {
    list: vi.fn(async () => page),
    body: vi.fn(),
    rescue: vi.fn(),
    dismissRescue: vi.fn(),
    search: vi.fn(),
    sweepPreview: vi.fn(async () => preview),
    sweepRequest: vi.fn(),
    isGone: () => false,
    codeOf: () => null,
  };
  const view = renderHook(({ on }: { on: boolean }) => useJunkWindow(on, vi.fn(), wire, (key) => key), {
    initialProps: { on: false },
  });
  return { view, wire };
}

it("a return after the clock went back reads the page and the preview again", async () => {
  const probe = mount();
  const seen: Array<[number, number]> = [];
  for (const time of [100000, 105000, 40000]) {
    now = time;
    act(() => probe.view.rerender({ on: true }));
    await act(async () => {});
    expect(probe.view.result.current.phase).toBe("ready");
    seen.push([probe.wire.list.mock.calls.length, probe.wire.sweepPreview.mock.calls.length]);
    act(() => probe.view.rerender({ on: false }));
  }
  // The second visit is inside the fresh window; the third asks at a time BEFORE the last one.
  expect(seen).toEqual([
    [1, 1],
    [1, 1],
    [2, 2],
  ]);
});
