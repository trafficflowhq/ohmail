/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { enterInto, showing, tabbables } from "../src/keys/focus-dom.js";
import { pageModal } from "../src/session/modal-gate.js";

/* A parked pane must not win the page's dialog or take focus: the active dialog stays the pageModal,
   and a concealed field stays out of the tab order. */

let pane: HTMLElement | null = null;
afterEach(() => {
  pane?.remove();
  pane = null;
});

describe("a parked pane beside the active dialog", () => {
  it("an inert, hidden or aria-hidden pane keeps the active dialog the page modal", () => {
    const current = document.createElement("div");
    current.id = "current";
    current.setAttribute("aria-modal", "true");
    pane = document.createElement("section");
    const parked = document.createElement("div");
    parked.id = "parked";
    parked.setAttribute("aria-modal", "true");
    pane.append(parked);
    document.body.append(current, pane);

    const filtered = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).filter(showing);

    for (const [attr, value] of [
      ["inert", ""],
      ["hidden", ""],
      ["aria-hidden", "true"],
    ] as const) {
      pane.setAttribute(...([attr, value] as [string, string]));
      expect(pageModal(document)).toBe(current);
      expect(filtered().at(-1)).toBe(current);
      pane.removeAttribute(attr);
      expect(pageModal(document)).toBe(parked);
      expect(filtered().at(-1)).toBe(parked);
    }
  });

  it("a concealed group's input stays out of tabbables; the marked button takes focus", () => {
    pane = document.createElement("section");
    const group = document.createElement("div");
    group.setAttribute("aria-hidden", "true");
    const input = document.createElement("input");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.focusEntry = "";
    group.append(input);
    pane.append(group, button);
    document.body.append(pane);

    expect(tabbables(pane).map((el) => el.tagName)).toEqual(["BUTTON"]);
    expect(enterInto(pane)).toBe(true);
    expect(document.activeElement).toBe(button);

    group.setAttribute("aria-hidden", "false");
    expect(tabbables(pane).map((el) => el.tagName)).toEqual(["INPUT", "BUTTON"]);
    expect(enterInto(pane)).toBe(true);
    expect(document.activeElement).toBe(input);
  });
});
