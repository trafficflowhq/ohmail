/** @vitest-environment jsdom */
/**
 * A step into an empty slot is deliberate: the cursor keeps waiting there, and stands on the hit once it arrives, even
 * when a later list pushes that hit further down. An untouched cursor stays on the top row instead.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSearchCursor } from "../../src/search/cursor.js";

describe("the cursor stepped into an empty slot", () => {
  it("stands on the hit that arrives after the arrow press, even when a later list pushes it down", () => {
    const { result, rerender } = renderHook(
      ({ rows }: { rows: (string | null)[] }) =>
        useSearchCursor("paper", rows.length, (i) => rows[i] ?? null),
      { initialProps: { rows: ["a", null] as (string | null)[] } },
    );
    act(() => result.current.stepTo(1));
    rerender({ rows: ["a", "b"] });
    expect(result.current.at).toBe(1);
    rerender({ rows: ["z", "a", "b"] });
    expect(result.current.at).toBe(2);
  });

  it("stays on the top row when a list inserts above an untouched cursor", () => {
    const { result, rerender } = renderHook(
      ({ rows }: { rows: (string | null)[] }) =>
        useSearchCursor("paper", rows.length, (i) => rows[i] ?? null),
      { initialProps: { rows: ["a", "b"] } },
    );
    rerender({ rows: ["z", "a", "b"] });
    expect(result.current.at).toBe(0);
  });
});
