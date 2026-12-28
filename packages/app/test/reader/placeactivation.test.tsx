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

function clickAt(button: HTMLButtonElement, detail: number) {
  const event = { target: button, detail, preventDefault: vi.fn(), stopPropagation: vi.fn() };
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

function heldPlace() {
  const place = placeButton();
  const view = renderMenus();
  view.result.current.onPointerDown?.(touchPress(place));
  vi.advanceTimersByTime(520);
  view.result.current.onPointerUp?.();
  return { place, ...view };
}

it("lets an activation without a pointer open Place after a hold", () => {
  const { place, result, card } = heldPlace();
  expect(card).toHaveBeenCalledTimes(1);

  const click = clickAt(place, 0);
  result.current.onClickCapture?.(click.event);
  expect(click.preventDefault).not.toHaveBeenCalled();
  expect(click.stopPropagation).not.toHaveBeenCalled();
});

it("still suppresses the touch follow-up click on the held button", () => {
  const { place, result, card } = heldPlace();

  const click = clickAt(place, 1);
  result.current.onClickCapture?.(click.event);
  expect(click.preventDefault).toHaveBeenCalledTimes(1);
  expect(click.stopPropagation).toHaveBeenCalledTimes(1);
  expect(card).toHaveBeenCalledTimes(1);
});
