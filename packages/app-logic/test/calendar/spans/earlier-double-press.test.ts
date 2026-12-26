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

function setup() {
  const held: ReturnType<typeof deferredLoad>[] = [];
  const load = vi.fn(() => {
    const next = deferredLoad();
    held.push(next);
    return next.done;
  });
  return { held, load };
}

describe("the held edge's double press", () => {
  it("reads one span when a press comes twice before any answer", async () => {
    const { held, load } = setup();
    const edge: HeldEdge = { earlier: "2026-12-01", later: null, load };
    const { result } = renderHook(({ edge: e, viewFirst }: Input) => useEarlier(e, viewFirst), {
      initialProps: { edge, viewFirst: "2026-11-01" } satisfies Input,
    });
    const seen = () => {
      const state = result.current;
      if (state.kind !== "edge") throw new Error("no edge offered");
      return state;
    };
    act(() => {
      seen().press?.();
      seen().press?.();
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ from: "2026-11-01", to: "2026-11-30" });
    expect(seen().busy).toBe(true);
    await act(async () => {
      held[0].resolve(true);
    });
    expect(seen().busy).toBe(false);
    expect(seen().failed).toBe(false);
  });

  it("takes a new press after a settled answer, and clears failed on retry", async () => {
    const { held, load } = setup();
    const edge: HeldEdge = { earlier: "2026-12-01", later: null, load };
    const { result } = renderHook(({ edge: e, viewFirst }: Input) => useEarlier(e, viewFirst), {
      initialProps: { edge, viewFirst: "2026-11-01" } satisfies Input,
    });
    const seen = () => {
      const state = result.current;
      if (state.kind !== "edge") throw new Error("no edge offered");
      return state;
    };
    act(() => seen().press?.());
    await act(async () => {
      held[0].resolve(true);
    });
    act(() => seen().press?.());
    await act(async () => {
      held[1].reject(new Error("the provider said nothing"));
    });
    expect(seen().failed).toBe(true);
    expect(seen().busy).toBe(false);
    act(() => seen().press?.());
    await act(async () => {
      held[2].resolve(true);
    });
    expect(seen().failed).toBe(false);
    expect(seen().busy).toBe(false);
    expect(load).toHaveBeenCalledTimes(3);
  });
});
