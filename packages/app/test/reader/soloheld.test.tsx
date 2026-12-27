/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePillGroups } from "../../src/reader/actions/use-pill-groups.js";

const placeButton = () => {
  const button = document.createElement("button");
  button.dataset.circle = "";
  button.dataset.id = "place";
  return button;
};

const moreButton = () => {
  const button = document.createElement("button");
  button.dataset.circle = "";
  button.dataset.more = "";
  return button;
};

const touchPress = (button: HTMLButtonElement, isPrimary: boolean, pointerId: number) =>
  ({
    pointerType: "touch",
    isPrimary,
    pointerId,
    target: button,
  }) as unknown as ReactPointerEvent<HTMLDivElement>;

const renderMenus = () => {
  const setMenu = vi.fn();
  const card = vi.fn();
  const menus = { stop: { current: null }, menu: null, setMenu, anchor: { current: null } };
  const view = renderHook(() => usePillGroups(true, true, menus, card));
  return { ...view, setMenu, card };
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("cancels a pending hold when a second finger presses on another button", () => {
  const { result, setMenu, card } = renderMenus();
  const place = placeButton();
  result.current.onPointerDown?.(touchPress(place, true, 1));
  vi.advanceTimersByTime(100);
  result.current.onPointerDown?.(touchPress(moreButton(), false, 2));
  vi.advanceTimersByTime(600);
  expect(card).not.toHaveBeenCalled();
  expect(setMenu).not.toHaveBeenCalled();
});

it("cancels a pending hold when a second finger presses the same button", () => {
  const { result, setMenu, card } = renderMenus();
  const place = placeButton();
  result.current.onPointerDown?.(touchPress(place, true, 1));
  vi.advanceTimersByTime(100);
  result.current.onPointerDown?.(touchPress(place, false, 2));
  vi.advanceTimersByTime(600);
  expect(card).not.toHaveBeenCalled();
  expect(setMenu).not.toHaveBeenCalled();
});

it("opens the contact once when a single primary touch settles on Place", () => {
  const { result, setMenu, card } = renderMenus();
  const place = placeButton();
  result.current.onPointerDown?.(touchPress(place, true, 1));
  vi.advanceTimersByTime(520);
  expect(card).toHaveBeenCalledTimes(1);
  expect(card).toHaveBeenCalledWith(place);
  expect(setMenu).toHaveBeenCalledTimes(1);
  expect(setMenu).toHaveBeenCalledWith(null);
});
