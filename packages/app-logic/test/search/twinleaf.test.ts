import { describe, expect, it } from "vitest";
import { folderPicks } from "../../src/search/place-inventory.js";

describe("folderPicks tells two alike-looking folder names apart", () => {
  it("expands both spellings of one name to their full paths and keeps the unique leaf", () => {
    const paths = ["Work/B\u00fcro", "Haus/Bu\u0308ro", "Work/Plan"];
    const picks = folderPicks(paths);
    expect(picks.map((p) => p.key)).toEqual(["Work/B\u00fcro", "Haus/Bu\u0308ro", "Plan"]);
    expect(picks.map((p) => p.raw)).toEqual(paths);
    expect(picks.map((p) => p.group)).toEqual(["folder", "folder", "folder"]);
  });

  it("keeps the keys of a set where only the inbox view repeats", () => {
    const paths = ["INBOX", "Work/ohbox", "Archive/INBOX", "A/Cafe\u0301"];
    const picks = folderPicks(paths);
    expect(picks.map((p) => p.key)).toEqual(["INBOX", "Work/ohbox", "Archive/INBOX", "Cafe\u0301"]);
    expect(picks.map((p) => p.raw)).toEqual(paths);
    expect(picks.map((p) => p.group)).toEqual(["folder", "folder", "folder", "folder"]);
  });
});
