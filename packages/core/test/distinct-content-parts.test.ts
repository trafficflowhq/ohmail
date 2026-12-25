import { describe, it, expect } from "vitest";
import { referencesCid, normalizeMime, countRealFiles } from "../src/mime.js";

/**
 * A content-id that is a prefix of another ("logo" beside "logo2") must not let the shorter one
 * claim a match: a plain substring check reclassifies a real downloadable file as inline.
 */
describe("referencesCid reads the id to its boundary", () => {
  it("refuses a longer id that merely starts with the same letters", () => {
    expect(referencesCid('<img src="cid:logo2">', "logo")).toBe(false);
    expect(referencesCid('<img src="cid:logo2">', "logo2")).toBe(true);
  });

  it("treats a dash and a file extension as part of the id, not a boundary", () => {
    expect(referencesCid('<img src="cid:logo-2">', "logo")).toBe(false);
    expect(referencesCid('<img src="cid:logo.png">', "logo")).toBe(false);
  });

  it("continues past a prefix collision to a later exact occurrence", () => {
    expect(referencesCid('<img src="cid:logo2"><img src="cid:logo">', "logo")).toBe(true);
  });

  it("matches the exact id and stops at a delimiter: quote, paren, angle, whitespace, end of string", () => {
    expect(referencesCid('<img src="cid:logo" alt="mark">', "logo")).toBe(true);
    expect(referencesCid("background: url(cid:logo)", "logo")).toBe(true);
    expect(referencesCid("<img src=cid:logo>", "logo")).toBe(true);
    expect(referencesCid("<img src=cid:logo width=1>", "logo")).toBe(true);
    expect(referencesCid('<img src=\'cid:logo\'>', "logo")).toBe(true);
    expect(referencesCid("cid:logo", "logo")).toBe(true);
  });

  it("stays case-sensitive", () => {
    expect(referencesCid('<img src="cid:LOGO">', "logo")).toBe(false);
    expect(referencesCid('<img src="cid:logo">', "LOGO")).toBe(false);
  });

  it("keeps the null and empty guards", () => {
    expect(referencesCid(null, "logo")).toBe(false);
    expect(referencesCid("", "logo")).toBe(false);
    expect(referencesCid('<img src="cid:logo">', null)).toBe(false);
    expect(referencesCid('<img src="cid:logo">', "")).toBe(false);
  });
});

const PNG_B64 = "iVBORw0KGgo=";

/** `multipart/mixed` with html naming a cid and one image part carrying the id `logo`. */
function mixedWith(htmlRefs: string): string {
  return [
    "Message-ID: <Prefixes-1@Example.com>",
    "From: Sender <sender@example.com>",
    "To: reader@example.com",
    "Subject: With my mark",
    'Content-Type: multipart/mixed; boundary="M"',
    "",
    "--M",
    "Content-Type: text/html; charset=utf-8",
    "",
    `<p>Hello</p>${htmlRefs}<p>bye</p>`,
    "",
    "--M",
    "Content-Type: image/png",
    "Content-Transfer-Encoding: base64",
    "Content-ID: <logo>",
    "Content-Disposition: inline; filename=logo.png",
    "",
    PNG_B64,
    "",
    "--M--",
    "",
  ].join("\r\n");
}

describe("the promotion loop reads the reference to its boundary", () => {
  it("keeps the image a FILE when the html names only a longer id sharing its prefix", async () => {
    const m = await normalizeMime(mixedWith('<img src="cid:logo2">'));
    const img = m.attachments.find((a) => a.contentId === "logo");
    expect(img, "the part must still be catalogued").toBeDefined();
    expect(img!.inline).toBe(false);
    expect(countRealFiles(m.attachments)).toBe(1);
  });

  it("promotes the image when the html names exactly its id", async () => {
    const m = await normalizeMime(mixedWith('<img src="cid:logo">'));
    const img = m.attachments.find((a) => a.contentId === "logo");
    expect(img!.inline).toBe(true);
    expect(countRealFiles(m.attachments)).toBe(0);
  });

  it("tells an ampersand of the id from the end of it", () => {
    expect(referencesCid('<img src="cid:logo&amp;dark">', "logo")).toBe(false);
    expect(referencesCid("<td style=\"background:url(&#39;cid:logo&#39;)\">", "logo")).toBe(true);
  });

  it("keeps a picture that a style names between entities", () => {
    expect(referencesCid('<td style="background:url(&quot;cid:logo&quot;)">', "logo")).toBe(true);
  });
});