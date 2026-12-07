/** @vitest-environment jsdom */
/**
 * THE CURSOR BACK FROM ANOTHER PRODUCT: it stands again on the result it held, also when that result is listed only once a
 * later page arrives; a first page without it does not take its place.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSearchCursor } from "../../src/search/cursor.js";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `m${i + 1}`);

describe("the search cursor resumed", () => {
  it("waits for the result it held to be listed, and stands on it then", () => {
    const { result, rerender } = renderHook(
      ({ rows }: { rows: string[] }) =>
        useSearchCursor("Subject", rows.length, (i) => rows[i] ?? null, null, "m9"),
      { initialProps: { rows: ids(3) } },
    );
    rerender({ rows: ids(3) });
    rerender({ rows: ids(12) });
    expect(result.current.at).toBe(8);
  });

  it("starts at the top for another question", () => {
    const { result, rerender } = renderHook(
      ({ asked }: { asked: string }) => useSearchCursor(asked, 12, (i) => ids(12)[i] ?? null, null, "m9"),
      { initialProps: { asked: "Subject" } },
    );
    rerender({ asked: "Other" });
    expect(result.current.at).toBe(0);
  });
});
