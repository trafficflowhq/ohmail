import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letterMatches, quickTerms } from "../../src/lists/quick-find.js";

/* Neutral names and subject; only the invisible break controls are the point. */
const letter = (subject: string) =>
  ({
    id: "m1",
    from: { name: "Ana Example", address: "ana@example.test" },
    to: [{ name: "Bo Example", address: "bo@example.test" }],
    cc: [],
    subject,
    snippet: "",
  }) as unknown as EngineMessage;

describe("a bill with an invisible line break in its subject", () => {
  it("finds the word when the stored subject carries a zero width space", () => {
    expect(letterMatches(letter("Rech\u200bnung Mai"), quickTerms("rechnung"))).toBe(true);
  });

  it("finds the word when the stored subject carries a zero width space elsewhere", () => {
    expect(letterMatches(letter("Liefer\u200btermin"), quickTerms("Liefertermin"))).toBe(true);
  });

  it("keeps a visible hyphen distinct from a joined word", () => {
    expect(letterMatches(letter("Rech-nung"), quickTerms("rechnung"))).toBe(false);
  });
});
