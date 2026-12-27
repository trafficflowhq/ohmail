/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { pressTargetOf, tabbables } from "../src/keys/focus-dom.js";

/*
 * A folded section's summary must be reachable by keyboard before its fields, and the
 * fields inside stay out while it is closed (jsdom does not apply the browser's own
 * hiding of a closed section's content).
 */

let section: HTMLElement | null = null;
afterEach(() => {
  section?.remove();
  section = null;
});

function attach(): HTMLElement {
  section = document.createElement("section");
  section.innerHTML =
    '<button id="a" type="button">a</button>' +
    '<details><summary id="why"><span>why</span></summary><input id="x"></details>' +
    '<button id="b" type="button">b</button>';
  document.body.append(section);
  return section;
}

describe("a folded section in the tab order", () => {
  it("closed: the summary stands between the buttons, its field stays out", () => {
    const root = attach();
    expect(tabbables(root).map((el) => el.id)).toEqual(["a", "why", "b"]);
  });

  it("open: the summary and its field both stand, a press on the summary text lands on it", () => {
    const root = attach();
    root.querySelector("details")?.setAttribute("open", "");
    expect(tabbables(root).map((el) => el.id)).toEqual(["a", "why", "x", "b"]);
    const span = root.querySelector("summary span");
    expect(span !== null && pressTargetOf(span)?.id).toBe("why");
  });
});
