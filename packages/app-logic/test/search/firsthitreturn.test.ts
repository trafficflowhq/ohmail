/** @vitest-environment jsdom */
/**
 * A returned search hit takes the cursor once: after a refresh has replaced the resumed one with another row, the
 * cursor follows the new list, and a late copy of the old hit does not drag it away again.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSearchCursor } from "../../src/search/cursor.js";

describe("the returned search hit", () => {
  it("holds the row the refresh left when the old hit comes back", () => {
    const { result, rerender, unmount } = renderHook(
      ({ rows }: { rows: string[] }) =>
        useSearchCursor("tea", rows.length, (i) => rows[i] ?? null, null, "a"),
      { initialProps: { rows: ["a"] } },
    );
    rerender({ rows: ["b"] });
    expect(result.current.at).toBe(0);
    rerender({ rows: ["x", "b"] });
    expect(result.current.at).toBe(1);
    rerender({ rows: ["x", "b", "a"] });
    expect(result.current.at).toBe(1);
    unmount();
  });

  it("settles right away when the resumed hit is already listed", () => {
    const { result, rerender, unmount } = renderHook(
      ({ rows }: { rows: string[] }) =>
        useSearchCursor("tea", rows.length, (i) => rows[i] ?? null, null, "a"),
      { initialProps: { rows: ["x", "a"] } },
    );
    expect(result.current.at).toBe(1);
    rerender({ rows: ["a"] });
    expect(result.current.at).toBe(0);
    rerender({ rows: ["x", "a"] });
    expect(result.current.at).toBe(1);
    rerender({ rows: ["x", "a", "b"] });
    expect(result.current.at).toBe(1);
    unmount();
  });

  it("keeps waiting for a hit the list has not shown yet, until it arrives", () => {
    const { result, rerender, unmount } = renderHook(
      ({ rows }: { rows: string[] }) =>
        useSearchCursor("tea", rows.length, (i) => rows[i] ?? null, null, "a"),
      { initialProps: { rows: ["b"] } },
    );
    expect(result.current.at).toBe(0);
    rerender({ rows: ["x", "b"] });
    expect(result.current.at).toBe(0);
    rerender({ rows: ["x", "b", "a"] });
    expect(result.current.at).toBe(2);
    unmount();
  });
});
