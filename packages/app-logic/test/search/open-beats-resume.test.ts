/** @vitest-environment jsdom */
/**
 * An opened result keeps its row while the resumed one is still on its way: a page that arrives later does not move the
 * cursor away from the row a person opened.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSearchCursor } from "../../src/search/cursor.js";

describe("the opened search result", () => {
  it("keeps the cursor on the opened row when the resumed one arrives late", () => {
    const { result, rerender } = renderHook(
      ({ rows, openId }: { rows: string[]; openId: string | null }) =>
        useSearchCursor("train", rows.length, (i) => rows[i] ?? null, openId, "z"),
      { initialProps: { rows: ["a"], openId: null } },
    );
    rerender({ rows: ["a"], openId: "a" });
    rerender({ rows: ["a"], openId: null });
    rerender({ rows: ["a", "z"], openId: null });
    expect(result.current.at).toBe(0);
    rerender({ rows: ["b", "a", "z"], openId: null });
    expect(result.current.at).toBe(1);
  });

  it("still waits for the resumed hit when nothing was opened", () => {
    const { result, rerender } = renderHook(
      ({ rows }: { rows: string[] }) =>
        useSearchCursor("train", rows.length, (i) => rows[i] ?? null, null, "z"),
      { initialProps: { rows: ["a"] } },
    );
    rerender({ rows: ["a", "z"] });
    expect(result.current.at).toBe(1);
  });
});
