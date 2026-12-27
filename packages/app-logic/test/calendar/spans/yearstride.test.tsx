/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { earlierSpan, useEarlier } from "../../../src/calendar/spans/earlier.js";
import type { HeldEdge } from "../../../src/calendar/spans/view.js";

afterEach(cleanup);

describe("a distant load stays within one year", () => {
  it("cuts the earlier span at the year the server supplies", () => {
    // The view starts three years before the edge: the press still reads at most one year back.
    expect(earlierSpan("2027-01-01", "2024-01-01")).toEqual({
      from: "2025-12-31",
      to: "2026-12-31",
    });
    // A near view keeps the ordinary four weeks.
    expect(earlierSpan("2027-01-01", "2026-12-22")).toEqual({
      from: "2026-12-04",
      to: "2026-12-31",
    });
  });

  it("cuts the later press at the year the server supplies", async () => {
    const load = vi.fn(async () => true);
    const edge: HeldEdge = { earlier: null, later: "2026-12-31", load };
    const { result } = renderHook(() => useEarlier(edge, "2029-12-31", true));
    await act(async () => {
      const state = result.current;
      if (state.kind !== "edge") throw new Error("no edge offered");
      state.press?.();
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ from: "2027-01-01", to: "2028-01-01" });
  });
});
