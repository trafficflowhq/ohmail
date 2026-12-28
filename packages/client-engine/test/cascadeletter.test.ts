import { describe, expect, it } from "vitest";
import { hiddenByOwnStyle } from "../src/mail-render-rules.js";

/**
 * A paragraph styled display:none then display:block IS visible: the reader's unseen check must
 * read the last recognized display declaration, not any `display:none` anywhere in the attribute.
 */
describe("hiddenByOwnStyle reads the last display declaration", () => {
  it("keeps a paragraph a later visible declaration brings back", () => {
    expect(hiddenByOwnStyle("display:none;display:block")).toBe(false);
    expect(hiddenByOwnStyle("display:none!important;display:inline!important")).toBe(false);
    expect(hiddenByOwnStyle("display:block!important;display:none")).toBe(false);
  });

  it("keeps hiding when the later declaration is one no browser takes", () => {
    expect(hiddenByOwnStyle("display:none;display:none block")).toBe(true);
    expect(hiddenByOwnStyle("display:none;display:contents flex")).toBe(true);
    expect(hiddenByOwnStyle("display:none;display:inline flow-root")).toBe(false);
  });

  it("keeps hiding when the last declaration is an important none", () => {
    expect(hiddenByOwnStyle("display:none!important;display:block")).toBe(true);
  });
});