/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { showing, tabbables } from "../src/keys/focus-dom.js";
import { pageModal } from "../src/session/modal-gate.js";

/* A pane inside a section the css hides with display:none must not win the page's dialog or take a
   tab stop: the visible dialog stays the pageModal, and the concealed pane stays out of the order. */

let made: HTMLElement[] = [];
afterEach(() => {
  for (const el of made) el.remove();
  made = [];
});

function fixtures(): { current: HTMLElement; section: HTMLElement; parked: HTMLElement } {
  const current = document.createElement("div");
  current.id = "current";
  current.setAttribute("aria-modal", "true");
  const section = document.createElement("section");
  const parked = document.createElement("div");
  parked.id = "parked";
  parked.setAttribute("aria-modal", "true");
  parked.append(document.createElement("button"));
  section.append(parked);
  document.body.append(current, section);
  made = [current, section];
  return { current, section, parked };
}

describe("a pane hidden by css beside the visible dialog", () => {
  it("a display:none section keeps the visible dialog the page modal and drops its pane's stop", () => {
    const { current, section, parked } = fixtures();
    section.style.display = "none";

    expect(pageModal(document)).toBe(current);
    expect(showing(parked)).toBe(false);
    expect(tabbables(parked)).toEqual([]);
  });

  it("clearing the style on the same section brings the parked pane back", () => {
    const { section, parked } = fixtures();
    section.style.display = "none";
    section.style.display = "";

    expect(pageModal(document)).toBe(parked);
    expect(showing(parked)).toBe(true);
    expect(tabbables(parked).map((el) => el.tagName)).toEqual(["BUTTON"]);
  });
});
