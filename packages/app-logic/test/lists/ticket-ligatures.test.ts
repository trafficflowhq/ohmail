import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letterMatches, quickTerms } from "../../src/lists/quick-find.js";

/* Neutral names and subject; only the joined letter forms (U+FB00 to U+FB06) are the point. */
const letter = (snippet: string) =>
  ({
    id: "m1",
    from: { name: "Ana Example", address: "ana@example.test" },
    to: [{ name: "Bo Example", address: "bo@example.test" }],
    cc: [],
    subject: "Order details",
    snippet,
  }) as unknown as EngineMessage;

describe("a confirmation copied with joined letters", () => {
  it("finds the word when the pasted letter carries a joined ligature", () => {
    expect(letterMatches(letter("Con\ufb01rmation"), quickTerms("confirmation"))).toBe(true);
  });

  it("finds the word when the pasted query carries a joined ligature", () => {
    expect(letterMatches(letter("flight"), quickTerms("\ufb02ight"))).toBe(true);
  });

  it("keeps unrelated compatibility characters distinct", () => {
    expect(letterMatches(letter("flight \u2460"), quickTerms("flight 1"))).toBe(false);
  });
});
