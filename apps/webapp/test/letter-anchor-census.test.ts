/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import { sanitizeMailHtml } from "../../../packages/letter-body/src/MessageBody";
import { externalTargetOf, mailtoTargetOf } from "@ohmail/app-logic/session/open-external";

it("every live letter anchor has one shared destination and a script-free new-window route", () => {
  const raw = ["https://example.test/view", "http://example.test/unsubscribe", "https:example.test/tracking", "mailto:?subject=Write", "cid:part", "javascript:void(0)", "data:,test", "file:///tmp", "ohmail:home", "https://"];
  const mail = sanitizeMailHtml(raw.map((url) => `<a target="_self" href="${url}">read</a>`).join(""));
  const doc = new DOMParser().parseFromString(mail.html, "text/html");
  const anchors = [...doc.querySelectorAll("a[href], area[href]")];
  expect(anchors).toHaveLength(4);
  for (const a of anchors) {
    const href = a.getAttribute("href")!;
    const url = externalTargetOf(href, document.baseURI);
    if (url) expect(mail.links).toContain(url);
    else expect(mailtoTargetOf(href, document.baseURI)).toBe(href);
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")?.split(" ")).toEqual(expect.arrayContaining(["noopener", "noreferrer"]));
  }
});
