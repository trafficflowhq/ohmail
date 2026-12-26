/** @vitest-environment jsdom */
/**
 * A crossfade callback that finishes AFTER the choice moved on must not stamp the old theme:
 * queue the dark transition, choose light with reduced motion on, then let the queued dark
 * callback run — the document has to stay light, and the live preference is light throughout.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { ThemeProvider, armSchemeTransitions, resetSchemeTransitionsForTests, useTheme } from "@ohmail/ui";
import { jarDoor } from "./storage-door.js";

let reduced = false;
/** Callbacks captured instead of run — running one by hand is the late stamp under test. */
const queued: Array<() => void> = [];
let originalStartView: PropertyDescriptor | undefined;

function queueViewTransitions(): void {
  originalStartView = Object.getOwnPropertyDescriptor(document, "startViewTransition");
  (document as unknown as Record<string, unknown>).startViewTransition = (cb: () => void) => {
    queued.push(cb);
    return { finished: Promise.resolve(), ready: Promise.resolve() };
  };
}

function stubMatchMedia(): void {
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

function renderTheme() {
  return renderHook(() => useTheme(), {
    wrapper: ({ children }) => <ThemeProvider storage={jarDoor()}>{children}</ThemeProvider>,
  });
}

beforeEach(() => {
  resetSchemeTransitionsForTests();
  reduced = false;
  queued.length = 0;
  stubMatchMedia();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (originalStartView !== undefined) {
    Object.defineProperty(document, "startViewTransition", originalStartView);
  } else {
    delete (document as unknown as Record<string, unknown>).startViewTransition;
  }
  // @ts-expect-error test cleanup of the stub
  delete window.matchMedia;
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  resetSchemeTransitionsForTests();
});

describe("when the previous crossfade finishes late", () => {
  it("a queued dark callback does not clobber the light choice", async () => {
    queueViewTransitions();
    const { result } = renderTheme();
    await act(async () => {});
    act(() => armSchemeTransitions());
    act(() => result.current.setTheme("dark"));
    expect(queued.length).toBe(1);

    reduced = true;
    act(() => result.current.setTheme("light"));
    expect(result.current.preference).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");

    act(() => {
      for (const cb of queued.splice(0)) cb();
    });
    expect(document.documentElement.dataset.theme, "the late dark stamp clobbered light").toBe("light");
    expect(result.current.preference).toBe("light");
  });

  it("a live dark callback still stamps while reduced motion is off", async () => {
    queueViewTransitions();
    const { result } = renderTheme();
    await act(async () => {});
    act(() => armSchemeTransitions());
    act(() => result.current.setTheme("dark"));
    act(() => {
      for (const cb of queued.splice(0)) cb();
    });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(result.current.preference).toBe("dark");
  });
});
