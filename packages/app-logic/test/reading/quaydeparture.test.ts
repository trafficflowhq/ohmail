/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOhboxVisitMark } from "@ohmail/app-logic/reading/ohbox-visit";

/** A switched leave waits for a painted frame, but a page that hides first must write at once:
 * the frame would fire on a later resume, marking long after the departure. */
describe("switching away before the frame paints", () => {
  let arrival = 10;
  const calls: number[] = [];
  let frames: FrameRequestCallback[] = [];
  const marker = {
    markOhboxVisit: vi.fn(() => {
      calls.push(arrival);
      return Promise.resolve(true);
    }),
  };

  beforeEach(() => {
    vi.useFakeTimers();
    arrival = 10;
    calls.length = 0;
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames[id - 1] = () => {};
    });
    vi.spyOn(document.body, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  });

  afterEach(() => {
    try {
      vi.clearAllTimers();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  const release = (): void => {
    for (const cb of frames.splice(0)) cb(1);
    act(() => {
      vi.runAllTimers();
    });
  };

  it("writes at once when pagehide arrives before the frame", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const { rerender } = renderHook(({ open }) => useOhboxVisitMark(marker, open), {
      initialProps: { open: true },
    });
    rerender({ open: false });
    expect(calls).toEqual([]);
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });
    expect(calls).toEqual([10]);
    arrival = 20;
    release();
    expect(calls).toEqual([10]);
  });

  it("writes at once when the tab is already hidden at the switch", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const { rerender } = renderHook(({ open }) => useOhboxVisitMark(marker, open), {
      initialProps: { open: true },
    });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    rerender({ open: false });
    expect(calls).toEqual([10]);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    release();
    expect(calls).toEqual([10]);
  });

  it("ignores a visibilitychange that leaves the tab visible", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const { rerender } = renderHook(({ open }) => useOhboxVisitMark(marker, open), {
      initialProps: { open: true },
    });
    rerender({ open: false });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(calls).toEqual([]);
    release();
    expect(calls).toEqual([10]);
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });
    expect(calls).toEqual([10]);
  });
});
