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

describe("words written loose beside list items", () => {
  it("keeps loose words of a bullet list as items of their own", () => {
    const nodes = walk("<p>Trip</p><ul>Gate 4<li>Bring ID</li>Board 10:00</ul>");
    expect(nodes).toHaveLength(2);
    expect(nodes?.[0]).toMatchObject({ kind: "rich", children: [{ kind: "text", text: "Trip" }] });
    const list = nodes?.[1];
    expect(list).toMatchObject({ kind: "list", ordered: false });
    if (list?.kind !== "list") return;
    expect(list.items.map(itemLines)).toEqual([["Gate 4"], ["Bring ID"], ["Board 10:00"]]);
  });

  it("merges loose words of a numbered list into the item before them", () => {
    const nodes = walk("<ol><li>One</li>Two</ol>");
    expect(nodes).toHaveLength(1);
    const list = nodes?.[0];
    expect(list).toMatchObject({ kind: "list", ordered: true });
    if (list?.kind !== "list") return;
    expect(list.items.map(itemLines)).toEqual([["One", "Two"]]);
    expect(list.items[0]?.[1]).toMatchObject({ kind: "rich", attribution: false, spacing: "line" });
  });

  it("keeps loose words of a numbered list before the list when no item precedes them", () => {
    const nodes = walk("<ol>Start here<li>One</li></ol>");
    expect(nodes).toHaveLength(2);
    expect(nodes?.[0]).toMatchObject({
      kind: "rich",
      attribution: false,
      spacing: "line",
      children: [{ kind: "text", text: "Start here" }],
    });
    const list = nodes?.[1];
    if (list?.kind !== "list") return;
    expect(list.items.map(itemLines)).toEqual([["One"]]);
  });

  it("keeps only the item when the loose nodes carry no words", () => {
    const nodes = walk("<ul>\n<li>Keep</li> <!-- note --> </ul>");
    expect(nodes).toHaveLength(1);
    const list = nodes?.[0];
    if (list?.kind !== "list") return;
    expect(list.items.map(itemLines)).toEqual([["Keep"]]);
  });

  it("spends nothing on the line breaks of a long list", () => {
    const nodes = walk(`<ul>${"\n<li>x</li>".repeat(1500)}\n</ul>`);
    const list = nodes?.[0];
    expect(list?.kind).toBe("list");
    if (list?.kind === "list") expect(list.items).toHaveLength(1500);
  });
});
