/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ARRIVAL_PRESS_MS, useArrivalPress } from "../../src/frame/arrival-press.js";

let now = 0;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("arrival press across a clock that moves back", () => {
  it("never takes a close while the clock stands before the move", () => {
    vi.spyOn(Date, "now").mockImplementation(() => now);
    now = 10000;
    const { result } = renderHook(() => useArrivalPress());
    result.current.moved({ place: "ohbox" }, { place: "day", open: "e" });
    now = 0;
    expect(result.current.pressing()).toBe(false);
    now = 10001;
    expect(result.current.pressing()).toBe(false);
  });

  it("keeps the window from zero up to just below the limit", () => {
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { result } = renderHook(() => useArrivalPress());
    now = 1000;
    result.current.moved({ place: "ohbox" }, { place: "day", open: "e" });
    expect(result.current.pressing()).toBe(true);
    now = 1000 + ARRIVAL_PRESS_MS - 1;
    expect(result.current.pressing()).toBe(true);
    now = 1000 + ARRIVAL_PRESS_MS;
    expect(result.current.pressing()).toBe(false);
  });

  it("arms only on a move from outside the Calendar into an opened event", () => {
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { result } = renderHook(() => useArrivalPress());
    now = 5000;
    result.current.moved({ place: "day", open: "e" }, { place: "week", open: "e" });
    expect(result.current.pressing()).toBe(false);
    result.current.moved({ place: "ohbox" }, { place: "day", open: null });
    expect(result.current.pressing()).toBe(false);
    result.current.moved({ place: "ohbox" }, { place: "day", open: "e" });
    expect(result.current.pressing()).toBe(true);
  });
});
