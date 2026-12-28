import { describe, expect, it } from "vitest";
import { narrow } from "../../src/palette/narrow.js";

const ROWS = [{ label: "Go to Office" }, { label: "Öffnen" }] as const;

describe("pasted ligatures fold to their letters", () => {
  it("Oﬃce with joined letters finds the Office row", () => {
    expect(narrow(ROWS, "Oﬃce")).toEqual([ROWS[0]]);
  });

  it("Öﬀnen with joined letters finds the Öffnen row", () => {
    expect(narrow(ROWS, "Öﬀnen")).toEqual([ROWS[1]]);
  });

  it("a circled digit stays itself and does not match a plain 1", () => {
    expect(narrow([{ label: "Tag ①" }], "1")).toEqual([]);
  });
});
