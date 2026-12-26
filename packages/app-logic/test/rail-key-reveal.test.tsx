/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createElement as h } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeymapContext, useKeymapStore, useZoneNav } from "../src/keys/index.js";

const shown = vi.fn();
beforeEach(() => {
  shown.mockClear();
  // The test's document scrolls nothing itself: note which row is brought into sight.
  Element.prototype.scrollIntoView = function (this: Element, how?: boolean | ScrollIntoViewOptions) {
    shown(this, how);
  };
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

/** A rail of three buttons — the disabled middle one is no stop — with the zone keys live. */
function rail() {
  function Keys() {
    useZoneNav((key) => key);
    return h(
      "div",
      { className: "rail" },
      h("button", null, "first"),
      h("button", { disabled: true }, "second"),
      h("button", null, "third"),
    );
  }
  function Root() {
    return h(KeymapContext.Provider, { value: useKeymapStore() }, h(Keys));
  }
  const view = render(h(Root));
  const buttons = Array.from(view.container.querySelectorAll<HTMLButtonElement>("button"));
  return { a: buttons[0]!, c: buttons[2]! };
}

describe("Walking the rail with the arrows", () => {
  it("ArrowDown moves to the next row and brings it into sight", () => {
    const { a, c } = rail();
    act(() => a.focus());
    const aFocus = vi.spyOn(a, "focus");
    const cFocus = vi.spyOn(c, "focus");
    fireEvent.keyDown(a, { key: "ArrowDown", code: "ArrowDown" });
    expect(cFocus).toHaveBeenCalledWith({ preventScroll: true });
    expect(shown).toHaveBeenCalledWith(c, { block: "nearest" });
    expect(aFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(c);
  });

  it("ArrowUp walks back to the first row the same way", () => {
    const { a, c } = rail();
    act(() => a.focus());
    const aFocus = vi.spyOn(a, "focus");
    const cFocus = vi.spyOn(c, "focus");
    fireEvent.keyDown(a, { key: "ArrowDown", code: "ArrowDown" });
    expect(document.activeElement).toBe(c);
    fireEvent.keyDown(c, { key: "ArrowUp", code: "ArrowUp" });
    expect(aFocus).toHaveBeenCalledWith({ preventScroll: true });
    expect(shown).toHaveBeenLastCalledWith(a, { block: "nearest" });
    expect(document.activeElement).toBe(a);
  });

  it("ArrowUp at the first row stays put and calls focus no more", () => {
    const { a, c } = rail();
    act(() => a.focus());
    const aFocus = vi.spyOn(a, "focus");
    const cFocus = vi.spyOn(c, "focus");
    fireEvent.keyDown(a, { key: "ArrowUp", code: "ArrowUp" });
    expect(aFocus).not.toHaveBeenCalled();
    expect(cFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(a);
  });
});
