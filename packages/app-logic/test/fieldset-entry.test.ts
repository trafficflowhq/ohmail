/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { enterInto, tabbables } from "../src/keys/focus-dom.js";

/*
 * A disabled fieldset takes its controls out of the tab order, the way a browser applies
 * fieldset and legend semantics — even with an explicit tabindex on one of them.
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

describe("landing on a working control after a disabled fieldset", () => {
  it("a disabled fieldset's button stays out; the sibling outside takes the stop", () => {
    const root = attach(
      '<fieldset disabled><button type="button" data-name="inside">Inside</button></fieldset>' +
        '<button type="button" data-name="outside">Outside</button>',
    );
    expect(tabbables(root).map((el) => el.getAttribute("data-name"))).toEqual(["outside"]);
    expect(enterInto(root)).toBe(true);
    expect(document.activeElement?.getAttribute("data-name")).toBe("outside");
  });

  it("a tabindex on the disabled fieldset's button does not bring it back", () => {
    const root = attach(
      '<fieldset disabled><button type="button" tabindex="0" data-name="inside">Inside</button></fieldset>' +
        '<button type="button" data-name="outside">Outside</button>',
    );
    expect(tabbables(root).map((el) => el.getAttribute("data-name"))).toEqual(["outside"]);
    expect(enterInto(root)).toBe(true);
    expect(document.activeElement?.getAttribute("data-name")).toBe("outside");
  });

  it("a legend's own button stays first, and the fieldset's controls return once enabled", () => {
    const root = attach(
      "<fieldset disabled>" +
        '<legend><button type="button" data-name="legend">Legend</button></legend>' +
        '<button type="button" data-name="inside">Inside</button></fieldset>' +
        '<button type="button" data-name="outside">Outside</button>',
    );
    const whileDisabled = tabbables(root).map((el) => el.getAttribute("data-name"));
    expect(whileDisabled[0]).toBe("legend");
    root.querySelector("fieldset")?.removeAttribute("disabled");
    expect(tabbables(root).map((el) => el.getAttribute("data-name"))).toEqual([
      "legend",
      "inside",
      "outside",
    ]);
  });
});
