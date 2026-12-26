/** @vitest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { modGlyph } from "@ohmail/app-logic/keys";
import { ShortcutHints } from "../../src/frame/keyboard/ShortcutHints.js";

vi.mock("../../src/frame/keyboard/HeldChips.js", () => ({
  HeldChips: ({ entries }: { entries: { control: HTMLElement }[] }) => (
    <span>{entries.map((entry) => entry.control.id).join(",")}</span>
  ),
}));
vi.mock("../../src/frame/keyboard/availability.js", () => ({ TOUCH_ONLY: "pointer: coarse" }));

function keyedButton(id: string, top: number): HTMLButtonElement {
  const button = document.createElement("button");
  button.id = id;
  button.setAttribute("aria-keyshortcuts", "j");
  button.getBoundingClientRect = () => new DOMRect(10, top, 40, 20);
  return button;
}

it("turns away a button past the bottom edge before any hit test", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const first = keyedButton("a", 10);
  const middle = keyedButton("b", window.innerHeight);
  const last = keyedButton("c", window.innerHeight - 10);
  document.body.append(first, middle, last);
  const hit = vi.fn((_x: number, y: number): Element | null => {
    if (y === 20) return first;
    if (y === window.innerHeight - 1) return last;
    return null;
  });
  const own = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    writable: true,
    value: hit,
  });
  const view = render(<ShortcutHints enabled />);
  try {
    const key = modGlyph() === "⌘" ? "Meta" : "Control";
    fireEvent.keyDown(window, { key, code: key });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    screen.getByText("a,c");
    expect(hit).toHaveBeenCalledTimes(2);
    expect(hit).toHaveBeenCalledWith(30, 20);
    // The partly visible button keeps its test at the clamped point, one pixel inside the edge.
    expect(hit).toHaveBeenCalledWith(30, window.innerHeight - 1);
  } finally {
    view.unmount();
    for (const button of [first, middle, last]) button.remove();
    if (own) Object.defineProperty(document, "elementFromPoint", own);
    else Reflect.deleteProperty(document, "elementFromPoint");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
