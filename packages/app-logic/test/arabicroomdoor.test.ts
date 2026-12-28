import { describe, expect, it } from "vitest";
import { externalTargetOf, proseDestination } from "../src/session/open-external.js";

const base = "https://meet.example/room";

const arabicMarks = ["\u060C", "\u061B", "\u061F"] as const;

describe("Arabic sentence punctuation after a copied meeting link", () => {
  for (const mark of arabicMarks) {
    it(`peels a trailing mark ${mark.codePointAt(0)!.toString(16)} at the end of prose`, () => {
      const peeled = proseDestination(`${base}${mark}`);
      expect(peeled).toBe(base);
      expect(externalTargetOf(peeled, base)).toBe(base);
    });
  }

  it("keeps the mark inside the path when more path follows", () => {
    const kept = `${base}${arabicMarks[0]}desk`;
    expect(proseDestination(kept)).toBe(kept);
    expect(externalTargetOf(proseDestination(kept), base)).toBe(`${base}%D8%8Cdesk`);
  });
});
