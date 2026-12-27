/** @vitest-environment jsdom */
/**
 * A step onto a slot the list has not reached keeps that slot when a first page is shorter, so a later, longer list
 * finds the hit again; an explicitly opened row still places the cursor.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSearchCursor } from "../../src/search/cursor.js";

describe("the cursor over a short first page", () => {
  it("keeps the requested slot through a short, a full and a grown list", () => {
    const { result, rerender } = renderHook(
      ({ rows }: { rows: (string | null)[] }) => useSearchCursor("tea", rows.length, (i) => rows[i] ?? null),
      { initialProps: { rows: ["a", "b", null] as (string | null)[] } },
    );
    act(() => result.current.stepTo(2));
    rerender({ rows: ["a"] });
    expect(result.current.at).toBe(0);
    rerender({ rows: ["a", "b", "c"] });
    expect(result.current.at).toBe(2);
    rerender({ rows: ["x", "a", "b", "c"] });
    expect(result.current.at).toBe(3);
  });

  it("lets an opened row place the cursor, and that slot survives closing", () => {
    const { result, rerender } = renderHook(
      ({ rows, openId }: { rows: (string | null)[]; openId: string | null }) =>
        useSearchCursor("tea", rows.length, (i) => rows[i] ?? null, openId),
      { initialProps: { rows: ["a", "b", null] as (string | null)[], openId: null } },
    );
    act(() => result.current.stepTo(2));
    rerender({ rows: ["a"], openId: "a" });
    expect(result.current.at).toBe(0);
    rerender({ rows: ["a"], openId: null });
    expect(result.current.at).toBe(0);
    rerender({ rows: ["x", "a", "b", "c"], openId: null });
    expect(result.current.at).toBe(1);
  });
});
