import { describe, expect, it } from "vitest";
import { wordsAsked } from "../../src/search/question.js";
import { justFinished, parseOperators } from "../../src/search/operators.js";

/**
 * A name started with a quote and not yet closed: the next space must not hand the field a finished filter with a
 * value that is only half a person. The whole token stays words until the closing quote lands.
 */
describe("an unclosed quote keeps the token words", () => {
  it("budget with a half-typed quoted name keeps all of it as words", () => {
    expect(wordsAsked('budget from:"Anna', "people")).toBe('budget from:"Anna');
  });

  it.each([
    ['from:"Anna ', 'from:"Anna'],
    ['to:"Lee ', 'to:"Lee'],
  ])("the space after %j finishes nothing", (typed, words) => {
    expect(justFinished(typed)).toBeNull();
    expect(parseOperators(typed)).toEqual({ words, done: [], open: null });
  });

  it("a closed name still finishes at its place", () => {
    expect(justFinished('from:"anna" ')).toEqual({ key: "from", value: '"anna"', at: 0, end: 11 });
  });
});
