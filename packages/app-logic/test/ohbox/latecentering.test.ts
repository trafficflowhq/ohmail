/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("../../src/engine/context.js", () => ({ useEngine: () => ({}) }));
vi.mock("../../src/reading/presented-mirror.js", () => ({ usePresented: () => ({}) }));

import { useOpenAndCursor } from "../../src/ohbox/live-open.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A row element whose scrollIntoView the test can count. */
function rowStub(): { el: HTMLElement; scroll: ReturnType<typeof vi.fn> } {
  const scroll = vi.fn();
  const el = Object.assign(document.createElement("div"), { scrollIntoView: scroll });
  return { el, scroll };
}

test("a row that arrives after the arrival look has ended scrolls nothing", () => {
  vi.spyOn(performance, "now").mockReturnValue(10000);
  vi.spyOn(Date, "now").mockReturnValue(10000);
  let rowEl: HTMLElement | null = null;
  const args = { route: { open: "m" }, plan: { columns: 2 } } as never;
  const own = { onRowEntered: vi.fn(), row: () => rowEl };
  const { rerender } = renderHook(() => useOpenAndCursor(args, own));

  const { el, scroll } = rowStub();
  rowEl = el;
  vi.spyOn(performance, "now").mockReturnValue(12001);
  vi.spyOn(Date, "now").mockReturnValue(12001);
  rerender();
  expect(scroll).not.toHaveBeenCalled();
});

test("a row that arrives inside the arrival look scrolls once to the middle", () => {
  vi.spyOn(performance, "now").mockReturnValue(12000);
  vi.spyOn(Date, "now").mockReturnValue(12000);
  let rowEl: HTMLElement | null = null;
  const args = { route: { open: "m" }, plan: { columns: 2 } } as never;
  const own = { onRowEntered: vi.fn(), row: () => rowEl };
  const { rerender } = renderHook(() => useOpenAndCursor(args, own));

  const { el, scroll } = rowStub();
  rowEl = el;
  rerender();
  rerender();
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenCalledWith({ block: "center" });
});
