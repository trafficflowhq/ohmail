import { describe, expect, it } from "vitest";
import { parseRecipients } from "../../src/writing/compose.js";
import { pastedRecipients } from "../../src/writing/recipient-lines.js";

describe("a pasted list of name and address cells", () => {
  it("pairs the name with the address beside it, in the order pasted", () => {
    const { chips, tail } = pastedRecipients("Tavi Lume\ttavi@lume.example\nNeri Lume\tneri@lume.example");
    expect(chips).toEqual(["Tavi Lume <tavi@lume.example>", "Neri Lume <neri@lume.example>"]);
    expect(tail).toBe("");
    expect(parseRecipients(chips.join(", "))).toEqual({
      addresses: [
        { name: "Tavi Lume", address: "tavi@lume.example" },
        { name: "Neri Lume", address: "neri@lume.example" },
      ],
      invalid: [],
    });
  });

  it("pairs the two cells whichever order they come in", () => {
    const { chips, tail } = pastedRecipients("tavi@lume.example\tTavi Lume\nneri@lume.example\tNeri Lume");
    expect(chips).toEqual(["Tavi Lume <tavi@lume.example>", "Neri Lume <neri@lume.example>"]);
    expect(tail).toBe("");
  });

  it("keeps a name holding a comma as one quoted name", () => {
    const { chips } = pastedRecipients("Lume, Tavi\ttavi@lume.example");
    expect(chips).toEqual(['"Lume, Tavi" <tavi@lume.example>']);
    expect(parseRecipients(chips.join(", ")).addresses).toEqual([
      { name: "Lume, Tavi", address: "tavi@lume.example" },
    ]);
  });

  it("keeps a backslash in a name that is quoted", () => {
    const { chips } = pastedRecipients("Lume, Tavi \\\ttavi@lume.example");
    expect(parseRecipients(chips.join(", ")).addresses).toEqual([
      { name: "Lume, Tavi \\", address: "tavi@lume.example" },
    ]);
  });

  it("pairs the cells across empty ones and a trailing cell", () => {
    const { chips, tail } = pastedRecipients(
      "Tavi Lume\t\ttavi@lume.example\nNeri Lume\t\tneri@lume.example\t",
    );
    expect(chips).toEqual(["Tavi Lume <tavi@lume.example>", "Neri Lume <neri@lume.example>"]);
    expect(tail).toBe("");
  });

  it("leaves two address cells as two entries", () => {
    expect(pastedRecipients("tavi@lume.example\tneri@lume.example")).toEqual({
      chips: ["tavi@lume.example", "neri@lume.example"],
      tail: "",
    });
  });

  it("leaves a line with two text cells as it was", () => {
    expect(pastedRecipients("Tavi\tSales\ttavi@lume.example")).toEqual({
      chips: ["Tavi", "Sales", "tavi@lume.example"],
      tail: "",
    });
  });

  it("leaves a line without a tab as it was", () => {
    expect(pastedRecipients("tavi@lume.example, neri@lume.example")).toEqual({
      chips: ["tavi@lume.example", "neri@lume.example"],
      tail: "",
    });
  });
});
