/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePillGroups } from "../../src/reader/actions/use-pill-groups.js";

const placeButton = () => {
  const button = document.createElement("button");
  button.dataset.circle = "";
  button.dataset.id = "place";
  return button;
};

const touchPress = (button: HTMLButtonElement) => ({ pointerType: "touch", target: button }) as PointerEvent;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("retires a held press when the bar goes away, and a fresh press opens again", () => {
  const stop = { current: null };
  const anchor = { current: null };
  const setMenu = vi.fn();
  const card = vi.fn();
  const menus = { stop, menu: null, setMenu, anchor };
  const { result, rerender } = renderHook(
    ({ enabled }: { enabled: boolean }) => usePillGroups(enabled, true, menus, card),
    { initialProps: { enabled: true } },
  );

  result.current.onPointerDown?.(touchPress(placeButton()));
  vi.advanceTimersByTime(300);
  rerender({ enabled: false });
  vi.advanceTimersByTime(300);
  expect(card).not.toHaveBeenCalled();
  expect(setMenu).not.toHaveBeenCalled();

  rerender({ enabled: true });
  result.current.onPointerDown?.(touchPress(placeButton()));
  vi.advanceTimersByTime(519);
  expect(card).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(card).toHaveBeenCalledTimes(1);
  expect(setMenu).toHaveBeenCalledWith(null);
});

it("pointer cancel before the hold ends keeps the contact shut", () => {
  const stop = { current: null };
  const anchor = { current: null };
  const setMenu = vi.fn();
  const card = vi.fn();
  const menus = { stop, menu: null, setMenu, anchor };
  const { result } = renderHook(() => usePillGroups(true, true, menus, card));

  result.current.onPointerDown?.(touchPress(placeButton()));
  vi.advanceTimersByTime(519);
  result.current.onPointerCancel?.();
  vi.advanceTimersByTime(1000);
  expect(card).not.toHaveBeenCalled();
  expect(setMenu).not.toHaveBeenCalled();
});

it("unmount mid-hold keeps the contact shut", () => {
  const stop = { current: null };
  const anchor = { current: null };
  const setMenu = vi.fn();
  const card = vi.fn();
  const menus = { stop, menu: null, setMenu, anchor };
  const { result, unmount } = renderHook(() => usePillGroups(true, true, menus, card));

  result.current.onPointerDown?.(touchPress(placeButton()));
  vi.advanceTimersByTime(300);
  unmount();
  vi.advanceTimersByTime(1000);
  expect(card).not.toHaveBeenCalled();
  expect(setMenu).not.toHaveBeenCalled();
});
