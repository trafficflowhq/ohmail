import { describe, expect, it } from "vitest";
import { newTagName, renamed, type TagsModelTag } from "../../src/settings/tags/model.js";
import { judgeTagName } from "@ohmail/app-logic/tags";
import type { TagEntity } from "@ohmail/wire";

const clay: TagsModelTag = { id: "clay", name: "Red Clay", colour: "terracotta", hue: 12, count: 3 };
const ink: TagsModelTag = { id: "ink", name: "Ink", colour: "graphite", hue: 210, count: 1 };

const wireClay: TagEntity = { id: "clay", name: "Red Clay", hue: "moss" };
const wireInk: TagEntity = { id: "ink", name: "Ink", hue: "moss" };

describe("tag names collapse run of spaces", () => {
  it("sees a spaced name as taken before the write", () => {
    expect(newTagName([clay, ink], " RED   CLAY ")).toEqual({ name: "RED CLAY", taken: true });
  });

  it("renames over a tab between the words", () => {
    expect(renamed(clay, "Red\t Clay")).toBeNull();
  });

  it("judges a second tag's spaced spelling taken", () => {
    expect(judgeTagName([wireClay, wireInk], "ink", "Red   Clay")).toEqual({
      kind: "taken",
      name: "Red Clay",
    });
  });

  it("folds runs in a brand-new name", () => {
    expect(newTagName([clay, ink], " Wet   Ink ")).toEqual({ name: "Wet Ink", taken: false });
  });

  it("leaves a name of only spaces empty", () => {
    expect(newTagName([clay, ink], "   ")).toBeNull();
    expect(judgeTagName([wireClay], "clay", "  ")).toEqual({ kind: "empty" });
  });

  it("leaves an imported name with two spaces alone when nobody changed it", () => {
    const imported = { ...clay, name: "Red  Clay" };
    expect(renamed(imported, "Red  Clay")).toBeNull();
    expect(renamed(imported, "Red Clay")).toBe("Red Clay");
    expect(judgeTagName([{ ...wireClay, name: "Red  Clay" }], "clay", "Red  Clay")).toEqual({ kind: "same" });
  });

  it("treats the same name with one spelling as no change", () => {
    expect(renamed(clay, "Red Clay")).toBeNull();
  });
});
