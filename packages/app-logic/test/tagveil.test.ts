/**
 * Invisible break controls — a zero width space, a discretionary hyphen — read as nothing on screen,
 * so a draft built from them must count as the name the picker already shows, or as an empty name.
 */
import { describe, expect, it } from "vitest";
import type { TagEntity } from "@ohmail/wire";
import { judgeTagName } from "../src/tags/model.js";

const tags: readonly TagEntity[] = [
  { id: "blue", name: "Blue", hue: "moss" },
  { id: "bills", name: "Invoices", hue: "moss" },
];

describe("the tag name judge against invisible break controls", () => {
  it("refuses a draft with a hidden discretionary hyphen beside the same name", () => {
    expect(judgeTagName(tags, "blue", "In­voices")).toEqual({ kind: "taken", name: "Invoices" });
  });

  it("calls a draft of only a zero width space empty", () => {
    expect(judgeTagName(tags, "blue", "​")).toEqual({ kind: "empty" });
  });

  it("still saves a name that only sheds outer spaces", () => {
    expect(judgeTagName(tags, "blue", "  März  ")).toEqual({ kind: "save", name: "März" });
  });

  it("reads a joining mark between two words as the space it is saved as", () => {
    const red = [...tags, { id: "red", name: "Red Clay", hue: "moss" }] as readonly TagEntity[];
    expect(judgeTagName(red, "blue", "Red\ufeffClay")).toEqual({ kind: "taken", name: "Red Clay" });
  });
});
