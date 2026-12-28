import { expect, it } from "vitest";
import { snippetOfText } from "../src/message-preview.js";

it("reads past a long divider spaced with tabs or thin spaces", () => {
  for (const [symbol, gap] of [
    ["*", "\t"],
    ["—", "\u2009"],
  ] as const) {
    const divider = (symbol + gap).repeat(110) + symbol + "\nGate 5";
    expect(snippetOfText(divider)).toBe("Gate 5");
  }
});

it("keeps two short runs joined by a line break as words", () => {
  expect(snippetOfText("****\n****\nGate 5")).toBe("**** **** Gate 5");
});