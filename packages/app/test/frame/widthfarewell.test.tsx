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

describe("column widths when the tab goes away", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.removeItem(COLUMNS_KEY);
  });

  it("writes the last change on pagehide, before the keep window closes", () => {
    writeColumns({ rail: 240, list: 400 });
    const { result } = mount();
    act(() => result.current.set("list", 480));
    writeColumns({ rail: 300, list: 400 });
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(readColumns()).toEqual({ rail: 300, list: 480 });
  });

  it("leaves a newer save alone when the tab hides with nothing pending", () => {
    writeColumns({ rail: 240, list: 400 });
    const { result } = mount();
    act(() => result.current.set("list", 480));
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    writeColumns({ rail: 320, list: 500 });
    act(() => {
      vi.advanceTimersByTime(KEEP_AFTER_MS);
    });
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(readColumns()).toEqual({ rail: 320, list: 500 });
  });
});
