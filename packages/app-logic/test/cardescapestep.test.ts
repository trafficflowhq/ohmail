/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { RefObject } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useFocusFollows } from "../src/keys/focus-follows.js";

/**
 * A held Escape: the first press is answered by the callback; the repeat the operating system sends
 * while the key stays down must not fire it again, yet the surface keeps owning the key
 * (prevented and stopped) so nothing below hears it.
 */

function freshSurface(): { section: HTMLElement; button: HTMLButtonElement } {
  const section = document.createElement("section");
  const button = document.createElement("button");
  section.append(button);
  document.body.append(section);
  button.focus();
  return { section, button };
}

function pressEscape(at: HTMLElement, repeat: boolean): KeyboardEvent {
  const press = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, repeat });
  at.dispatchEvent(press);
  return press;
}

function useOwned(onEscape: () => void, ref: RefObject<HTMLElement | null>): void {
  useFocusFollows(ref, { enter: false, onEscape });
}

afterEach(cleanup);

it("answers a fresh Escape from the focused button once", () => {
  const { section, button } = freshSurface();
  const ref = { current: section };
  const history = vi.fn();
  renderHook(({ onEscape }) => useOwned(onEscape, ref), { initialProps: { onEscape: history } });
  const press = pressEscape(button, false);
  expect(press.defaultPrevented, "the surface owns the key").toBe(true);
  expect(history).toHaveBeenCalledTimes(1);
  section.remove();
});

it("holds the key on a repeat and answers only a fresh press", () => {
  const { section, button } = freshSurface();
  const ref = { current: section };
  const history = vi.fn();
  const card = vi.fn();
  const view = renderHook(({ onEscape }) => useOwned(onEscape, ref), { initialProps: { onEscape: history } });
  pressEscape(button, false);
  expect(history, "the fresh press before the callback changed is answered once").toHaveBeenCalledTimes(1);
  view.rerender({ onEscape: card });
  const below = vi.fn();
  button.addEventListener("keydown", below);
  const repeat = pressEscape(button, true);
  button.removeEventListener("keydown", below);
  expect(repeat.defaultPrevented, "the repeat stays owned by the surface").toBe(true);
  expect(below, "the repeat reaches nothing below the surface").not.toHaveBeenCalled();
  expect(card, "the repeat fires the new callback no second time").not.toHaveBeenCalled();
  const fresh = pressEscape(button, false);
  expect(fresh.defaultPrevented, "the next fresh press is owned as well").toBe(true);
  expect(card).toHaveBeenCalledTimes(1);
  section.remove();
});
