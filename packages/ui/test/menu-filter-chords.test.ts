/** @vitest-environment jsdom */
/**
 * MODIFIER CHORDS FROM THE FILTER: with Ctrl, Meta or Alt held, the arrow belongs
 * to a browser document jump, so focus stays in the search field, the event is
 * claimed once and nothing is prevented.
 */
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuKeys } from "../src/base/Overlays/menu-keys.js";

afterEach(() => {
  document.body.innerHTML = "";
});

function World() {
  const box = document.createElement("div");
  box.setAttribute("role", "menu");
  const filter = document.createElement("input");
  filter.type = "search";
  const choice = (name: string) => {
    const row = document.createElement("button");
    row.setAttribute("role", "menuitem");
    row.textContent = name;
    return row;
  };
  const first = choice("A");
  const second = choice("B");
  box.append(filter, first, second);
  document.body.append(box);
  return { box, filter, first, second };
}

function press(
  box: HTMLElement,
  target: HTMLElement,
  key: string,
  held: { ctrl?: boolean; meta?: boolean; alt?: boolean },
) {
  const preventDefault = vi.fn();
  const stopPropagation = vi.fn();
  const e = {
    key,
    currentTarget: box,
    target,
    repeat: false,
    metaKey: held.meta ?? false,
    ctrlKey: held.ctrl ?? false,
    altKey: held.alt ?? false,
    shiftKey: false,
    nativeEvent: new KeyboardEvent("keydown", { key }),
    preventDefault,
    stopPropagation,
  };
  menuKeys(e as unknown as ReactKeyboardEvent<HTMLDivElement>, false, vi.fn(), undefined);
  return { preventDefault, stopPropagation };
}

describe("modifier chords from the move search field", () => {
  it("Ctrl and Alt with down leave the focus in the filter and cancel nothing", () => {
    const { box, filter, first } = World();
    filter.focus();
    const result = press(box, filter, "ArrowDown", { ctrl: true, alt: true });
    expect(document.activeElement).toBe(filter);
    expect(document.activeElement).not.toBe(first);
    expect(result.stopPropagation).toHaveBeenCalledTimes(1);
    expect(result.preventDefault).not.toHaveBeenCalled();
  });

  it("Meta with up leaves the focus in the filter and cancels nothing", () => {
    const { box, filter, second } = World();
    filter.focus();
    const result = press(box, filter, "ArrowUp", { meta: true });
    expect(document.activeElement).toBe(filter);
    expect(document.activeElement).not.toBe(second);
    expect(result.stopPropagation).toHaveBeenCalledTimes(1);
    expect(result.preventDefault).not.toHaveBeenCalled();
  });

  it("plain down still focuses the first choice and prevents default once", () => {
    const { box, filter, first } = World();
    filter.focus();
    const result = press(box, filter, "ArrowDown", {});
    expect(document.activeElement).toBe(first);
    expect(result.preventDefault).toHaveBeenCalledTimes(1);
  });
});
