/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { fitNarrow, restyle, unfit } from "../src/narrow-fit.js";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** No layout here: every block is 900 px wide in a room of 360, whatever is taken off it. */
function wideBlocks(html: string) {
  document.body.innerHTML = html;
  for (const [side, px] of [["offsetWidth", 900], ["clientWidth", 360]] as const)
    vi.spyOn(HTMLElement.prototype, side, "get").mockReturnValue(px);
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(900);
  const asked = [
    vi.spyOn(Node.prototype, "contains"),
    vi.spyOn(Node.prototype, "compareDocumentPosition"),
    vi.spyOn(Element.prototype, "querySelector"),
    vi.spyOn(Element.prototype, "closest"),
  ];
  expect(fitNarrow(document, 360)).toBe(1);
  return asked.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
}
const panned = () =>
  [...document.body.querySelectorAll<HTMLElement>("*")].filter((el) => el.style.overflowX === "auto");

it.each([
  ["blocks", "<div>Orchard</div>"],
  ["tables", "<table><tbody><tr><td>Orchard</td></tr></tbody></table>"],
])("looks at each of 2,000 wide %s beside one another a few times, never at each pair", (_, block) => {
  expect(wideBlocks(block.repeat(2000))).toBeLessThanOrEqual(3 * 2000);
  expect(panned()).toHaveLength(2000);
});

it("pans the innermost wide box alone, and none around or inside a wide table", () => {
  wideBlocks(
    '<div id="a"><p id="b">One</p><p id="c">Two</p></div>' +
      '<div id="d"><table id="e"><tbody><tr><td><table id="f"><tbody><tr><td><p id="g">Three</p></td></tr></tbody></table>' +
      '</td></tr></tbody></table><p id="h">Four</p></div>',
  );
  expect(panned().map((el) => el.id)).toEqual(["b", "c", "f", "h"]);
  unfit(document);
  expect(document.body.querySelectorAll("[style]")).toHaveLength(0);
});

it("keeps its own on top where a picture's address or another colour is written into a style meanwhile", () => {
  wideBlocks('<p id="a" style="overflow:hidden!important;color:red">One</p>');
  const el = document.getElementById("a")!;
  restyle(el, "overflow:hidden!important;color:green");
  expect([el.style.overflowX, el.style.color]).toEqual(["auto", "green"]);
  el.style.setProperty("color", "blue", "important");
  unfit(document);
  expect(el.style.color).toBe("blue");
  expect(el.style.getPropertyValue("overflow-x") || el.style.overflow).toBe("hidden");
  expect(el.style.minWidth).toBe("");
});
