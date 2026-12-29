/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useKeyboardHelpAvailable } from "../../src/frame/keyboard/availability.js";

const frame = vi.hoisted(() => ({ current: null as HTMLElement | null }));
vi.mock("../../src/frame/FrameRoot.js", () => ({ useFrameElement: () => frame }));

const view = document.body.ownerDocument.defaultView as Window;
const realMatchMedia = view.matchMedia;
const doc = view.document;
const realVisibility = Object.getOwnPropertyDescriptor(doc, "visibilityState");

let media: EventTarget & { matches: boolean };
let hidden: boolean;

beforeEach(() => {
  frame.current = document.body;
  media = Object.assign(new EventTarget(), { matches: true });
  view.matchMedia = () => media;
  hidden = false;
  vi.spyOn(doc, "visibilityState", "get").mockImplementation(
    () => (hidden ? "hidden" : "visible") as DocumentVisibilityState,
  );
});

afterEach(() => {
  cleanup();
  frame.current = null;
  view.matchMedia = realMatchMedia;
  if (realVisibility) Object.defineProperty(doc, "visibilityState", realVisibility);
  vi.restoreAllMocks();
});

const switchTab = (toHidden: boolean): void => {
  hidden = toHidden;
  act(() => doc.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
};

it("a hidden tab with a coarse pointer gives the keyboard help back on a plain tab switch, no pageshow", () => {
  const hook = renderHook(() => useKeyboardHelpAvailable(false));
  expect(hook.result.current).toBe(false);
  switchTab(true);
  expect(hook.result.current).toBe(false);
  media.matches = false;
  switchTab(false);
  expect(hook.result.current).toBe(true);
});

it("a phone keeps the keyboard help away when the tab becomes visible again", () => {
  const hook = renderHook(() => useKeyboardHelpAvailable(true));
  expect(hook.result.current).toBe(false);
  switchTab(true);
  media.matches = false;
  switchTab(false);
  expect(hook.result.current).toBe(false);
});
