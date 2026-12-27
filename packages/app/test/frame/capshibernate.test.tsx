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

it("releases the hints when the tab is parked mid-hold", () => {
  stubs();
  const view = render(<ShortcutHints enabled />);
  try {
    hold();
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(true);
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(false);
  } finally {
    clean(view);
  }
});

it("keeps a parked tab's pending hold dead, then a fresh hold alive", () => {
  stubs();
  const view = render(<ShortcutHints enabled />);
  try {
    hold();
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(false);
    act(() => window.dispatchEvent(new Event("pageshow")));
    fireEvent.keyDown(window, { key: modKey, code: modKey });
    act(() => window.dispatchEvent(new Event("pagehide")));
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(false);
    act(() => window.dispatchEvent(new Event("pageshow")));
    hold();
    expect(cues()?.hasAttribute("data-held-shortcuts")).toBe(true);
  } finally {
    clean(view);
  }
});
