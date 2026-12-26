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

const moreButton = () => {
  const button = document.createElement("button");
  button.dataset.more = "";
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

it("leaves a click on the separate More button alone after a completed hold", () => {
  const { result, card } = renderMenus();
  result.current.onPointerDown?.(touchPress(placeButton()));
  vi.advanceTimersByTime(520);
  result.current.onPointerUp?.();
  expect(card).toHaveBeenCalledTimes(1);

  const click = clickAt(moreButton(), 0);
  result.current.onClickCapture?.(click.event);
  expect(click.preventDefault).not.toHaveBeenCalled();
  expect(click.stopPropagation).not.toHaveBeenCalled();
});

it("keeps suppressing the follow-up click on the held button itself", () => {
  const { result, card } = renderMenus();
  const place = placeButton();
  result.current.onPointerDown?.(touchPress(place));
  vi.advanceTimersByTime(520);
  result.current.onPointerUp?.();

  const click = clickAt(place, 1);
  result.current.onClickCapture?.(click.event);
  expect(click.preventDefault).toHaveBeenCalledTimes(1);
  expect(click.stopPropagation).toHaveBeenCalledTimes(1);
  expect(card).toHaveBeenCalledTimes(1);
});
