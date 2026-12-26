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

it("opens the contact from a context menu after a cancelled hold", () => {
  const { result, card } = renderMenus();
  const place = placeButton();
  result.current.onPointerDown?.(touchPress(place));
  vi.advanceTimersByTime(520);
  expect(card).toHaveBeenCalledTimes(1);

  result.current.onPointerCancel?.();
  const menu = menuPress(place);
  result.current.onContextMenu?.(menu.event);
  expect(menu.preventDefault).toHaveBeenCalledTimes(1);
  expect(card).toHaveBeenCalledTimes(2);
  expect(card).toHaveBeenLastCalledWith(place);
});

it("still suppresses the context menu and follow-up click after a plain release", () => {
  const { result, card } = renderMenus();
  const place = placeButton();
  result.current.onPointerDown?.(touchPress(place));
  vi.advanceTimersByTime(520);
  expect(card).toHaveBeenCalledTimes(1);

  result.current.onPointerUp?.();
  const menu = menuPress(place);
  result.current.onContextMenu?.(menu.event);
  const click = clickAt(place);
  result.current.onClickCapture?.(click.event);
  expect(menu.preventDefault).toHaveBeenCalledTimes(1);
  expect(click.preventDefault).toHaveBeenCalledTimes(1);
  expect(card).toHaveBeenCalledTimes(1);
});
