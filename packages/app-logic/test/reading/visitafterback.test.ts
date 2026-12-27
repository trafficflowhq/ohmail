/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOhboxVisitMark } from "@ohmail/app-logic/reading/ohbox-visit";

/**
 * A visible Ohbox that left and came back from the browser cache without a visibilitychange:
 * the persisted pageshow of the restore starts a new visit, and the next departure writes again.
 */
describe("returning with back starts a new visit", () => {
  beforeEach(() => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes on each departure after a restore", () => {
    const markOhboxVisit = vi.fn(async () => true);
    const { unmount } = renderHook(() => useOhboxVisitMark({ markOhboxVisit }, true));

    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });
    expect(markOhboxVisit).toHaveBeenCalledTimes(1);

    // Back from the cache: the visit starts again, and the restore itself writes nothing.
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(markOhboxVisit).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });
    expect(markOhboxVisit).toHaveBeenCalledTimes(2);

    // Leaving again without returning stays where it was.
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });
    expect(markOhboxVisit).toHaveBeenCalledTimes(2);
    unmount();
    expect(markOhboxVisit).toHaveBeenCalledTimes(2);
  });
});
