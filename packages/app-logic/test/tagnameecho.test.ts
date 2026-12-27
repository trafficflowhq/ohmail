/**
 * The picker folds names to one NFC key, so the judge must too: a draft typed with a combining accent is the
 * name the picker already shows, and a draft with one space matches an imported name holding two.
 */
import { describe, expect, it } from "vitest";
import type { TagEntity } from "@ohmail/wire";
import { judgeTagName } from "../src/tags/model.js";

const tags: readonly TagEntity[] = [
  { id: "blue", name: "Blue", hue: "moss" },
  { id: "cafe", name: "Café", hue: "moss" },
  { id: "clay", name: "Red  Clay", hue: "moss" },
];

describe("the tag name judge against the names the picker folds together", () => {
  it("refuses an accent typed as a combining mark beside the same name with a composed accent", () => {
    expect(judgeTagName(tags, "blue", "CAFE\u0301")).toEqual({ kind: "taken", name: "Café" });
  });

  it("refuses a single-spaced draft beside an imported name holding two spaces", () => {
    expect(judgeTagName(tags, "blue", "red clay")).toEqual({ kind: "taken", name: "Red  Clay" });
  });

  it("still saves a name that only drops the accent", () => {
    expect(judgeTagName(tags, "blue", "Cafe")).toEqual({ kind: "save", name: "Cafe" });
  });
});
