// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import type { BodyNode } from "../src/BodyText";
import { buildRichNodes } from "../src/MessageBody";

/** Walk one detached fragment exactly as the walker sees a sanitized document. */
function walk(html: string): BodyNode[] | null {
  const host = document.createElement("div");
  host.innerHTML = html;
  return buildRichNodes(host, new Set<string>());
}

/** The text of every preformatted block the walk produced. */
function pres(nodes: BodyNode[] | null): string[] {
  return (nodes ?? []).filter((n): n is Extract<BodyNode, { kind: "pre" }> => n.kind === "pre").map((n) => n.text);
}

describe("a picture inside a pre keeps its name in the text", () => {
  it("reads the alt text of an image among the pre's lines", () => {
    expect(pres(walk("<pre>Train: <img alt=\"ICE 72\">\nGate 5</pre>"))).toEqual(["Train: ICE 72\nGate 5"]);
  });

  it("reads an aria-labelled picture and keeps an empty alt invisible", () => {
    expect(pres(walk("<pre><img aria-label=\"Delayed\"></pre>"))).toEqual(["Delayed"]);
    expect(pres(walk("<pre>A<img alt=\"\" title=\"logo\"><br>B</pre>"))).toEqual(["A\nB"]);
  });
});