/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeBrowserNetwork, useBrowserOnline } from "@ohmail/app-logic/session/browser-online";

describe("the offline indicator when a sleeping tab returns", () => {
  let online: boolean;

  beforeEach(() => {
    online = false;
    vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refreshes the store on focus and visibility without a network event", () => {
    const onOnline = vi.fn();
    const onOffline = vi.fn();
    const unsubscribe = subscribeBrowserNetwork(onOnline, onOffline);
    const { result, unmount } = renderHook(() => useBrowserOnline());
    expect(result.current).toBe(false);

    online = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe(true);

    online = false;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    });
    expect(result.current).toBe(false);

    expect(onOnline).not.toHaveBeenCalled();
    expect(onOffline).not.toHaveBeenCalled();

    unsubscribe();
    unmount();
  });

  it("stays offline on focus while hidden until a real online event arrives", () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const onOnline = vi.fn();
    const onOffline = vi.fn();
    const unsubscribe = subscribeBrowserNetwork(onOnline, onOffline);
    const { result, unmount } = renderHook(() => useBrowserOnline());
    expect(result.current).toBe(false);

    online = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe(false);
    expect(onOnline).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current).toBe(true);
    expect(onOnline).toHaveBeenCalledTimes(1);
    expect(onOffline).not.toHaveBeenCalled();

    unsubscribe();
    unmount();
  });
});
