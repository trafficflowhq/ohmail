/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BodyText } from "../src/BodyText";

/**
 * A numeric threshold like `>= 18 years` must not be read as a quote marker: the `>` belongs to
 * the comparison. Inside quoted mail too — the outer `>` is a quote level, the inner `>=` is
 * prose and survives whole.
 */

function render(text: string): HTMLElement {
  const markup = renderToStaticMarkup(React.createElement(BodyText, { text }));
  const host = document.createElement("div");
  host.innerHTML = markup;
  return host;
}

describe("numeric comparison sign in bodies", () => {
  it("a bare >= threshold stays prose with no quote level", () => {
    for (const text of [">= 18 years", ">=20 kg"]) {
      const host = render(text);
      expect(host.textContent).toBe(text);
      expect(host.querySelectorAll("[data-quote-depth]")).toHaveLength(0);
    }
  });

  it("a quoted line keeps its outer quote and its inner >= sign", () => {
    const host = render("> >= 18 years");
    expect(host.textContent).toBe(">= 18 years");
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