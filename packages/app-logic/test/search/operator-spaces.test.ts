/**
 * WHAT A PASTED SEARCH CARRIES IN ITS SPACES: a line can hold narrow no-break, em, ideographic, no-break spaces, a
 * tab or an ordinary space, and each of them ends a token just like a space typed on the keyboard does.
 */

import { describe, expect, it } from "vitest";
import { justFinished, parseOperators, withoutOperator } from "../../src/search/operators.js";

const SEPARATORS = [
  ["narrow no-break", " "],
  ["em space", " "],
  ["ideographic space", "　"],
  ["no-break space", " "],
  ["tab", "\t"],
  ["ordinary space", " "],
] as const;

describe("an operator finished by any space a paste can carry", () => {
  for (const [name, sep] of SEPARATORS) {
    const finished = `plan${sep}is:unread${sep}`;
    const stillTyping = `plan${sep}is:unread`;
    const entry = { key: "is", value: "unread", at: 5, end: 14 };

    it(`takes the operator done before a ${name}`, () => {
      const parsed = parseOperators(finished);
      expect(parsed.words).toBe("plan");
      expect(parsed.open).toBeNull();
      expect(parsed.done).toEqual([entry]);
      expect(justFinished(finished)).toEqual(entry);
      expect(withoutOperator(finished, entry)).toBe("plan ");
    });

    it(`takes the operator still open after a ${name}`, () => {
      const parsed = parseOperators(stillTyping);
      expect(parsed.done).toEqual([]);
      expect(parsed.open).toEqual(entry);
      expect(justFinished(stillTyping)).toBeNull();
    });
  }

  it("keeps a zero-width space inside the word", () => {
    const parsed = parseOperators(`pla​n is:unread `);
    expect(parsed.words).toBe(`pla​n`);
    expect(parsed.done).toEqual([{ key: "is", value: "unread", at: 6, end: 15 }]);
  });
});
