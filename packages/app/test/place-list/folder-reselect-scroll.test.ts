/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useCursorWindow } from "../../src/place-list/cursor-window.js";

vi.mock("@ohmail/app-logic/lists", () => ({
  useListWindow: () => ({
    start: 0,
    end: 10,
    rowHeight: 40,
    offsetOf: (index: number) => index * 40,
  }),
}));

const rows = Array.from({ length: 40 }, (_, at) => ({ id: `row-${at}` }));

function mount(initial: { cursorIndex: number; cursor: string | null }) {
  const hook = renderHook(({ cursorIndex, cursor }) => useCursorWindow(rows, cursorIndex, cursor), {
    initialProps: initial,
  });
  let scrolls = 0;
  const node = document.createElement("div");
  node.addEventListener("scroll", () => {
    scrolls += 1;
  });
  hook.result.current.scroller.current = node;
  return { hook, node, scrolls: () => scrolls };
}

it("reveals the row again after the selection clears and comes back", () => {
  const { hook, node, scrolls } = mount({ cursorIndex: -1, cursor: null });
  hook.rerender({ cursorIndex: 30, cursor: "row-30" });
  expect(node.scrollTop).toBe(1160);
  expect(scrolls()).toBe(1);
  hook.rerender({ cursorIndex: -1, cursor: null });
  node.scrollTop = 0;
  hook.rerender({ cursorIndex: 30, cursor: "row-30" });
  expect(node.scrollTop).toBe(1160);
  expect(scrolls()).toBe(2);
});

it("holds still for a selection kept on a shifted row and for a row inside the slice", () => {
  const { hook, node, scrolls } = mount({ cursorIndex: -1, cursor: null });
  hook.rerender({ cursorIndex: 30, cursor: "row-30" });
  expect(node.scrollTop).toBe(1160);
  expect(scrolls()).toBe(1);
  hook.rerender({ cursorIndex: 31, cursor: "row-30" });
  expect(scrolls()).toBe(1);
  hook.rerender({ cursorIndex: 5, cursor: "row-5" });
  expect(scrolls()).toBe(1);
});
