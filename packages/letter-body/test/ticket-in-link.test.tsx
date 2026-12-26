// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { buildRichNodes } from "../src/MessageBody";

const LEAD = "<p>Here</p>";
const LINKED = '<p><a href="https://example.invalid/t"><img src="blob:ticket" alt="Ticket"></a></p>';
const BOLDED = '<p><strong><img src="blob:ticket" alt="Ticket"></strong></p>';
const OWNED = new Set(["blob:ticket"]);

/** Walk one detached fragment exactly as the walker sees a sanitized document. */
function walk(html: string, own: ReadonlySet<string>) {
  const host = document.createElement("div");
  host.innerHTML = html;
  return buildRichNodes(host, own);
}

describe("a wrapped ticket picture keeps its own line", () => {
  it("holds the picture inside a link after the prose", () => {
    const nodes = walk(LEAD + LINKED, OWNED);
    expect(nodes).toHaveLength(2);
    expect(nodes?.[0]).toMatchObject({ kind: "rich", children: [{ kind: "text", text: "Here" }] });
    expect(nodes?.[1]).not.toMatchObject({ blank: true });
    expect(nodes?.[1]).toMatchObject({
      kind: "rich",
      children: [
        {
          kind: "link",
          href: "https://example.invalid/t",
          children: [{ kind: "image", src: "blob:ticket", alt: "Ticket" }],
        },
      ],
    });
  });

  it("holds the picture inside a bold run after the prose", () => {
    const nodes = walk(LEAD + BOLDED, OWNED);
    expect(nodes).toHaveLength(2);
    expect(nodes?.[1]).not.toMatchObject({ blank: true });
    expect(nodes?.[1]).toMatchObject({
      kind: "rich",
      children: [{ kind: "strong", children: [{ kind: "image", src: "blob:ticket", alt: "Ticket" }] }],
    });
  });

  it("drops the blob when this message owns no picture", () => {
    const nodes = walk(LEAD + LINKED, new Set<string>());
    expect(nodes).toHaveLength(1);
    expect(nodes?.[0]).toMatchObject({ kind: "rich", children: [{ kind: "text", text: "Here" }] });
  });
});