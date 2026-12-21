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
    const android = readFileSync(new URL("../modules/ohmail-shell/android/src/main/java/app/ohmail/shell/ShellView.kt", import.meta.url), "utf8");
    expect(swift).toContain("config.websiteDataStore = .default()");
    expect(swift).toContain("removeData(ofTypes: [WKWebsiteDataTypeCookies]");
    expect(android).toContain("domStorageEnabled = true");
    expect(swift).toMatch(/setCookiePolicy\(\.disallow\)/);
    expect(swift).toMatch(/removeData\(ofTypes: \[WKWebsiteDataTypeCookies\], modifiedSince: \.distantPast\)/);
    const sealed = swift.indexOf("ShellView.sealJar {");
    const made = swift.indexOf("self.make(list, at)", sealed);
    expect(sealed, "the view is made only once the jar is sealed").toBeGreaterThan(-1);
    expect(made).toBeGreaterThan(sealed);
  });

  it("waits for the keeper families and reports a transient gap before trying a word", () => {
    const screen = readFileSync(new URL("../src/shell/ShellScreen.tsx", import.meta.url), "utf8");
    expect(screen).toMatch(/setFamilies\([\s\S]*?\.then\(\(\) => scopeOf\([\s\S]*?if \(live\) setScope\(s\)/);
    expect(swift).toMatch(/scope = next\s+asked\(\)/);
    expect(swift).toMatch(/func asked\(\) \{\s+destroyWeb\(\)/);
    expect(swift).toMatch(/guard let live = [^\n]+scope else \{\s+return answer[^\n]+"notReady"/);
    expect(swift).toMatch(/case "keep":[\s\S]*?guard !k.families.isEmpty else [^\n]+"notReady"[\s\S]*?k\.keep\(live/);
  });

  it("keeps the inert document.cookie, so the page itself can set none", () => {
    expect(swift).toMatch(/Object\.defineProperty\(Document\.prototype,'cookie',\{get:function\(\)\{return ''\},set:function\(\)\{\}/);
  });
});
