/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useKeyboardHelpAvailable } from "../../src/frame/keyboard/availability.js";

const frame = vi.hoisted(() => ({ current: null as HTMLElement | null }));
vi.mock("../../src/frame/FrameRoot.js", () => ({ useFrameElement: () => frame }));

const view = document.body.ownerDocument.defaultView as Window;
const realMatchMedia = view.matchMedia;

let media: EventTarget & { matches: boolean };

beforeEach(() => {
  frame.current = document.body;
  media = Object.assign(new EventTarget(), { matches: true });
  view.matchMedia = () => media;
});

afterEach(() => {
  cleanup();
  frame.current = null;
  view.matchMedia = realMatchMedia;
});

it("a restored page with a fine pointer gets the keyboard help back", () => {
  const hook = renderHook(() => useKeyboardHelpAvailable(false));
  expect(hook.result.current).toBe(false);
  /* The page came back from save with a fine pointer, but no media change arrived while it slept. */
  media.matches = false;
  act(() => view.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  expect(hook.result.current).toBe(true);
});

it("a media change to coarse still takes the keyboard help away", () => {
  media.matches = false;
  const hook = renderHook(() => useKeyboardHelpAvailable(false));
  expect(hook.result.current).toBe(true);
  media.matches = true;
  act(() => media.dispatchEvent(new Event("change")));
  expect(hook.result.current).toBe(false);
});
