/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { enterInto, tabbables } from "../src/keys/focus-dom.js";

/*
 * An inert wrapper takes its controls out of the tab order — and focus — the way the
 * inert attribute does in a browser. Only the control after the wrapper stays reachable.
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

describe("landing on a working control around an inert surface", () => {
  it("an inert wrapper's controls stay out; the entry button after it takes the focus", () => {
    const root = attach(
      '<div inert><input data-name="read"></div>' +
        '<button type="button" data-focus-entry data-name="entry">Entry</button>',
    );
    expect(tabbables(root).map((el) => el.getAttribute("data-name"))).toEqual(["entry"]);
    expect(enterInto(root)).toBe(true);
    expect(document.activeElement?.getAttribute("data-name")).toBe("entry");
  });

  it("removing inert brings the input back first; inert on the input itself hides it again", () => {
    const root = attach(
      '<div><input data-name="read"></div>' +
        '<button type="button" data-focus-entry data-name="entry">Entry</button>',
    );
    expect(tabbables(root).map((el) => el.getAttribute("data-name"))).toEqual(["read", "entry"]);
    expect(enterInto(root)).toBe(true);
    expect(document.activeElement?.getAttribute("data-name")).toBe("read");
    root.querySelector("input")?.closest("div")?.setAttribute("inert", "");
    expect(tabbables(root).map((el) => el.getAttribute("data-name"))).toEqual(["entry"]);
  });

  it("an inert root has no tabbables and takes the focus on the root itself", () => {
    const root = attach(
      '<input data-name="read">' + '<button type="button" data-focus-entry data-name="entry">Entry</button>',
    );
    root.setAttribute("inert", "");
    expect(tabbables(root)).toEqual([]);
    expect(enterInto(root)).toBe(true);
    expect(document.activeElement).toBe(root);
  });
});
