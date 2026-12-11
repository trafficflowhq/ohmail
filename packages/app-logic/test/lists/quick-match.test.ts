import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { letterMatches, quickTerms } from "../../src/lists/quick-find.js";

const letter = (i: number, subject = `Glaze order ${i}`) =>
  ({
    id: `m${i}`,
    from: { name: "Zoë Müller", address: `zoe${i}@atelier.example` },
    to: [{ name: "Andi Berger", address: "andi@berger.example" }],
    cc: [],
    subject,
    snippet: "Die Lieferung kommt am Donnerstag",
  }) as unknown as EngineMessage;

afterEach(() => vi.restoreAllMocks());

describe("the list's match, key by key", () => {
  it("folds each letter's words once: a later key over the same letters only compares", () => {
    const letters = Array.from({ length: 200 }, (_, i) => letter(i));
    const fold = vi.spyOn(String.prototype, "normalize");
    expect(letters.filter((m) => letterMatches(m, quickTerms("an"))).length).toBe(200);
    const first = fold.mock.calls.length;
    expect(first).toBeGreaterThanOrEqual(200);
    for (const words of ["and", "andi", "andi b", "andi berger"]) {
      const terms = quickTerms(words);
      expect(letters.filter((m) => letterMatches(m, terms)).length).toBe(200);
    }
    /* Only the typed words were folded again, never a letter. */
    expect(fold.mock.calls.length - first).toBe(4);
  });

  it("still finds accents folded, and a changed letter by its new words", () => {
    const was = letter(1);
    expect(letterMatches(was, quickTerms("zoe muller"))).toBe(true);
    expect(letterMatches(was, quickTerms("kiln"))).toBe(false);
    const changed = { ...was, subject: "Kiln is fixed" } as EngineMessage;
    expect(letterMatches(changed, quickTerms("kiln"))).toBe(true);
    expect(letterMatches(was, quickTerms("glaze"))).toBe(true);
  });
});
