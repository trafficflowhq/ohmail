/** @vitest-environment jsdom */
/**
 * Leaving the list's words while an answer is in flight: the walk stops asking after the answer it already got
 * (`whole-find.ts`). Nothing is asserted about SQL or elapsed time — only the calls and the answers.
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

/** One page each: two matches, each id six hundred below the last, with the cursor after the page. */
const PAGES: readonly [string | null, readonly string[], string | null][] = [
  [null, ["4800", "4200"], "3801"],
  ["3801", ["3600", "3000"], "2601"],
  ["2601", ["2400", "1800"], "1401"],
  ["1401", ["1200", "600"], "201"],
];

const pageFor = (cursor: string | null): WholeFindAnswer<Row> => {
  const page = PAGES.find(([at]) => at === cursor);
  if (page === undefined) return { state: "ready", found: true, items: [], nextCursor: null };
  return { state: "ready", found: true, items: page[1].map((id) => ({ id })), nextCursor: page[2] };
};

let cursors: (string | null)[] = [];
let release: (() => void) | null = null;
let hold = false;

const ask = (q: string, cursor: string | null): Promise<WholeFindAnswer<Row>> => {
  expect(q).toBe("train");
  cursors.push(cursor);
  if (hold && cursors.length === 1) {
    return new Promise((resolve) => {
      release = () => resolve(pageFor(cursor));
    });
  }
  return Promise.resolve(pageFor(cursor));
};

/** Let the chained page promises run out; fake timers make this microtasks only, no waiting by time. */
const drain = async () => {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
};

beforeEach(() => {
  cursors = [];
  release = null;
  hold = false;
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("leaving the list's search", () => {
  it("asks nothing after the first answer once the hook has been left", async () => {
    hold = true;
    const { unmount } = renderHook(() => useWholeFind<Row>("trash", "trash", ask));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(cursors).toEqual([null]);
    await act(async () => {
      unmount();
      release?.();
      await drain();
    });
    expect(cursors).toEqual([null]);
  });

  it("keeps walking while mounted and stops at the page limit", async () => {
    const { result } = renderHook(() => useWholeFind<Row>("trash", "trash", ask));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
      await drain();
    });
    expect(cursors).toEqual([null, "3801", "2601", "1401"]);
    expect(result.current.rows.map((r) => r.id)).toEqual(PAGES.flatMap(([, ids]) => ids));
    expect(result.current.loading).toBe(false);
    expect(result.current.done).toBe(false);
  });
});
