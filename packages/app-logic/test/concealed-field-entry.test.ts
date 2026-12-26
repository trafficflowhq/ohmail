/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { enterInto, tabbables } from "../src/keys/focus-dom.js";

/*
 * An input inside a concealed group comes first in the tabbables, so the entry would land on
 * it; in a browser that focus fails and falls through to the root, skipping the marked action.
 */

let section: HTMLElement | null = null;
afterEach(() => {
  section?.remove();
  section = null;
});

function attach(html: string): HTMLElement {
  section = document.createElement("section");
  section.innerHTML = html;
  document.body.append(section);
  return section;
}

const MARKED = '<button type="button" data-focus-entry data-name="entry">Open</button>';

describe("the marked action when an earlier field is concealed with its section", () => {
  it("a hidden group's input stays out; the marked action takes focus", () => {
    const root = attach(`<div hidden><input data-name="inside"></div>${MARKED}`);
    expect(tabbables(root).map((el) => el.getAttribute("data-name"))).toEqual(["entry"]);
    expect(enterInto(root)).toBe(true);
    expect(document.activeElement?.getAttribute("data-name")).toBe("entry");
  });

  it("a display:none group's input stays out too", () => {
    const root = attach(`<div style="display:none"><input data-name="inside"></div>${MARKED}`);
    expect(tabbables(root).map((el) => el.getAttribute("data-name"))).toEqual(["entry"]);
    expect(enterInto(root)).toBe(true);
    expect(document.activeElement?.getAttribute("data-name")).toBe("entry");
  });

  it("revealing the group brings its input back as the field", () => {
    const root = attach(`<div hidden><input data-name="inside"></div>${MARKED}`);
    expect(enterInto(root)).toBe(true);
    expect(document.activeElement?.getAttribute("data-name")).toBe("entry");
    (root.firstElementChild as HTMLElement).removeAttribute("hidden");
    expect(enterInto(root)).toBe(true);
    expect(document.activeElement?.getAttribute("data-name")).toBe("inside");
  });
});
