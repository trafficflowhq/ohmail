// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { sanitizeMailHtml } from "../src/MessageBody";

/** The same cid map the picture-semantics sister test uses: the message's own picture, as a blob. */
function walk(html: string) {
  return sanitizeMailHtml(html, { cidImages: new Map([["pass", "blob:pass"]]) });
}

describe("a heading holding a picture", () => {
  it("keeps a level 2 heading whose picture rides inside a bold run", () => {
    const result = walk(`<h2><strong><img src="cid:pass" alt="Pass"></strong></h2><p>Board here</p>`);
    expect(result.prose).toBe(true);
    expect(result.rich).toMatchObject([
      {
        kind: "heading",
        level: 2,
        children: [{ kind: "strong", children: [{ kind: "image", src: "blob:pass", alt: "Pass" }] }],
      },
      { kind: "rich", children: [{ kind: "text", text: "Board here" }] },
    ]);
  });

  it("leaves a wordless heading with only a space out", () => {
    const result = walk(`<h2><strong> </strong></h2><p>Board here</p>`);
    expect(result.rich).toMatchObject([
      { kind: "rich", children: [{ kind: "text", text: "Board here" }] },
    ]);
  });
});