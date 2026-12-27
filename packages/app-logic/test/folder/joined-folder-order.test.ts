/**
 * Two copies of one mailbox under the same address: a prefix search must put the matching folders first inside the
 * merged group, even though each tree was matched and flattened before the merge.
 */
import { describe, expect, it } from "vitest";
import type { FolderEntity } from "@ohmail/wire";
import { foldOf } from "../../src/folder/shelf.js";

function typedFolder(id: string, mailboxId: string, name: string): FolderEntity {
  return { id, name, mailboxId, mailbox: mailboxId === "a" ? "Box" : "box" };
}

function twoCopies(): FolderEntity[] {
  return [typedFolder("a1", "a", "Archive/Reports"), typedFolder("b1", "b", "Archive")];
}

describe("joined folder order across mailbox copies", () => {
  it("puts prefix matches first in the merged group, keeping the first mailbox identity", () => {
    const groups = foldOf(twoCopies(), new Set(), "arc");
    expect(groups).toHaveLength(1);
    expect(groups[0]!.mailboxId).toBe("a");
    expect(groups[0]!.rows.map((row) => row.folder.name)).toEqual(["Archive", "Archive/Reports"]);
    expect(groups[0]!.rows.map((row) => row.folder.mailboxId)).toEqual(["b", "a"]);
  });

  it("keeps the merged tree order with an empty search", () => {
    const groups = foldOf(twoCopies(), new Set(), "");
    expect(groups).toHaveLength(1);
    expect(groups[0]!.rows.map((row) => [row.folder.name, row.depth, row.branch])).toEqual([
      ["Archive/Reports", 0, false],
      ["Archive", 0, false],
    ]);
  });
});
