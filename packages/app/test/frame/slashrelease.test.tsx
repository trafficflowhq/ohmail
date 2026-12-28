/** @vitest-environment jsdom */
import { act, fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { modGlyph } from "@ohmail/app-logic/keys";
import { ShortcutHints } from "../../src/frame/keyboard/ShortcutHints.js";

vi.mock("../../src/frame/keyboard/HeldChips.js", () => ({
  HeldChips: () => null,
}));
vi.mock("../../src/frame/keyboard/availability.js", () => ({ TOUCH_ONLY: "pointer: coarse" }));

const cues = () => document.querySelector(".fr-keyboard-cues");
const modKey = modGlyph() === "⌘" ? "Meta" : "Control";

function hold() {
  fireEvent.keyDown(window, { key: modKey, code: modKey });
  act(() => {
    vi.advanceTimersByTime(450);
  });
}

function stubs() {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

function clean(view: ReturnType<typeof render>) {
  view.unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
}

it("pairs a punctuation press and release without codes, so the next modifier hold still arms", () => {
  stubs();
  const view = render(<ShortcutHints enabled />);
  try {
    fireEvent.keyDown(window, { key: "Shift", code: "", keyCode: 16 });
    fireEvent.keyDown(window, { key: "?", code: "", keyCode: 191, shiftKey: true });
    fireEvent.keyUp(window, { key: "Shift", code: "", keyCode: 16 });
    fireEvent.keyUp(window, { key: "/", code: "", keyCode: 191 });
    hold();
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(true);
  } finally {
    clean(view);
  }
});

it("shows no hints while a physical slash stays down, and shows them again after its release", () => {
  stubs();
  const view = render(<ShortcutHints enabled />);
  try {
    fireEvent.keyDown(window, { key: "/", code: "", keyCode: 191 });
    hold();
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(false);
    fireEvent.keyUp(window, { key: modKey, code: modKey });
    fireEvent.keyUp(window, { key: "/", code: "", keyCode: 191 });
    hold();
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(true);
  } finally {
    clean(view);
  }
});
