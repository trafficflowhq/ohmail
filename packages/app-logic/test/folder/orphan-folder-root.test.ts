/**
 * AN ORPHAN CHILD STILL STANDS AS A ROOT. IMAP allows `Bills/2026/Jan` without `Bills/2026`
 * between them, and the tree already renders the orphan at the first level — but All folders
 * walked the visible rows by path prefix, so the closed parent above it swallowed the orphan
 * and the reader lost a root folder. These cases pin the depth walk: rows under a closed
 * branch hide only until the next row back at the branch's depth, and a folder is a branch only
 * when a deeper row actually follows it in the tree.
 */
import { describe, expect, it } from "vitest";
import type { FolderEntity } from "@ohmail/wire";
import { foldOf } from "../../src/folder/shelf.js";

function folder(name: string): FolderEntity {
  return { id: name, name, mailboxId: "m", mailbox: "m" };
}

function rowsOf(
  names: string[],
  opened: ReadonlySet<string> = new Set(),
  find = "",
): [string, number, boolean][] {
  const groups = foldOf(names.map(folder), opened, find);
  return groups[0]!.rows.map((row) => [row.folder.name, row.depth, row.branch]);
}

describe("a folder whose parent never arrived", () => {
  it("keeps the orphan beside its parent as a root, neither an expandable branch", () => {
    expect(rowsOf(["Bills", "Bills/2026/Jan"])).toEqual([
      ["Bills", 0, false],
      ["Bills/2026/Jan", 0, false],
    ]);
  });

  it("keeps both roots once a real child joins, the parent a branch again", () => {
    expect(rowsOf(["Bills", "Bills/Direct", "Bills/2026/Jan"])).toEqual([
      ["Bills", 0, true],
      ["Bills/2026/Jan", 0, false],
    ]);
  });

  it("opens the branch on its keys and leaves search flat", () => {
    expect(rowsOf(["Bills", "Bills/Direct", "Bills/2026/Jan"], new Set(["m|Bills"]))).toEqual([
      ["Bills", 0, true],
      ["Bills/Direct", 1, false],
      ["Bills/2026/Jan", 0, false],
    ]);
    expect(rowsOf(["Bills", "Bills/Direct", "Bills/2026/Jan"], new Set(), "jan")).toEqual([
      ["Bills/2026/Jan", 0, false],
    ]);
  });
});
