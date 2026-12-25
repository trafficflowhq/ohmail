/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDayClock } from "@ohmail/app-logic/session/day-clock";

describe("the returning tab's clock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  });

  it("follows the day when a sleeping tab wakes on focus or visibility", () => {
    const { result, unmount } = renderHook(() => useDayClock(null, "UTC"));
    expect(result.current.toISOString()).toBe("2026-12-20T12:00:00.000Z");

    // Three days pass with the timers left alone: only the coming-back signals can carry it.
    vi.setSystemTime(new Date("2026-12-23T09:00:00Z"));
    act(() => {
      globalThis.dispatchEvent(new Event("focus"));
    });
    expect(result.current.toISOString()).toBe("2026-12-23T09:00:00.000Z");

    vi.setSystemTime(new Date("2026-12-24T09:00:00Z"));
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      globalThis.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current.toISOString()).toBe("2026-12-24T09:00:00.000Z");
    unmount();
  });

  it("keeps the same Date when the day has not turned", () => {
    const { result, unmount } = renderHook(() => useDayClock(null, "UTC"));
    const first = result.current;

    vi.setSystemTime(new Date("2026-12-20T13:00:00Z"));
    act(() => {
      globalThis.dispatchEvent(new Event("focus"));
    });
    expect(result.current).toBe(first);

    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    act(() => {
      globalThis.dispatchEvent(new Event("visibilitychange"));
    });
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      globalThis.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe(first);
    unmount();
  });

  it("ignores the signals when a host hands the day", () => {
    const fixed = new Date("2026-12-20T06:00:00Z");
    const { result, unmount } = renderHook(() => useDayClock(fixed, "UTC"));

    vi.setSystemTime(new Date("2026-12-23T09:00:00Z"));
    act(() => {
      globalThis.dispatchEvent(new Event("focus"));
    });
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      globalThis.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe(fixed);
    unmount();
  });
});
