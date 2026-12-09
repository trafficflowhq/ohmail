import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * THE IPHONE'S COOKIE JAR IS SEALED BEFORE THE PAGE LOADS. The shell's web view keeps the default store, because the
 * page's mail lives in its IndexedDB and must survive a relaunch (a non-persistent store would lose it). So the jar is
 * emptied, and from iOS 17 set to refuse every cookie, before the view is made, and the load waits for both.
 */
const swift = readFileSync(
  fileURLToPath(new URL("../modules/ohmail-shell/ios/ShellView.swift", import.meta.url)), "utf8",
);

describe("the iPhone shell's cookie jar", () => {
  it("is emptied and, from iOS 17, refuses every cookie before the view is made", () => {
    expect(swift).toMatch(/setCookiePolicy\(\.disallow\)/);
    expect(swift).toMatch(/removeData\(ofTypes: \[WKWebsiteDataTypeCookies\], modifiedSince: \.distantPast\)/);
    const sealed = swift.indexOf("ShellView.sealJar {");
    const made = swift.indexOf("self.make(list, at)", sealed);
    expect(sealed, "the view is made only once the jar is sealed").toBeGreaterThan(-1);
    expect(made).toBeGreaterThan(sealed);
  });

  it("keeps the inert document.cookie, so the page itself can set none", () => {
    expect(swift).toMatch(/Object\.defineProperty\(Document\.prototype,'cookie',\{get:function\(\)\{return ''\},set:function\(\)\{\}/);
  });
});
