// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BodyText } from "../src/BodyText";
import { buildRichNodes } from "../src/MessageBody";

/** Walk one detached fragment exactly as the walker sees a sanitized document. */
function walk(html: string) {
  const host = document.createElement("div");
  host.innerHTML = html;
  return buildRichNodes(host, new Set<string>());
}

/** The walker's nodes through the prose sink, parsed in a fresh div. */
function render(html: string): HTMLElement {
  const nodes = walk(html);
  if (nodes === null) throw new Error("the walker found no nodes");
  const markup = renderToStaticMarkup(React.createElement(BodyText, { text: "", rich: nodes }));
  const host = document.createElement("div");
  host.innerHTML = markup;
  return host;
}

/** The rendered rows' text, in the order they appear. */
function rowTexts(host: HTMLElement): string[] {
  return [...host.querySelectorAll("table tr")].map((tr) => tr.textContent);
}

describe("a statement table whose footer comes before its body", () => {
  it("reads the total row after the body rows, as the eye expects", () => {
    const host = render(
      "<table><thead><tr><th>Item</th><th>CHF</th></tr></thead>" +
        "<tfoot><tr><th>Total</th><td>60</td></tr></tfoot>" +
        "<tbody><tr><td>Lunch</td><td>40</td></tr><tr><td>Taxi</td><td>20</td></tr></tbody></table>",
    );
    expect(rowTexts(host)).toEqual(["ItemCHF", "Lunch40", "Taxi20", "Total60"]);
  });

  it("holds the same order when the body rows sit in consecutive groups", () => {
    const host = render(
      "<table><thead><tr><th>Item</th><th>CHF</th></tr></thead>" +
        "<tfoot><tr><th>Total</th><td>60</td></tr></tfoot>" +
        "<tbody><tr><td>Lunch</td><td>40</td></tr></tbody>" +
        "<tbody><tr><td>Taxi</td><td>20</td></tr></tbody></table>",
    );
    expect(rowTexts(host)).toEqual(["ItemCHF", "Lunch40", "Taxi20", "Total60"]);
  });
});