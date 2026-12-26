/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import { COLUMNS_KEY, readColumns, writeColumns } from "@ohmail/app-logic/lists/column-store";
import { KEEP_AFTER_MS, useColumnWidths } from "../../src/frame/column-widths.js";

function mount() {
  const ref: RefObject<HTMLElement | null> = { current: null };
  return renderHook(() => useColumnWidths(ref));
}

describe("column widths across two tabs", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.removeItem(COLUMNS_KEY);
  });

  it("keeps a rail another tab saved when this tab changes the list", () => {
    writeColumns({ rail: 240, list: 400 });
    const { result } = mount();
    act(() => result.current.set("list", 480));
    writeColumns({ rail: 300, list: 400 });
    act(() => {
      vi.advanceTimersByTime(KEEP_AFTER_MS);
    });
    expect(readColumns()).toEqual({ rail: 300, list: 480 });
  });

  it("resets only the column this tab reset, keeping what the store gained elsewhere", () => {
    writeColumns({ rail: 240, list: 400 });
    const { result } = mount();
    writeColumns({ rail: 300 });
    act(() => result.current.set("list", undefined));
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(readColumns()).toEqual({ rail: 300 });
  });

  it("persists both columns changed inside one keep window", () => {
    writeColumns({ rail: 240, list: 400 });
    const { result } = mount();
    act(() => result.current.set("rail", 280));
    act(() => result.current.set("list", 500));
    act(() => {
      vi.advanceTimersByTime(KEEP_AFTER_MS);
    });
    expect(readColumns()).toEqual({ rail: 280, list: 500 });
  });
});
