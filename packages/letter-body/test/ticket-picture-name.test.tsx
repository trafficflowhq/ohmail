// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { buildRichNodes } from "../src/MessageBody";

const OWNED = new Set(["blob:ticket"]);

/** Walk one detached fragment exactly as the walker sees a sanitized document. */
function walk(html: string): ReturnType<typeof buildRichNodes> {
  const host = document.createElement("div");
  host.innerHTML = html;
  return buildRichNodes(host, OWNED);
}

/** The alt of the first image node the walk produced. */
function firstImageAlt(html: string): unknown {
  const nodes = walk(`<p><img src="blob:ticket" ${html}></p>`);
  const children = nodes?.[0] as { children?: { kind: string; alt?: string }[] };
  return children.children?.find((c) => c.kind === "image")?.alt;
}

describe("a picture labelled only in prose keeps its name", () => {
  it("falls back to a trimmed aria-label when no alt is written", () => {
    expect(firstImageAlt('aria-label=" Ticket " title="Other"')).toBe("Ticket");
  });

  it("falls back to title when no alt and no aria-label are written", () => {
    expect(firstImageAlt('title="Ticket"')).toBe("Ticket");
  });

  it("keeps an explicit empty alt empty over a title", () => {
    expect(firstImageAlt('alt="" title="Ticket"')).toBe("");
  });

  it("stays empty for a picture the sender hid from the reading order", () => {
    expect(firstImageAlt('role="presentation" title="Ticket"')).toBe("");
  });

  it("keeps an explicit alt over a title", () => {
    expect(firstImageAlt('alt="Pass" title="Ticket"')).toBe("Pass");
  });
});