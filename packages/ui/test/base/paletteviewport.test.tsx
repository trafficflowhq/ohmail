/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Palette, type PaletteCommand } from "../../src/base/Overlays/Palette.js";

afterEach(cleanup);
afterEach(() => vi.unstubAllGlobals());

const watches = new Map<Element, ResizeObserverStub>();

class ResizeObserverStub {
  target: Element | null = null;
  constructor(readonly cb: () => void) {}
  observe(target: Element) {
    this.target = target;
    watches.set(target, this);
  }
  unobserve(target: Element) {
    if (this.target === target) this.target = null;
  }
  disconnect() {
    if (this.target) watches.delete(this.target);
    this.target = null;
  }
}

beforeEach(() => vi.stubGlobal("ResizeObserver", ResizeObserverStub));

const commands: readonly PaletteCommand[] = [
  { id: "a", label: "A", icon: "tags" },
  { id: "b", label: "B", icon: "tags" },
  { id: "c", label: "C", icon: "tags" },
];

function openPalette(onRun: (id: string) => void) {
  return render(
    <Palette
      open
      label="Go"
      inputLabel="Find"
      placeholder="Type"
      query=""
      onQuery={vi.fn()}
      commands={commands}
      onRun={onRun}
      empty="Empty"
      onClose={vi.fn()}
    />,
  );
}

/** Rows of thirty each; the list box has its own, changeable height. */
function geometry() {
  const list = screen.getByRole("listbox");
  let height = 90;
  Object.defineProperty(list, "clientHeight", { configurable: true, get: () => height });
  screen.getAllByRole("option").forEach((row, i) => {
    Object.defineProperty(row, "offsetTop", { value: i * 30 });
    Object.defineProperty(row, "offsetHeight", { value: 30 });
  });
  return { list, setHeight: (next: number) => (height = next) };
}

describe("the palette list changes height", () => {
  it("moves the marked command into sight when the list shrinks", () => {
    openPalette(vi.fn());
    const { list, setHeight } = geometry();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowUp" });
    expect(screen.getAllByRole("option")[2]!.getAttribute("aria-selected")).toBe("true");
    setHeight(60);
    watches.get(list)?.cb();
    expect(list.scrollTop).toBe(30);
    expect(screen.getAllByRole("option")[2]!.getAttribute("aria-selected")).toBe("true");
  });

  it("keeps the mark when the list grows again, and Enter runs the marked one", () => {
    const onRun = vi.fn();
    openPalette(onRun);
    const { list, setHeight } = geometry();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowUp" });
    setHeight(60);
    watches.get(list)?.cb();
    setHeight(90);
    watches.get(list)?.cb();
    expect(list.scrollTop).toBe(30);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(onRun).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("c");
  });
});
