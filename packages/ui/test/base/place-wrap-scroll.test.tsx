// @vitest-environment jsdom
/** A group that grows taller pulls the marked place back into sight, not only the fixed list. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SuggestionList } from "../../src/base/Overlays/SuggestionList.js";

const seen = new Map<Element, () => void>();

beforeEach(() => {
  seen.clear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly marked = new Set<Element>();
      readonly onResize: () => void;
      constructor(onResize: () => void) {
        this.onResize = onResize;
      }
      observe(target: Element) {
        this.marked.add(target);
        seen.set(target, this.onResize);
      }
      disconnect() {
        for (const target of this.marked) seen.delete(target);
        this.marked.clear();
      }
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the marked place stays in sight when its group wraps to new lines", () => {
  it("scrolls when only the group grows, and stays put on further reports", () => {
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
              { id: "b", primary: "B" },
            ],
          },
        ]}
      />,
    );
    const box = screen.getByRole("listbox", { name: "Places" });
    Object.defineProperty(box, "clientHeight", { value: 64 });
    Object.defineProperty(box, "offsetHeight", { value: 64 });
    box.getBoundingClientRect = () => new DOMRect(0, 0, 120, 64);
    const row = box.querySelector<HTMLElement>("[aria-selected='true']");
    if (!row) throw new Error("no selected row");
    Object.defineProperty(row, "offsetHeight", { value: 32 });
    let rowTop = 32;
    row.getBoundingClientRect = () => new DOMRect(0, rowTop - box.scrollTop, 120, 32);
    box.scrollTop = 0;

    const boxResize = seen.get(box);
    expect(boxResize).toBeTypeOf("function");
    boxResize?.();
    expect(box.scrollTop).toBe(0);

    rowTop = 80;
    const group = box.firstElementChild;
    expect(group).not.toBeNull();
    const groupResize = seen.get(group as Element);
    groupResize?.();
    expect(box.scrollTop).toBe(48);
    groupResize?.();
    expect(box.scrollTop).toBe(48);
    boxResize?.();
    expect(box.scrollTop).toBe(48);
  });
});
