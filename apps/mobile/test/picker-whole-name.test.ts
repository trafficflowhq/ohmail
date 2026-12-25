/**
 * A picker name at the limit stays whole text: a cut that would land between the halves of a pair backs up one unit,
 * so the picker is never handed a lone half character.
 */
import { describe, expect, it } from "vitest";
import { cleanFileName, NAME_MAX } from "../src/shell/file-save";

describe("the name at the picker limit stays whole", () => {
  it("drops a pair the cut would split, keeping the extension", () => {
    expect(cleanFileName(`${"a".repeat(115)}😀.pdf`)).toBe(`${"a".repeat(115)}.pdf`);
  });

  it("keeps the pair whole when the cut lands after it, dropping what follows", () => {
    expect(cleanFileName(`${"a".repeat(114)}😀x.pdf`)).toBe(`${"a".repeat(114)}😀.pdf`);
  });

  it("keeps a long plain stem whole, with and without an extension, at the limit", () => {
    expect(cleanFileName(`${"b".repeat(119)}😀`)).toBe("b".repeat(119));
    expect(cleanFileName(`${"b".repeat(118)}😀`)).toBe(`${"b".repeat(118)}😀`);
  });

  it("still caps plain ascii with its extension", () => {
    expect(cleanFileName(`${"a".repeat(130)}.pdf`)).toBe(`${"a".repeat(116)}.pdf`);
    expect(cleanFileName(`${"a".repeat(400)}.pdf`).length).toBe(NAME_MAX);
  });
});