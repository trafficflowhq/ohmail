// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { sizeMenuChoices } from "../../src/base/Overlays/menu-choices.js";

function makeSurface() {
  const pane = document.createElement("div");
  const row = document.createElement("button");
  Object.defineProperty(pane, "offsetHeight", { value: 80 });
  Object.defineProperty(pane, "clientHeight", { value: 80 });
  Object.defineProperty(pane, "clientTop", { value: 0 });
  Object.defineProperty(row, "offsetHeight", { value: 40 });
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 120, 80);
  row.getBoundingClientRect = () => new DOMRect(0, 100 - pane.scrollTop, 120, 40);
  pane.append(row);
  return { pane, row };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("keeping the focused choice in view when larger words wrap", () => {
  it("reveals a focused row that sits below the pane even when the height stays 80px", () => {
    const { pane, row } = makeSurface();
    document.body.append(pane);
    row.focus();
    sizeMenuChoices(pane, "80px");
    expect(pane.scrollTop).toBe(60);
    expect(row.getBoundingClientRect().bottom).toBe(80);
  });

  it("leaves the scroll alone when the focus is on a button outside the pane", () => {
    const { pane } = makeSurface();
    const outside = document.createElement("button");
    document.body.append(pane, outside);
    outside.focus();
    pane.scrollTop = 10;
    sizeMenuChoices(pane, "80px");
    expect(pane.scrollTop).toBe(10);
  });
});
