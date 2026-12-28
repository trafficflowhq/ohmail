/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BodyText } from "../src/BodyText";

/**
 * A monetary or metric floor — `>= €50`, a thin-space quantity, `>= .5 mg` — keeps its
 * comparison sign: after the equals there may be horizontal whitespace (including Unicode
 * space separators), a sign, a currency symbol and a fractional digit, so the `>` after
 * equals is prose, not a quote marker, bare and inside quoted mail alike.
 */

function render(text: string): HTMLElement {
  const markup = renderToStaticMarkup(React.createElement(BodyText, { text }));
  const host = document.createElement("div");
  host.innerHTML = markup;
  return host;
}

describe("price floors and fractional limits in bodies", () => {
  it("a euro or metric floor stays prose with no quote level", () => {
    const plain = render(">= €50");
    const spaced = render(">=\u00a020 kg");
    expect(plain.textContent).toBe(">= €50");
    expect(spaced.textContent).toBe(">=\u00a020 kg");
    expect(plain.querySelectorAll("[data-quote-depth]")).toHaveLength(0);
    expect(spaced.querySelectorAll("[data-quote-depth]")).toHaveLength(0);
  });

  it("a quoted line keeps its outer quote and its inner fractional floor", () => {
    const host = render("> >= .5 mg");
    expect(host.textContent).toBe(">= .5 mg");
    expect(host.querySelectorAll("[data-quote-depth]")).toHaveLength(1);
  });

  it("an ordinary quote marker still nests", () => {
    const host = render("> Earlier");
    expect(host.textContent).toBe("Earlier");
    const quotes = host.querySelectorAll("[data-quote-depth]");
    expect(quotes).toHaveLength(1);
    expect((quotes[0] as HTMLElement).getAttribute("data-quote-depth")).toBe("1");
  });
});