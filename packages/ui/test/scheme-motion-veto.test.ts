/** @vitest-environment jsdom */
/**
 * THE MOTION STAMP BEATS THE TRANSITIONS — the `data-rm` stamp on the root is the person's
 * choice made visible to the page: it vetoes the crossfade and the class fallback as
 * `prefers-reduced-motion` does, including clearing a fallback already running when it flips.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  armSchemeTransitions,
  resetSchemeTransitionsForTests,
  setViewTransitions,
  withSchemeTransition,
} from "../src/theme/scheme-transition.js";

const shifting = () => document.documentElement.classList.contains("scheme-shift");

function stubMatchMedia(reduced: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("reduced-motion") ? reduced : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  window.matchMedia = globalThis.matchMedia as typeof window.matchMedia;
}

function withViewTransitions() {
  const spy = vi.fn((cb: () => void) => {
    cb();
    return { finished: Promise.resolve(), ready: Promise.resolve() };
  });
  (document as unknown as Record<string, unknown>).startViewTransition = spy;
  return spy;
}

beforeEach(() => {
  vi.useFakeTimers();
  resetSchemeTransitionsForTests();
  stubMatchMedia(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (document as unknown as Record<string, unknown>).startViewTransition;
  // @ts-expect-error test cleanup of the stub
  delete window.matchMedia;
  delete document.documentElement.dataset.rm;
  resetSchemeTransitionsForTests();
});

describe("the motion stamp vetoes both animations", () => {
  it("no transition and no class while the stamp says reduced, with or without the API", () => {
    const spy = withViewTransitions();
    armSchemeTransitions();
    document.documentElement.dataset.rm = "1";
    let ran = 0;
    withSchemeTransition(() => {
      ran += 1;
    });
    expect(spy, "the stamp must veto startViewTransition").toHaveBeenCalledTimes(0);
    expect(ran, "the change still applies exactly once").toBe(1);

    setViewTransitions(false);
    withSchemeTransition(() => {
      ran += 1;
      expect(shifting(), "the stamp must veto the fallback class").toBe(false);
    });
    expect(ran).toBe(2);
    expect(spy, "still no transition after the switch").toHaveBeenCalledTimes(0);
    expect(shifting()).toBe(false);
    vi.advanceTimersByTime(400);
    expect(shifting()).toBe(false);
  });
});
describe("switching to reduced motion mid-fallback", () => {
  it("clears the class before the next change instead of leaving it on", () => {
    armSchemeTransitions();
    setViewTransitions(false);
    let runs = 0;
    withSchemeTransition(() => {
      runs += 1;
      expect(shifting()).toBe(true);
    });
    expect(runs).toBe(1);

    stubMatchMedia(true);
    withSchemeTransition(() => {
      runs += 1;
      expect(shifting(), "the leftover class survived into a reduced-motion change").toBe(false);
    });
    expect(runs).toBe(2);
    expect(shifting()).toBe(false);
    vi.advanceTimersByTime(400);
    expect(shifting()).toBe(false);
  });
});
