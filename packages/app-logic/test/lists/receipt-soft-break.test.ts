import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letterMatches, quickTerms } from "../../src/lists/quick-find.js";

/* Neutral names and subject; only the soft hyphen (U+00AD) is the point. */
const letter = (snippet: string) =>
  ({
    id: "m1",
    from: { name: "Ana Example", address: "ana@example.test" },
    to: [{ name: "Bo Example", address: "bo@example.test" }],
    cc: [],
    subject: "Order details",
    snippet,
  }) as unknown as EngineMessage;

describe("a receipt word split by an invisible soft hyphen", () => {
  it("finds the word when the letter carries the soft hyphen", () => {
    expect(letterMatches(letter("Rech\u00ADnung"), quickTerms("rechnung"))).toBe(true);
  });

  it("finds the word when the pasted query carries the soft hyphen", () => {
    expect(letterMatches(letter("invoice"), quickTerms("in\u00ADvoice"))).toBe(true);
  });

  it("keeps a visible hyphen working as before", () => {
    expect(letterMatches(letter("Rech-nung"), quickTerms("rechnung"))).toBe(false);
    expect(letterMatches(letter("Rech-nung"), quickTerms("rech-nung"))).toBe(true);
  });
});
