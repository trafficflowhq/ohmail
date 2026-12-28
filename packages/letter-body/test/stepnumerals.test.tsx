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

describe("ordered steps keep the numbers the sender wrote", () => {
  it("carries the list's start and the one item that named its own value", () => {
    const host = render('<ol start="4"><li>Board</li>Gate 4<li value="9">Sit</li><li>Wait</li></ol>');
    const list = host.querySelector("ol");
    expect(list?.getAttribute("start")).toBe("4");
    const items = [...(list?.querySelectorAll("li") ?? [])];
    expect(items).toHaveLength(3);
    expect(items.map((li) => li.getAttribute("value"))).toEqual([null, "9", null]);
    expect(items[0]?.textContent).toContain("Gate 4");
  });

  it("keeps both explicit zeroes", () => {
    const host = render('<ol start="0"><li>A</li><li value="0">B</li></ol>');
    const list = host.querySelector("ol");
    expect(list?.getAttribute("start")).toBe("0");
    const items = [...(list?.querySelectorAll("li") ?? [])];
    expect(items.map((li) => li.getAttribute("value"))).toEqual([null, "0"]);
  });

  it("leaves an ordinary list with no numbering attributes", () => {
    const host = render('<ol><li>A</li><li value="">B</li></ol>');
    const list = host.querySelector("ol");
    expect(list?.hasAttribute("start")).toBe(false);
    const items = [...(list?.querySelectorAll("li") ?? [])];
    expect(items.map((li) => li.hasAttribute("value"))).toEqual([false, false]);
  });

  it("goes on counting past a number no browser reads", () => {
    const host = render('<ol start="4"><li>A</li><li value="2147483648">B</li><li value="-2">C</li></ol>');
    const items = [...host.querySelectorAll("ol li")];
    expect(items.map((li) => li.getAttribute("value"))).toEqual([null, null, "-2"]);
  });
});
