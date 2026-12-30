import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letterMatches, quickTerms } from "../../src/lists/quick-find.js";

/*
 * An older letter, stored by an older build, may lack `to` and `cc` entirely — the shape
 * test/search/old-copy-recipient.test.ts takes off by destructuring and pins for the narrowing
 * and the index, and every other reader in this area guards with `?? []` ("an older row may lack
 * `to` and `cc` entirely"). The list's own find-field reads the same rows.
 */
const olderLetter = (): EngineMessage => {
  const whole = {
    id: "old-1",
    from: { name: "Sigrid Feld", address: "sigrid@feld.example" },
    to: [{ name: "Andi Berger", address: "andi@berger.example" }],
    cc: [],
    subject: "Rechnung 2026-1188",
    snippet: "Anbei die Rechnung für die Glasur",
  };
  const { to: droppedTo, cc: droppedCc, ...rest } = whole;
  void droppedTo;
  void droppedCc;
  return rest as unknown as EngineMessage;
};

describe("the list's find-field over an older letter", () => {
  it("narrows by the words the letter holds, without the missing lists", () => {
    const m = olderLetter();
    expect(() => letterMatches(m, quickTerms("rechnung"))).not.toThrow();
    expect(letterMatches(m, quickTerms("rechnung"))).toBe(true);
    expect(letterMatches(m, quickTerms("sigrid"))).toBe(true);
    expect(letterMatches(m, quickTerms("kiln"))).toBe(false);
  });
});
