// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import type { BodyNode, InlineNode } from "../src/BodyText";
import { buildRichNodes } from "../src/MessageBody";

/** Walk one detached fragment exactly as the walker sees a sanitized document. */
function walk(html: string): BodyNode[] | null {
  const host = document.createElement("div");
  host.innerHTML = html;
  return buildRichNodes(host, new Set<string>());
}

function words(nodes: InlineNode[]): string {
  let s = "";
  for (const n of nodes) {
    if (n.kind === "text") s += n.text;
    else if (n.kind === "break") s += "\n";
    else if (n.kind !== "image") s += words(n.children);
  }
  return s;
}

/** What one list item draws, one entry per line, whitespace-only lines dropped. */
function itemLines(item: BodyNode[]): string[] {
  const lines: string[] = [];
  for (const n of item) {
    if (n.kind === "rich") {
      const line = words(n.children);
      if (line.trim() !== "") lines.push(line);
    }
  }
  return lines;
}

describe("numbered instructions keep their step numbers beside stray blocks", () => {
  it("merges a block written between items into the item before it, not a new step", () => {
    const nodes = walk("<ol><strong>Directions</strong><li>Board</li><div>Gate 4</div><li>Sit</li></ol>");
    expect(nodes).toHaveLength(2);
    expect(nodes?.[0]).toMatchObject({
      kind: "rich",
      attribution: false,
      spacing: "line",
      children: [{ kind: "text", text: "Directions" }],
    });
    const list = nodes?.[1];
    expect(list).toMatchObject({ kind: "list", ordered: true });
    if (list?.kind !== "list") return;
    expect(list.items.map(itemLines)).toEqual([
      ["Board", "Gate 4"],
      ["Sit"],
    ]);
  });

  it("keeps the two items when loose words sit between them", () => {
    const nodes = walk("<ol><li>Board</li>Gate 4<li>Sit</li></ol>");
    expect(nodes).toHaveLength(1);
    const list = nodes?.[0];
    if (list?.kind !== "list") return;
    expect(list.items.map(itemLines)).toEqual([
      ["Board", "Gate 4"],
      ["Sit"],
    ]);
  });

  it("numbers the blocks of a list its sender wrote without items", () => {
    const list = walk("<ol><div>Board</div><div>Sit</div></ol>")?.[0];
    expect(list).toMatchObject({ kind: "list", ordered: true });
    if (list?.kind !== "list") return;
    expect(list.items.map(itemLines)).toEqual([["Board"], ["Sit"]]);
  });
});
