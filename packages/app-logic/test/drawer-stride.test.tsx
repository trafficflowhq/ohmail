/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createElement as h, useContext, type KeyboardEvent } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KeymapContext, setRailZone, useKeymapStore, useZoneNav } from "../src/keys/index.js";

/** The rail as the frame stands it when the drawer is up: a shown modal dialog whose keys are forwarded. */
function drawer() {
  function Keys() {
    const keymap = useContext(KeymapContext);
    useZoneNav((key) => key);
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
      event.stopPropagation();
      keymap?.dispatchInModal(event.nativeEvent);
    };
    return h(
      "div",
      { className: "rail open", role: "dialog", "aria-modal": "true", onKeyDown },
      h("button", null, "first"),
      h("button", { disabled: true }, "second"),
      h("button", null, "third"),
      h("div", { role: "menu" }, h("button", null, "inner")),
    );
  }
  function Root() {
    return h(KeymapContext.Provider, { value: useKeymapStore() }, h(Keys));
  }
  const view = render(h(Root));
  const buttons = Array.from(view.container.querySelectorAll<HTMLButtonElement>("button"));
  return { first: buttons[0]!, third: buttons[2]!, inner: buttons[3]! };
}

beforeEach(() => {
  setRailZone({ rail: ".rail", current: ".on", up: ".rail.open", side: false });
});
afterEach(() => {
  cleanup();
  setRailZone(null);
});

describe("Walking the open mail drawer with the arrows", () => {
  it("ArrowDown steps past the disabled row to the third, ArrowUp walks back to the first", () => {
    const { first, third } = drawer();
    act(() => first.focus());
    expect(fireEvent.keyDown(first, { key: "ArrowDown", code: "ArrowDown" })).toBe(false);
    expect(document.activeElement).toBe(third);
    expect(fireEvent.keyDown(third, { key: "ArrowUp", code: "ArrowUp" })).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it("a button inside a nested menu keeps its own keys: the drawer's walk stays unclaimed", () => {
    const { inner } = drawer();
    act(() => inner.focus());
    expect(fireEvent.keyDown(inner, { key: "ArrowDown", code: "ArrowDown" })).toBe(true);
    expect(document.activeElement).toBe(inner);
  });
});
