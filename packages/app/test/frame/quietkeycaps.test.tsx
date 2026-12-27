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

function press() {
  fireEvent.keyDown(window, { key: modKey, code: modKey });
  act(() => {
    vi.advanceTimersByTime(450);
  });
}

it("does not raise the hints when the window hides before the hold matures", () => {
  stubs();
  const view = render(<ShortcutHints enabled />);
  const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    fireEvent.keyDown(window, { key: modKey, code: modKey });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(false);
  } finally {
    spy.mockRestore();
    clean(view);
  }
});

it("drops held hints when the window hides mid-hold, and a fresh hold works after the return", () => {
  stubs();
  const view = render(<ShortcutHints enabled />);
  const spy = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  try {
    press();
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(true);
    spy.mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(false);
    spy.mockReturnValue("visible");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    press();
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(true);
  } finally {
    spy.mockRestore();
    clean(view);
  }
});
