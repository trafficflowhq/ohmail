/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeBrowserNetwork, useBrowserOnline } from "@ohmail/app-logic/session/browser-online";

describe("the offline indicator when back restores a cached tab", () => {
  let online: boolean;

  beforeEach(() => {
    online = false;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("catches up on a restored page without a network event", () => {
    const onOnline = vi.fn();
    const onOffline = vi.fn();
    const { result, unmount } = renderHook(() => useBrowserOnline());
    const unsubscribe = subscribeBrowserNetwork(onOnline, onOffline);
    expect(result.current).toBe(false);

    online = true;
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    expect(result.current).toBe(true);
    expect(onOnline).not.toHaveBeenCalled();
    expect(onOffline).not.toHaveBeenCalled();

    unsubscribe();
    unmount();
  });

  it("still answers the plain offline event for direct subscribers", () => {
    const onOnline = vi.fn();
    const onOffline = vi.fn();
    const { result, unmount } = renderHook(() => useBrowserOnline());
    const unsubscribe = subscribeBrowserNetwork(onOnline, onOffline);

    online = false;
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(result.current).toBe(false);
    expect(onOffline).toHaveBeenCalledTimes(1);
    expect(onOnline).not.toHaveBeenCalled();

    unsubscribe();
    unmount();
  });
});
