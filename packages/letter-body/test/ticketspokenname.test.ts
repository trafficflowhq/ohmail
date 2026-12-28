// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { sanitizeMailHtml } from "../src/MessageBody";

/** A picture with an empty alt but a spoken name must keep that name in prose and frame alike. */
function tripPicture(attr: string) {
  const result = sanitizeMailHtml(`<p>Trip<img src="cid:ticket" ${attr}></p>`, {
    cidImages: new Map([["ticket", "blob:ticket"]]),
  });
  const host = document.createElement("div");
  host.innerHTML = result.html;
  const img = host.querySelector("img");
  const para = result.rich?.[0] as { children?: unknown[] } | undefined;
  return {
    alt: img?.getAttribute("alt"),
    ariaLabel: img?.getAttribute("aria-label"),
    children: para?.children,
  };
}

describe("an embedded ticket keeps its spoken name", () => {
  it("keeps the aria-label as the walk name and the frame alt stays empty", () => {
    const { alt, ariaLabel, children } = tripPicture('alt="" aria-label=" Train ticket "');
    expect(alt).toBe("");
    expect(ariaLabel).toBe("Train ticket");
    expect(children).toMatchObject([
      { kind: "text", text: "Trip" },
      { kind: "image", src: "blob:ticket", alt: "Train ticket" },
    ]);
  });

  it("stays unnamed in the walk when only a title sits beside an empty alt", () => {
    const { alt, children } = tripPicture('alt="" title="Logo"');
    expect(alt).toBe("");
    expect(children).toMatchObject([{ kind: "text", text: "Trip" }, { kind: "image", alt: "" }]);
  });
});