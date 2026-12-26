/**
 * A folder whose own name starts with the typed name stands ahead of one where it sits only deeper in the path.
 * The typed and the stored umlaut may differ in Unicode spelling; both must still read as prefixes of one another.
 */
import { describe, expect, it } from "vitest";
import type { FolderEntity } from "@ohmail/wire";
import { foldOf } from "../../src/folder/shelf.js";

function folder(id: string, name: string): FolderEntity {
  return { id, name, mailboxId: "m", mailbox: "m" };
}

function found(names: [string, string][], query: string): string[] {
  const folders = names.map(([id, name]) => folder(id, name));
  const groups = foldOf(folders, new Set(), query);
  return groups[0]!.rows.map((row) => row.folder.id);
}

describe("the folder that starts with the typed name", () => {
  it("stands first when the typed and stored umlaut spellings differ, either way", () => {
    // The stored spelling is decomposed; the typed one composed.
    expect(
      found(
        [
          ["a", "Alt Bu\u0308ro"],
          ["b", "Bu\u0308ro"],
        ],
        "Bü",
      ),
    ).toEqual(["b", "a"]);
    // The other way around: stored composed, typed decomposed.
    expect(
      found(
        [
          ["a", "Alt Büro"],
          ["b", "Büro"],
        ],
        "Bu\u0308",
      ),
    ).toEqual(["b", "a"]);
  });

  it("keeps a folder on a plain partial match, where no prefix rule applies", () => {
    // "Bu" starts neither leaf, so the tree's own order stands and nothing is reordered.
    expect(
      found(
        [
          ["a", "Alt Bu\u0308ro"],
          ["b", "Bu\u0308ro"],
        ],
        "Bu",
      ),
    ).toEqual(["b", "a"]);
  });
});
