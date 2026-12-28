/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useKeyboardHelpAvailable } from "../../src/frame/keyboard/availability.js";

const frame = vi.hoisted(() => ({ current: null as HTMLElement | null }));
vi.mock("../../src/frame/FrameRoot.js", () => ({ useFrameElement: () => frame }));

type Change = (event: Event) => void;
type Stub = {
  matches: boolean;
  addListener?: (change: () => void) => void;
  removeListener?: (change: () => void) => void;
  addEventListener?: (type: string, change: Change) => void;
  removeEventListener?: (type: string, change: Change) => void;
};

const view = document.body.ownerDocument.defaultView as Window;
const realMatchMedia = view.matchMedia;

let query: Stub;

beforeEach(() => {
  frame.current = document.body;
});

afterEach(() => {
  cleanup();
  frame.current = null;
  view.matchMedia = realMatchMedia;
});

it("a legacy query without modern events still restores the keyboard help", () => {
  const legacy = new Set<() => void>();
  query = {
    matches: true,
    addListener: (change) => void legacy.add(change),
    removeListener: (change) => void legacy.delete(change),
  };
  view.matchMedia = () => query as MediaQueryList;
  const hook = renderHook(() => useKeyboardHelpAvailable(false));
  expect(hook.result.current).toBe(false);
  /* Docking a mouse: the object reports a fine pointer and calls what it holds. */
  query.matches = false;
  act(() => {
    for (const change of [...legacy]) change();
  });
  expect(hook.result.current).toBe(true);
  hook.unmount();
  expect(legacy.size).toBe(0);
});

it("prefers the modern event and removes it again on unmount", () => {
  const modern = new Set<Change>();
  const legacy = new Set<() => void>();
  query = {
    matches: false,
    addEventListener: (type, change) => {
      if (type === "change") modern.add(change);
    },
    removeEventListener: (type, change) => {
      if (type === "change") modern.delete(change);
    },
    addListener: (change) => void legacy.add(change),
    removeListener: (change) => void legacy.delete(change),
  };
  view.matchMedia = () => query as MediaQueryList;
  const hook = renderHook(() => useKeyboardHelpAvailable(false));
  expect(hook.result.current).toBe(true);
  query.matches = true;
  act(() => {
    for (const change of [...modern]) change(new Event("change"));
  });
  expect(hook.result.current).toBe(false);
  expect(legacy.size).toBe(0);
  hook.unmount();
  expect(modern.size).toBe(0);
  expect(legacy.size).toBe(0);
});
