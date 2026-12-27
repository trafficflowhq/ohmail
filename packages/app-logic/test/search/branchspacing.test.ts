import { describe, expect, it } from "vitest";
import { folderPicks } from "../../src/search/place-inventory.js";

describe("folderPicks tells two same-looking project folders apart", () => {
  it("expands leaves whose double space would collapse to one name", () => {
    const paths = ["Work/Project  Blue", "Home/Project Blue", "Work/Paper"];
    const picks = folderPicks(paths);
    expect(picks.map((p) => p.key)).toEqual(["Work/Project  Blue", "Home/Project Blue", "Paper"]);
    expect(picks.map((p) => p.raw)).toEqual(paths);
    expect(picks.map((p) => p.group)).toEqual(["folder", "folder", "folder"]);
  });

  it("keeps the double space of a lone leaf as it was spelled", () => {
    const paths = ["Work/Project  Blue", "Home/Paper"];
    const picks = folderPicks(paths);
    expect(picks.map((p) => p.key)).toEqual(["Project  Blue", "Paper"]);
    expect(picks.map((p) => p.raw)).toEqual(paths);
  });
});
