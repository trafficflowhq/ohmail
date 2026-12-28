/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BodyText } from "../src/BodyText";

/**
 * A floor written with a spelled-out currency ("CHF", "EUR") has no currency symbol, so the
 * old quantity lookahead missed it and the `>` was consumed as a quote marker: ">= CHF 100"
 * became "= CHF 100" at one level. A greater-than stays prose before an amount with a sign or a
 * three-letter code; a quoted formula keeps its marker.
 */

function render(text: string): HTMLElement {
  const markup = renderToStaticMarkup(React.createElement(BodyText, { text }));
  const host = document.createElement("div");
  host.innerHTML = markup;
  return host;
}

describe("minimum order floors in bodies", () => {
  it("a floor with a spelled-out currency keeps its greater-than and no quote level", () => {
    const host = render(">= CHF 100");
    expect(host.textContent).toBe(">= CHF 100");
    expect(host.querySelectorAll("[data-quote-depth]")).toHaveLength(0);
  });

  it("a quoted line keeps its one outer quote around a spelled-out floor", () => {
    const host = render("> >= EUR 50");
    expect(host.textContent).toBe(">= EUR 50");
    expect(host.querySelectorAll("[data-quote-depth]")).toHaveLength(1);
  });

  it("an ordinary quote marker still nests", () => {
    const host = render("> Earlier");
    expect(host.textContent).toBe("Earlier");
    expect(host.querySelectorAll("[data-quote-depth]")).toHaveLength(1);
  });

  it("a quoted formula is no amount", () => {
    const host = render(">=SUM(total)");
    expect(host.textContent).toBe("=SUM(total)");
    expect(host.querySelectorAll("[data-quote-depth]")).toHaveLength(1);
  });
});
