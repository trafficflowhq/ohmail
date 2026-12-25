/** @vitest-environment jsdom */
/**
 * A FOLDER WALK THAT LOSES A LATER PAGE KEEPS WHAT THE FIRST PAGE FOUND (`whole-find.ts`): once letters are in hand,
 * a failed or missing page leaves them shown and stops walking on its own; the person may ask for the next page.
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
  readonly label: string;
}

const row = (id: string, label: string): Row => ({ id, label });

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

describe("a walk that loses a later page", () => {
  it("keeps the first page's hits and lets a press ask again", async () => {
    let calls = 0;
    pageFor = () => {
      calls += 1;
      if (calls === 1) {
        return {
          state: "ready",
          found: true,
          nextCursor: "the next page",
          items: [row("hit", "the first match")],
        };
      }
      if (calls === 2) return { state: "failed" };
      return {
        state: "ready",
        found: true,
        nextCursor: null,
        items: [row("last", "the later match")],
      };
    };
    const { result } = renderHook(() => useWholeFind<Row>("folder", "Box", ask));
    await settle();
    expect(result.current.rows.map((r) => r.id)).toEqual(["hit"]);
    expect(result.current.loading).toBe(false);
    expect(result.current.done).toBe(false);
    expect(result.current.local).toBe(false);
    expect(cursors).toEqual([null, "the next page"]);
    await act(async () => {
      result.current.more();
    });
    expect(cursors).toEqual([null, "the next page", "the next page"]);
    expect(result.current.rows.map((r) => r.id)).toEqual(["hit", "last"]);
    expect(result.current.done).toBe(true);
  });

  it("says local when the first call cannot be answered", async () => {
    pageFor = () => ({ state: "unavailable" });
    const { result } = renderHook(() => useWholeFind<Row>("folder", "Box", ask));
    await settle();
    expect(result.current.rows).toEqual([]);
    expect(result.current.local).toBe(true);
    expect(result.current.done).toBe(true);
  });
});
