/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEarlier } from "../../../src/calendar/spans/earlier.js";
import type { HeldEdge } from "../../../src/calendar/spans/view.js";

afterEach(cleanup);

/** A load promise the test settles by hand, with a result or a failure of its choosing. */
function deferredLoad() {
  let resolve: (ok: boolean) => void = () => {};
  let reject: (why: Error) => void = () => {};
  const done = new Promise<boolean>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { done, resolve, reject };
}

interface Input {
  readonly edge: HeldEdge;
  readonly viewFirst: string;
}

describe("scrolling within one span", () => {
  it("keeps one load and one result when the view scrolls inside the same span", async () => {
    const held: ReturnType<typeof deferredLoad>[] = [];
    const load = vi.fn(() => {
      const next = deferredLoad();
      held.push(next);
      return next.done;
    });
    const edge: HeldEdge = { earlier: "2026-12-01", later: null, load };
    const { result, rerender } = renderHook(({ edge: e, viewFirst }: Input) => useEarlier(e, viewFirst), {
      initialProps: { edge, viewFirst: "2026-11-16" } satisfies Input,
    });
    const seen = () => {
      const state = result.current;
      if (state.kind !== "edge") throw new Error("no edge offered");
      return state;
    };
    act(() => seen().press?.());
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ from: "2026-11-03", to: "2026-11-30" });
    expect(seen().busy).toBe(true);

    rerender({ edge, viewFirst: "2026-11-23" });
    expect(seen().busy).toBe(true);
    act(() => seen().press?.());
    expect(load).toHaveBeenCalledTimes(1);

    await act(async () => {
      held[0].resolve(false);
    });
    expect(seen().failed).toBe(true);
    expect(seen().busy).toBe(false);
  });

  it("drops the failure when the scroll reaches different days", async () => {
    const held: ReturnType<typeof deferredLoad>[] = [];
    const load = vi.fn(() => {
      const next = deferredLoad();
      held.push(next);
      return next.done;
    });
    const edge: HeldEdge = { earlier: "2026-12-01", later: null, load };
    const { result, rerender } = renderHook(({ edge: e, viewFirst }: Input) => useEarlier(e, viewFirst), {
      initialProps: { edge, viewFirst: "2026-11-16" } satisfies Input,
    });
    const seen = () => {
      const state = result.current;
      if (state.kind !== "edge") throw new Error("no edge offered");
      return state;
    };
    act(() => seen().press?.());
    await act(async () => {
      held[0].resolve(false);
    });
    expect(seen().failed).toBe(true);

    rerender({ edge, viewFirst: "2026-10-26" });
    expect(seen().busy).toBe(false);
    expect(seen().failed).toBe(false);
  });
});
