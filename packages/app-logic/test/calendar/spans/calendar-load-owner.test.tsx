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
  readonly later?: boolean;
}

describe("the held edge's load", () => {
  it("leaves an old edge's result on its own edge", async () => {
    const held: ReturnType<typeof deferredLoad>[] = [];
    const load = vi.fn(() => {
      const next = deferredLoad();
      held.push(next);
      return next.done;
    });
    const edge: HeldEdge = { earlier: "2026-12-01", later: null, load };
    const { result, rerender } = renderHook(
      ({ edge: e, viewFirst, later }: Input) => useEarlier(e, viewFirst, later),
      { initialProps: { edge, viewFirst: "2026-09-01" } satisfies Input },
    );
    const seen = () => {
      const state = result.current;
      if (state.kind !== "edge") throw new Error("no edge offered");
      return state;
    };
    expect(seen().from).toBe("2026-12-01");
    expect(seen().busy).toBe(false);
    act(() => seen().press?.());
    expect(load).toHaveBeenCalledWith({ from: "2026-09-01", to: "2026-11-30" });
    expect(seen().busy).toBe(true);

    const moved: HeldEdge = { earlier: "2026-10-01", later: null, load };
    rerender({ edge: moved, viewFirst: "2026-09-01" });
    expect(seen().busy).toBe(false);
    expect(seen().failed).toBe(false);

    act(() => seen().press?.());
    expect(load).toHaveBeenLastCalledWith({ from: "2026-09-01", to: "2026-09-30" });
    expect(seen().busy).toBe(true);

    await act(async () => {
      held[0].resolve(false);
    });
    expect(seen().busy).toBe(true);
    expect(seen().failed).toBe(false);

    await act(async () => {
      held[1].resolve(true);
    });
    expect(seen().busy).toBe(false);
    expect(seen().failed).toBe(false);
  });

  it("drops a failure when the direction or the edge moves", async () => {
    const held: ReturnType<typeof deferredLoad>[] = [];
    const load = vi.fn(() => {
      const next = deferredLoad();
      held.push(next);
      return next.done;
    });
    const edge: HeldEdge = { earlier: "2026-12-01", later: "2026-12-01", load };
    const { result, rerender } = renderHook(
      ({ edge: e, viewFirst, later }: Input) => useEarlier(e, viewFirst, later),
      { initialProps: { edge, viewFirst: "2026-09-01" } satisfies Input },
    );
    const seen = () => {
      const state = result.current;
      if (state.kind !== "edge") throw new Error("no edge offered");
      return state;
    };
    act(() => seen().press?.());
    await act(async () => {
      held[0].reject(new Error("the provider said nothing"));
    });
    expect(seen().failed).toBe(true);
    expect(seen().busy).toBe(false);

    rerender({ edge, viewFirst: "2027-01-15", later: true });
    expect(seen().busy).toBe(false);
    expect(seen().failed).toBe(false);

    act(() => seen().press?.());
    expect(load).toHaveBeenLastCalledWith({ from: "2026-12-02", to: "2027-01-15" });
  });
});
