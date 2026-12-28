// @vitest-environment jsdom
/** A tall highlighted row keeps its start in view, at any text size, across repeated resize reports. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuggestionList } from "../../src/base/Overlays/SuggestionList.js";

let resizeCall: (() => void) | null = null;

beforeEach(() => {
  resizeCall = null;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resizeCall = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Render the places list with the selected row tall, then report three resize and read the scroll each time. */
function scrollsAt(rowHeight: number): number[] {
  render(
    <SuggestionList
      id="p"
      label="Places"
      query=""
      active={1}
      groups={[
        {
          rows: [
            { id: "a", primary: "A" },
            { id: "b", primary: "B", secondary: "Station" },
          ],
        },
      ]}
    />,
  );
  const box = screen.getByRole("listbox", { name: "Places" });
  Object.defineProperty(box, "clientHeight", { value: 40 });
  Object.defineProperty(box, "offsetHeight", { value: 40 });
  Object.defineProperty(box, "clientTop", { value: 0 });
  box.getBoundingClientRect = () => new DOMRect(0, 0, 120, 40);
  const row = box.querySelector<HTMLElement>("[aria-selected='true']");
  if (!row) throw new Error("no selected row");
  Object.defineProperty(row, "offsetTop", { value: 48 });
  Object.defineProperty(row, "offsetHeight", { value: rowHeight });
  row.getBoundingClientRect = () => new DOMRect(0, 48 - box.scrollTop, 120, rowHeight);
  box.scrollTop = 0;
  return [0, 1, 2].map(() => {
    resizeCall?.();
    return box.scrollTop;
  });
}

describe("the start of a tall place suggestion stays in view", () => {
  it("keeps a row taller than the list pinned to its top across three resize reports", () => {
    expect(scrollsAt(64)).toEqual([48, 48, 48]);
  });

  it("moves an ordinary row only as far as it needs", () => {
    expect(scrollsAt(32)).toEqual([40, 40, 40]);
  });
});
