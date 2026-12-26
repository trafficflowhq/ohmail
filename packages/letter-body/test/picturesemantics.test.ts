// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { sanitizeMailHtml } from "../src/MessageBody";

/**
 * A picture the sender gave no alt to still has to be hearable. A role of `img` or an
 * explicit `aria-hidden="false"` is the sender SAYING the picture is in the reading order,
 * so neither may count as a name: the fallback names it "Picture" in the frame and in the
 * walk alike. Only role none/presentation or aria-hidden true silence a picture.
 */
function picture(attr: string) {
  const result = sanitizeMailHtml(`<p>Ticket<img src="cid:ticket" ${attr}></p>`, {
    cidImages: new Map([["ticket", "blob:ticket"]]),
  });
  const host = document.createElement("div");
  host.innerHTML = result.html;
  const img = host.querySelector("img");
  const para = result.rich?.[0] as { children?: unknown[] } | undefined;
  return { alt: img?.getAttribute("alt"), children: para?.children };
}

describe("a picture the sender marked as an image", () => {
  it("is named Picture in the frame and the walk by role img alone", () => {
    const { alt, children } = picture('role="img"');
    expect(alt).toBe("Picture");
    expect(children).toMatchObject([{ kind: "text", text: "Ticket" }, { kind: "image", alt: "Picture" }]);
  });

  it("is named Picture in the frame and the walk by aria-hidden false alone", () => {
    const { alt, children } = picture('aria-hidden="false"');
    expect(alt).toBe("Picture");
    expect(children).toMatchObject([{ kind: "text", text: "Ticket" }, { kind: "image", alt: "Picture" }]);
  });

  it("stays unnamed in role presentation, in the frame and the walk alike", () => {
    const { alt, children } = picture('role="presentation"');
    expect(alt).toBeNull();
    expect(children).toMatchObject([{ kind: "text", text: "Ticket" }, { kind: "image", alt: "" }]);
  });
});