/**
 * A list pasted with empty lines between its items stays one list when the next line goes on
 * with it: the next number of a numbered list, or a bullet after a bullet. Anything else after
 * an empty line ends the list, and the empty line stays in the letter as before.
 */
import { describe, expect, it } from "vitest";
import { textBlocks } from "../../src/write/editor/paste.js";

describe("a pasted list with empty lines between its items is still one list", () => {
  it("keeps one numbered list of three when each item stands apart by an empty line", () => {
    expect(textBlocks("1. first\n\n2. second\n\n3. third")).toEqual([
      { kind: "ordered", items: ["first", "second", "third"] },
    ]);
  });

  it("keeps one bullet list of two when each item stands apart by an empty line", () => {
    expect(textBlocks("- first\n\n- second")).toEqual([{ kind: "bullet", items: ["first", "second"] }]);
  });

  it("ends the list at a line that does not go on with it, and the empty line stays", () => {
    expect(textBlocks("1. first\n\ntake note")).toEqual([
      { kind: "ordered", items: ["first"] },
      { kind: "lines", lines: ["", "take note"] },
    ]);
  });

  it("leaves a number that skips its place a plain line", () => {
    expect(textBlocks("1. first\n\n3. third")).toEqual([
      { kind: "ordered", items: ["first"] },
      { kind: "lines", lines: ["", "3. third"] },
    ]);
  });

  it("starts a second list for a bullet that turns into a number, the empty line between", () => {
    expect(textBlocks("- first\n\n1. second")).toEqual([
      { kind: "bullet", items: ["first"] },
      { kind: "lines", lines: [""] },
      { kind: "ordered", items: ["second"] },
    ]);
  });

  it("reads a list without empty lines as before", () => {
    expect(textBlocks("1. first\n2. second\n- third")).toEqual([
      { kind: "ordered", items: ["first", "second"] },
      { kind: "bullet", items: ["third"] },
    ]);
  });
});
