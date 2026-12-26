import { describe, expect, it } from "vitest";
import { folderPicks } from "../../src/search/place-inventory.js";

describe("folderPicks tells an archive leaf apart from the inbox", () => {
  it("expands duplicate keys by raw path and shows a colliding unique leaf by its full path", () => {
    const picks = folderPicks(["INBOX", "Work/ohbox", "Archive/INBOX", "Work/Paper"]);
    expect(picks.map((p) => p.key)).toEqual(["INBOX", "Work/ohbox", "Archive/INBOX", "Paper"]);
    expect(picks.map((p) => p.raw)).toEqual(["INBOX", "Work/ohbox", "Archive/INBOX", "Work/Paper"]);
    expect(picks.map((p) => p.group)).toEqual(["folder", "folder", "folder", "folder"]);
  });

  it("leaves the keys alone when no name repeats", () => {
    const picks = folderPicks(["INBOX", "Archive/INBOX"]);
    expect(picks.map((p) => p.key)).toEqual(["ohbox", "INBOX"]);
  });
});
