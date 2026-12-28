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

describe("column widths when the mail frame goes away", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.removeItem(COLUMNS_KEY);
  });

  it("saves the pending widths on unmount, keeping a newer save from another tab", () => {
    writeColumns({ rail: 240, list: 400 });
    const { result, unmount } = mount();
    act(() => result.current.set("list", 480));
    writeColumns({ rail: 300, list: 400 });
    unmount();
    expect(readColumns()).toEqual({ rail: 300, list: 480 });
  });

  it("writes nothing when unmounting with no pending change", () => {
    writeColumns({ rail: 240, list: 400 });
    const { unmount } = mount();
    unmount();
    writeColumns({ rail: 320, list: 500 });
    act(() => {
      vi.advanceTimersByTime(KEEP_AFTER_MS);
    });
    expect(readColumns()).toEqual({ rail: 320, list: 500 });
  });
});
