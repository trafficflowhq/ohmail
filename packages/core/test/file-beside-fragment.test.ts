import { describe, it, expect } from "vitest";
import { normalizeMime, countRealFiles } from "../src/mime.js";

const PNG_B64 = "iVBORw0KGgo=";

/** `multipart/mixed` with html naming a cid and one image part carrying the id `logo`. */
function mixedWith(htmlRefs: string): string {
  return [
    "Message-ID: <Links-2@Example.com>",
    "From: Sender <sender@example.com>",
    "To: reader@example.com",
    "Subject: With a fragment link",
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

describe("a web link whose fragment or query names cid: is not a reference", () => {
  it("keeps the image a FILE when html only links to a fragment containing cid:", async () => {
    const m = await normalizeMime(mixedWith('<a href="https://files.invalid/#cid:logo">Open</a>'));
    const img = m.attachments.find((a) => a.contentId === "logo");
    expect(img, "the part must still be catalogued").toBeDefined();
    expect(img!.inline).toBe(false);
    expect(countRealFiles(m.attachments)).toBe(1);
  });

  it("keeps the image a FILE when html only links to a query containing cid:", async () => {
    const m = await normalizeMime(mixedWith('<a href="https://files.invalid/?cid:logo">Open</a>'));
    const img = m.attachments.find((a) => a.contentId === "logo");
    expect(img, "the part must still be catalogued").toBeDefined();
    expect(img!.inline).toBe(false);
    expect(countRealFiles(m.attachments)).toBe(1);
  });

  it("still promotes the image when a real reference follows the fragment link", async () => {
    const m = await normalizeMime(
      mixedWith('<a href="https://files.invalid/#cid:logo">Open</a><img src="cid:logo">'),
    );
    const img = m.attachments.find((a) => a.contentId === "logo");
    expect(img!.inline).toBe(true);
    expect(countRealFiles(m.attachments)).toBe(0);
  });
});