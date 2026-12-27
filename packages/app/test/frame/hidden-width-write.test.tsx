/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import { COLUMNS_KEY, readColumns, writeColumns } from "@ohmail/app-logic/lists/column-store";
import { KEEP_AFTER_MS, useColumnWidths } from "../../src/frame/column-widths.js";

function mount() {
  const ref: RefObject<HTMLElement | null> = { current: document.body };
  return renderHook(() => useColumnWidths(ref));
}

describe("column widths when the tab hides", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.documentElement.style.cssText = "";
    localStorage.removeItem(COLUMNS_KEY);
  });

  it("saves the pending width the moment the document turns hidden", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    writeColumns({ rail: 240, list: 400 });
    const { result } = mount();
    act(() => result.current.set("list", 480));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(readColumns()).toEqual({ rail: 240, list: 480 });
    writeColumns({ rail: 300, list: 500 });
    act(() => {
      vi.advanceTimersByTime(KEEP_AFTER_MS);
    });
    expect(readColumns()).toEqual({ rail: 300, list: 500 });
  });

  it("keeps the ordinary keep window when the document is still visible", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    writeColumns({ rail: 240, list: 400 });
    const { result } = mount();
    act(() => result.current.set("list", 480));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(readColumns()).toEqual({ rail: 240, list: 400 });
    act(() => {
      vi.advanceTimersByTime(KEEP_AFTER_MS);
    });
    expect(readColumns()).toEqual({ rail: 240, list: 480 });
  });
});
