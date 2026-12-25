/** @vitest-environment jsdom */
/**
 * After a list refresh the cursor keeps the way it walked, so the refresh re-asks the same rows instead of
 * flipping the window to the other side of the cursor.
 */
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineContext } from "../../src/engine/context.js";
import { useBodiesAhead } from "../../src/lists/bodies-ahead.js";

const ORDER = ["a", "b", "c", "d", "e", "f", "g"];
let asked: string[][] = [];
const engine = { bodiesAhead: (ids: string[]) => void asked.push(ids) };
const binding = { engine } as unknown as React.ContextType<typeof EngineContext>;
const wrapper = ({ children }: { children: ReactNode }) => (
  <EngineContext.Provider value={binding}>{children}</EngineContext.Provider>
);

beforeEach(() => {
  asked = [];
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.stubGlobal("cancelIdleCallback", undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the read-ahead window across a list refresh", () => {
  it("keeps the way the cursor walked when the same cursor survives the refresh", () => {
    const { rerender } = renderHook(({ cursor, order }) => useBodiesAhead(order, cursor), {
      wrapper,
      initialProps: { cursor: "e" as string | null, order: ORDER },
    });
    rerender({ cursor: "d", order: ORDER });
    rerender({ cursor: "d", order: [...ORDER] });
    vi.advanceTimersByTime(200);
    expect(asked, "one request, still reading up").toEqual([["c", "b", "a", "e"]]);
  });

  it("reads forward again once the cursor moves back past the refresh point", () => {
    const { rerender } = renderHook(({ cursor, order }) => useBodiesAhead(order, cursor), {
      wrapper,
      initialProps: { cursor: "e" as string | null, order: ORDER },
    });
    rerender({ cursor: "d", order: ORDER });
    rerender({ cursor: "d", order: [...ORDER] });
    vi.advanceTimersByTime(200);
    expect(asked).toEqual([["c", "b", "a", "e"]]);
    rerender({ cursor: "e", order: [...ORDER] });
    vi.advanceTimersByTime(200);
    expect(asked.at(-1)).toEqual(["f", "g", "d"]);
    expect(asked).toHaveLength(2);
  });
});
