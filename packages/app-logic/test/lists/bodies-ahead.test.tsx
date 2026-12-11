/** @vitest-environment jsdom */
/**
 * THE LETTERS BESIDE THE CURSOR ARE READ AHEAD (`bodies-ahead.ts`): once the browser is idle after the cursor moved,
 * the next three rows the cursor walks toward and the one it came from, as background reads. Never in the press's own
 * work, and only the rows named.
 */
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineContext } from "../../src/engine/context.js";
import { rowsAhead, useBodiesAhead } from "../../src/lists/bodies-ahead.js";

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
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the rows read ahead", () => {
  it("are the next three the way the cursor walks, then the one behind it", () => {
    expect(rowsAhead(ORDER, 2, 1)).toEqual(["d", "e", "f", "b"]);
    expect(rowsAhead(ORDER, 2, -1)).toEqual(["b", "a", "d"]);
    expect(rowsAhead(ORDER, 6, 1)).toEqual(["f"]);
    expect(rowsAhead(ORDER, -1, 1)).toEqual([]);
  });

  it("are asked once the browser is idle after the cursor moved, and follow the way it walks", () => {
    const { rerender } = renderHook(({ cursor }) => useBodiesAhead(ORDER, cursor), {
      wrapper,
      initialProps: { cursor: "c" as string | null },
    });
    expect(asked, "read ahead in the cursor's own work").toEqual([]);
    vi.runAllTimers();
    expect(asked).toEqual([["d", "e", "f", "b"]]);
    rerender({ cursor: "b" });
    rerender({ cursor: "a" });
    vi.runAllTimers();
    expect(asked.at(-1), "a cursor walking up reads up").toEqual(["b"]);
    expect(asked, "a row only passed asked ahead").toHaveLength(2);
    rerender({ cursor: null });
    vi.runAllTimers();
    expect(asked).toHaveLength(2);
  });
});
