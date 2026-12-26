/** @vitest-environment jsdom */
/**
 * An empty matching page still has a continuation: after a scan finds nothing yet, a failed later page keeps the
 * cursor so the person can ask again (`whole-find.ts`).
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWholeFind, type WholeFindAnswer } from "../../src/lists/whole-find.js";

vi.mock("../../src/lists/quick-find.js", () => ({
  useQuickState: () => ({ words: "train" }),
  quickTerms: () => ["train"],
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Row {
  readonly id: string;
}

let cursors: (string | null)[] = [];
let pageFor: (cursor: string | null) => WholeFindAnswer<Row> = () => ({
  state: "ready",
  found: true,
  nextCursor: null,
  items: [],
});

const ask = async (q: string, cursor: string | null): Promise<WholeFindAnswer<Row>> => {
  expect(q).toBe("train");
  cursors.push(cursor);
  return pageFor(cursor);
};

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });

beforeEach(() => {
  cursors = [];
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a scan that matched nothing and then lost a page", () => {
  it("keeps the cursor after an empty page so a press can ask again", async () => {
    let calls = 0;
    pageFor = () => {
      calls += 1;
      if (calls === 1) return { state: "ready", found: true, nextCursor: "B", items: [] };
      if (calls === 2) return { state: "failed" };
      return { state: "ready", found: true, nextCursor: null, items: [{ id: "a" }] };
    };
    const { result } = renderHook(() => useWholeFind<Row>("trash", "trash", ask));
    await settle();
    expect(cursors).toEqual([null, "B"]);
    expect(result.current.rows).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.local).toBe(false);
    expect(result.current.done).toBe(false);
    await act(async () => {
      result.current.more();
    });
    expect(cursors).toEqual([null, "B", "B"]);
    expect(result.current.rows.map((r) => r.id)).toEqual(["a"]);
    expect(result.current.done).toBe(true);
  });

  it("says local when the first call fails", async () => {
    pageFor = () => ({ state: "failed" });
    const { result } = renderHook(() => useWholeFind<Row>("trash", "trash", ask));
    await settle();
    expect(result.current.rows).toEqual([]);
    expect(result.current.local).toBe(true);
    expect(result.current.done).toBe(true);
  });
});
