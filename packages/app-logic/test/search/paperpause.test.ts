/** @vitest-environment jsdom */
/**
 * A step onto an empty slot survives an empty refresh: the next list resumes the slot, or the first slot again when
 * the question changes.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSearchCursor } from "../../src/search/cursor.js";

describe("the cursor held over an empty refresh", () => {
  it("keeps the stepped slot through empty, short and grown lists", () => {
    const { result, rerender } = renderHook(
      ({ rows }: { rows: (string | null)[] }) =>
        useSearchCursor("paper", rows.length, (i) => rows[i] ?? null),
      { initialProps: { rows: ["a", null] as (string | null)[] } },
    );
    act(() => result.current.stepTo(1));
    rerender({ rows: [] });
    expect(result.current.at).toBe(-1);
    rerender({ rows: ["a", "b"] });
    expect(result.current.at).toBe(1);
    rerender({ rows: ["z", "a", "b"] });
    expect(result.current.at).toBe(2);
  });

  it("starts over at the first slot when the question changes while the step waits", () => {
    const { result, rerender } = renderHook(
      ({ rows, asked }: { rows: (string | null)[]; asked: string }) =>
        useSearchCursor(asked, rows.length, (i) => rows[i] ?? null),
      { initialProps: { rows: ["a", null] as (string | null)[], asked: "paper" } },
    );
    act(() => result.current.stepTo(1));
    rerender({ rows: [], asked: "stone" });
    expect(result.current.at).toBe(-1);
    rerender({ rows: ["a", "b"], asked: "stone" });
    expect(result.current.at).toBe(0);
  });
});
