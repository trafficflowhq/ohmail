import { describe, expect, it } from "vitest";

import { looksLikeHtmlPreview, snippetOfText } from "../src/message-preview.js";

describe("preview past padding that fills the body", () => {
  it("skips invisible padding before the first readable words", () => {
    expect(snippetOfText("\u200b ".repeat(110) + "Gate 5")).toBe("Gate 5");
    expect(snippetOfText("\u200b".repeat(210) + "Gate 5"), "without a space before the words").toBe("Gate 5");
  });

  it("falls back to the HTML alternative when only filler tokens remain", () => {
    expect(snippetOfText("\u200b\u00a0\u034f", "<p>Gate 5</p>")).toBe("Gate 5");
  });

  it("sees markup behind a zero-width non-joiner and keeps a real one inside a word", () => {
    expect(looksLikeHtmlPreview("\u200c <div>Train &amp; bus</div>")).toBe(true);
    expect(snippetOfText("\u200c <div>Train &amp; bus</div>")).toBe("Train & bus");
    expect(snippetOfText("A\u200cB", "<p>Other words</p>")).toBe("A\u200cB");
  });
});