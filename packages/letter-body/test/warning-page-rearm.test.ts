/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { ASK_ATTR, armAsks } from "../src/link-ask";

const ADDRESS = "https://example.invalid/";
const page = () => "<p>Open this link?</p>";

/** A detached letter document with two marked links and no address on either. */
function twoAnchors(): Document {
  const doc = document.implementation.createHTMLDocument("letter");
  for (let i = 0; i < 2; i += 1) {
    const a = doc.createElement("a");
    a.setAttribute(ASK_ATTR, ADDRESS);
    doc.body.append(a);
  }
  return doc;
}

function hrefs(doc: Document): (string | null)[] {
  return [...doc.querySelectorAll<HTMLAnchorElement>(`a[${ASK_ATTR}]`)].map((a) => a.getAttribute("href"));
}

/** Stubs the object URLs: each mint answers with the next `blob:page-…`; each revoke is recorded. */
function stubObjectUrls(revoked: string[]): { create: unknown; revoke: unknown } {
  let minted = 0;
  const urlStatics = URL as unknown as Record<string, unknown>;
  const had = { create: urlStatics.createObjectURL, revoke: urlStatics.revokeObjectURL };
  urlStatics.createObjectURL = (): string => {
    minted += 1;
    return `blob:page-${minted}`;
  };
  urlStatics.revokeObjectURL = (blob: string): void => {
    revoked.push(blob);
  };
  return { create: had.create, revoke: had.revoke };
}

describe("arming a frame twice", () => {
  it("points the marked links at a fresh page after cleanup released the first", () => {
    const doc = twoAnchors();
    const revoked: string[] = [];
    const had = stubObjectUrls(revoked);
    try {
      const release = armAsks(doc, page);
      release();
      release();
      armAsks(doc, page);
      expect(hrefs(doc)).toEqual(["blob:page-2", "blob:page-2"]);
      expect(revoked.filter((blob) => blob === "blob:page-1")).toHaveLength(1);
    } finally {
      URL.createObjectURL = had.create as typeof URL.createObjectURL;
      URL.revokeObjectURL = had.revoke as typeof URL.revokeObjectURL;
    }
  });

  it("takes back the href it installed only where the link still holds it", () => {
    const doc = twoAnchors();
    const revoked: string[] = [];
    const had = stubObjectUrls(revoked);
    try {
      armAsks(doc, page)();
      const release = armAsks(doc, page);
      doc.querySelectorAll<HTMLAnchorElement>(`a[${ASK_ATTR}]`)[0].setAttribute("href", "#local");
      release();
      expect(hrefs(doc)).toEqual(["#local", null]);
      expect(revoked).toEqual(["blob:page-1", "blob:page-2"]);
    } finally {
      URL.createObjectURL = had.create as typeof URL.createObjectURL;
      URL.revokeObjectURL = had.revoke as typeof URL.revokeObjectURL;
    }
  });
});