/**
 * UMLAUT SPELLINGS: a path from the keyboard ("Bu" + combining diaeresis) and one from the mail
 * server ("Bü" as a single code point) must meet in the folder filter, whichever side is typed.
 */
import { describe, expect, it } from "vitest";
import { folderMatches } from "../../src/lists/folders.js";

const COMBINING = "Bu\u0308ro/Rechnung";
const PRECOMPOSED = "B\u00fcro/Rechnung";

describe("folderMatches with mixed uumlaut encodings", () => {
  it("precomposed query matches combining path", () => {
    expect(folderMatches(COMBINING, "B\u00dcRO/r")).toBe(true);
  });

  it("combining query matches precomposed path", () => {
    expect(folderMatches(PRECOMPOSED, "bu\u0308ro")).toBe(true);
  });

  it("keeps the existing partial input true", () => {
    expect(folderMatches("Bu\u0308ro", "Bu")).toBe(true);
  });

  it("stays false when the letters really differ", () => {
    expect(folderMatches("B\u00fcro", "Buro")).toBe(false);
  });
});
