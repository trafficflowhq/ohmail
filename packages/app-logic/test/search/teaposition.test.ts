/** @vitest-environment jsdom */
/**
 * While the opened row is outside the results, the cursor keeps the hit it holds; once the opened row is listed
 * again, it takes the cursor.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSearchCursor } from "../../src/search/cursor.js";

describe("the cursor with an open hit outside the results", () => {
  it("keeps the held hit when a row above shifts the list, and the open hit wins once listed", () => {
    const { result, rerender } = renderHook(
      ({ rows, openId }: { rows: (string | null)[]; openId: string | null }) =>
        useSearchCursor("tea", rows.length, (i) => rows[i] ?? null, openId),
      { initialProps: { rows: ["a", "b"] as (string | null)[], openId: "c" } },
    );
    act(() => result.current.stepTo(1));
    expect(result.current.at).toBe(1);
    rerender({ rows: ["x", "a", "b"], openId: "c" });
    expect(result.current.at).toBe(2);
    rerender({ rows: ["x", "a", "b", "c"], openId: "c" });
    expect(result.current.at).toBe(3);
  });
});
