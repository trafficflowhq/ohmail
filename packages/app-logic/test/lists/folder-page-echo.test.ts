/** @vitest-environment jsdom */
/**
 * A READY FOLDER PAGE THAT REPEATS A LETTER SHOWS IT ONCE (`whole-find.ts`): a row already held, within the page or
 * across pages, is no new match — the first row object stands, and only fresh rows spend the automatic page
 * allowance.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWholeFind, WHOLE_FIND_PAGE, type WholeFindAnswer } from "../../src/lists/whole-find.js";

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

describe("a folder page that repeats a letter", () => {
  it("shows it once, the first row standing, and ends when the server says so", async () => {
    pageFor = () => ({
      state: "ready",
      found: true,
      nextCursor: null,
      items: [row("a", "the first copy"), row("a", "the second copy"), row("b", "the only copy")],
    });
    const { result } = renderHook(() => useWholeFind<Row>("folder", "the first folder", ask));
    await settle();
    expect(result.current.rows).toEqual([row("a", "the first copy"), row("b", "the only copy")]);
    expect(result.current.done).toBe(true);
  });

  it("lets a repeat spend no part of the automatic page allowance", async () => {
    const unique = Array.from({ length: WHOLE_FIND_PAGE - 1 }, (_, n) => row(`row-${n}`, `copy-${n}`));
    const last = unique[unique.length - 1];
    const newOne = row("row-49", "the fiftieth copy");
    pageFor = (cursor) =>
      cursor === null
        ? {
            state: "ready",
            found: true,
            nextCursor: "the next page",
            /* 49 unique ids plus a repeat of the page's own first: a full page one short of new letters. */
            items: [unique[0], ...unique.slice(1), unique[0]],
          }
        : {
            state: "ready",
            found: true,
            nextCursor: null,
            /* The page repeats the last id of the first and adds one new letter, then ends. */
            items: [last, newOne],
          };
    const { result } = renderHook(() => useWholeFind<Row>("folder", "the first folder", ask));
    await settle();
    expect(cursors, "the short page walks on by itself").toEqual([null, "the next page"]);
    const ids = result.current.rows.map((r) => r.id);
    expect(ids).toEqual([...unique.map((r) => r.id), newOne.id]);
    expect(new Set(ids).size, "every letter exactly once").toBe(WHOLE_FIND_PAGE);
    expect(result.current.done).toBe(true);
  });
});
