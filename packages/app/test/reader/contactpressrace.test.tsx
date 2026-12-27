/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePillGroups } from "../../src/reader/actions/use-pill-groups.js";

const placeButton = () => {
  const button = document.createElement("button");
  button.dataset.circle = "";
  button.dataset.id = "place";
  return button;
};

const touchPress = (button: HTMLButtonElement) =>
  ({ pointerType: "touch", target: button }) as unknown as ReactPointerEvent<HTMLDivElement>;

function menuPress(button: HTMLButtonElement) {
  const event = { target: button, detail: 0, preventDefault: vi.fn() };
  const cast = (value: unknown) => value as ReactMouseEvent<HTMLDivElement>;
  return { event: cast(event), preventDefault: event.preventDefault };
}

function clickAt(button: HTMLButtonElement) {
  const event = { target: button, detail: 1, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  const cast = (value: unknown) => value as ReactMouseEvent<HTMLDivElement>;
  return { event: cast(event), preventDefault: event.preventDefault, stopPropagation: event.stopPropagation };
}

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

it("keeps the follow-up click out of the menu when the context gesture ends a pending hold", () => {
  const { result, card } = renderMenus();
  const place = placeButton();
  result.current.onPointerDown?.(touchPress(place));
  vi.advanceTimersByTime(500);
  const menu = menuPress(place);
  result.current.onContextMenu?.(menu.event);
  result.current.onPointerUp?.();
  vi.advanceTimersByTime(100);
  const click = clickAt(place);
  result.current.onClickCapture?.(click.event);
  expect(card).toHaveBeenCalledTimes(1);
  expect(card).toHaveBeenCalledWith(place);
  expect(menu.preventDefault).toHaveBeenCalledTimes(1);
  expect(click.preventDefault).toHaveBeenCalledTimes(1);
  expect(click.stopPropagation).toHaveBeenCalledTimes(1);
});

it("opens the card from a context menu with no pending touch and leaves the click free", () => {
  const { result, card } = renderMenus();
  const place = placeButton();
  const menu = menuPress(place);
  result.current.onContextMenu?.(menu.event);
  const click = clickAt(place);
  result.current.onClickCapture?.(click.event);
  expect(card).toHaveBeenCalledTimes(1);
  expect(card).toHaveBeenCalledWith(place);
  expect(click.preventDefault).not.toHaveBeenCalled();
  expect(click.stopPropagation).not.toHaveBeenCalled();
});
