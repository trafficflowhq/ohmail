import { afterEach, describe, expect, it, vi } from "vitest";
import { modGlyph } from "../src/keys/mod-glyph.js";

/** The compatibility UA: WebKitGTK may present a Macintosh UA for site compatibility. */
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";

function stubNavigator(platform: string, userAgent: string) {
  vi.stubGlobal("navigator", { platform, userAgent });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("modGlyph on a Mac compatibility user agent", () => {
  it("says Ctrl on Linux even with the Macintosh UA", () => {
    stubNavigator("Linux x86_64", UA);
    expect(modGlyph()).toBe("Ctrl");
  });

  it("says Ctrl on Windows even with the Macintosh UA", () => {
    stubNavigator("Win32", UA);
    expect(modGlyph()).toBe("Ctrl");
  });

  it("keeps the Macintosh fallback when the platform is empty", () => {
    stubNavigator("", UA);
    expect(modGlyph()).toBe("⌘");
  });
});
