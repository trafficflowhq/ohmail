/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BodyText } from "../src/BodyText";

/**
 * A signed temperature or percentage limit — `>= -5 °C`, `>=+3%` — must keep its comparison sign:
 * the `>` after equals introduces a sign and a digit, so it is prose, not a quote marker, both
 * bare and inside quoted mail.
 */

function render(text: string): HTMLElement {
  const markup = renderToStaticMarkup(React.createElement(BodyText, { text }));
  const host = document.createElement("div");
  host.innerHTML = markup;
  return host;
}

describe("signed comparison limits in bodies", () => {
  it("a signed limit stays prose with no quote level", () => {
    for (const text of [">= -5 °C", ">=+3%"]) {
      const host = render(text);
      expect(host.textContent).toBe(text);
      expect(host.querySelectorAll("[data-quote-depth]")).toHaveLength(0);
    }
  });

  it("a quoted line keeps its outer quote and its inner signed limit", () => {
    const host = render("> >= −2 °C");
    expect(host.textContent).toBe(">= −2 °C");
    expect(host.querySelectorAll("[data-quote-depth]")).toHaveLength(1);
  });

  it("an ordinary quote marker still nests", () => {
    const host = render("> Earlier reply");
    expect(host.textContent).toBe("Earlier reply");
    const quotes = host.querySelectorAll("[data-quote-depth]");
    expect(quotes).toHaveLength(1);
    expect((quotes[0] as HTMLElement).getAttribute("data-quote-depth")).toBe("1");
  });
});