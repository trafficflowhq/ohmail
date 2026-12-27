// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { sizeMenuChoices } from "../../src/base/Overlays/menu-choices.js";

let pane: HTMLDivElement | undefined;

afterEach(() => pane?.remove());

function makePane(buttonTop: number, buttonHeight: number, focusInside: boolean) {
  pane = document.createElement("div");
  const button = document.createElement("button");
  const outside = document.createElement("button");
  Object.defineProperty(pane, "offsetHeight", { value: 60 });
  Object.defineProperty(pane, "clientHeight", { value: 60 });
  Object.defineProperty(pane, "clientTop", { value: 0 });
  Object.defineProperty(button, "offsetHeight", { value: buttonHeight });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 120, 60);
  button.getBoundingClientRect = () => new DOMRect(0, buttonTop - pane.scrollTop, 120, buttonHeight);
  pane.append(button, outside);
  document.body.append(pane);
  (focusInside ? button : outside).focus();
  return { pane, button };
}

describe("sizing the menu at opening", () => {
  it("applies a zero offset and still reveals a button below the pane", () => {
    const { pane: box, button } = makePane(80, 32, true);
    sizeMenuChoices(box, "60px", 0);
    expect(box.scrollTop).toBe(52);
    expect(document.activeElement).toBe(button);
  });

  it("keeps the offset when it already brings the tall button to its top", () => {
    const { pane: box } = makePane(40, 140, true);
    sizeMenuChoices(box, "60px", 120);
    expect(box.scrollTop).toBe(40);
  });

  it("leaves the offset alone when focus sits outside the pane", () => {
    const { pane: box } = makePane(40, 140, false);
    sizeMenuChoices(box, "60px", 120);
    expect(box.scrollTop).toBe(120);
  });
});
