import { describe, expect, it } from "vitest";
import { newTagName, type TagsModelTag } from "../../src/settings/tags/model.js";

const imported: TagsModelTag[] = [
  { id: "a", name: "Red  Clay", colour: "terracotta", hue: 12, count: 3 },
  { id: "b", name: "Café", colour: "graphite", hue: 210, count: 1 },
  { id: "c", name: "Straße", colour: "graphite", hue: 90, count: 0 },
];

describe("settings tag names catch an imported twin", () => {
  it("sees a pasted double space as taken", () => {
    expect(newTagName(imported, " Red Clay ")).toEqual({ name: "Red Clay", taken: true });
  });

  it("sees a pasted accent-free spelling as taken and keeps the input as written", () => {
    const draft = "Cafe\u0301";
    expect(newTagName(imported, draft)).toEqual({ name: draft, taken: true });
  });

  it("keeps a search spelling of sharp s free", () => {
    expect(newTagName(imported, "Strasse")).toEqual({ name: "Strasse", taken: false });
  });
});
