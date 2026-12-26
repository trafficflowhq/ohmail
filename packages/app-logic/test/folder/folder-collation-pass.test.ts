/**
 * TYPING IN ALL FOLDERS must not call String.prototype.localeCompare once per comparison: the
 * sort builds one Intl.Collator and compares names with it, so the comparator never touches
 * localeCompare. These cases pin zero localeCompare calls and the same order as before.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FolderEntity } from "@ohmail/wire";
import { folderTree } from "../../src/lists/folders.js";

function folder(name: string): FolderEntity {
  return { id: name, name, mailboxId: "box", mailbox: "box" };
}

describe("folderTree sorts with one collator, no localeCompare", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a sort of Project roots and one child calls localeCompare never", () => {
    const ten = folder("Project 10");
    const two = folder("Project 2");
    const one = folder("Project 1");
    const child = folder("Project 2/B");
    const input = [ten, two, one, child];
    const spy = vi.spyOn(String.prototype, "localeCompare");
    let tree;
    try {
      tree = folderTree(input);
    } finally {
      expect(spy).toHaveBeenCalledTimes(0);
      spy.mockRestore();
    }
    expect(tree.map((row) => row.folder)).toEqual([one, two, child, ten]);
    expect(tree.map((row) => row.depth)).toEqual([0, 0, 1, 0]);
    expect(tree.every((row, i) => row.folder === input[[2, 1, 3, 0][i]!])).toBe(true);
  });

  it("Project and PROJECT keep their input order under base sensitivity", () => {
    const upper = folder("PROJECT");
    const mixed = folder("Project");
    const treeA = folderTree([upper, mixed]);
    const treeB = folderTree([mixed, upper]);
    expect(treeA.map((row) => row.folder)).toEqual([upper, mixed]);
    expect(treeB.map((row) => row.folder)).toEqual([mixed, upper]);
  });
});
