/**
 * THE LARGE TREE — building the tree for thousands of folders must not ask every folder about
 * every parent: the per-row scan is what made a 3,000-folder mailbox cost seconds of name
 * reads. These cases pin the cost shape (few name reads) and the shape itself (order, depths,
 * absent parents as roots) on the same module.
 */
import { describe, expect, it } from "vitest";
import type { FolderEntity } from "@ohmail/wire";
import { folderTree } from "../../src/lists/folders.js";

function folder(name: string): FolderEntity {
  return { id: name, name, mailboxId: "box", mailbox: "box" };
}

describe("opening a large folder tree", () => {
  it("three thousand flat folders cost few name reads", () => {
    let reads = 0;
    const folders: FolderEntity[] = [];
    for (let i = 0; i < 3000; i++) {
      const name = `Folder ${i}`;
      folders.push({
        id: name,
        get name() {
          reads += 1;
          return name;
        },
        mailboxId: "box",
        mailbox: "box",
      });
    }
    const tree = folderTree(folders);
    expect(tree).toHaveLength(3000);
    expect(tree.every((row) => row.depth === 0)).toBe(true);
    expect(tree[0]?.folder).toBe(folders[0]);
    expect(tree[tree.length - 1]?.folder).toBe(folders[folders.length - 1]);

    const plain: FolderEntity[] = [];
    for (let i = 0; i < 3000; i++) {
      plain.push(folder(`Folder ${i}`));
    }
    const start = performance.now();
    const timed = folderTree(plain);
    const ms = performance.now() - start;
    expect(timed).toHaveLength(3000);
    console.log(`folderTree built 3,000 flat folders in ${ms.toFixed(1)} ms`);

    expect(reads).toBeLessThan(100_000);
  });

  it("a shuffled set keeps the alphabetical order with depths", () => {
    const tree = folderTree([
      folder("Work/Sheet 10"),
      folder("Other"),
      folder("Work/Sheet 2/Notes"),
      folder("Work"),
      folder("Work/Sheet 2"),
      folder("Gone/Child"),
    ]);
    expect(tree.map((row) => [row.folder.name, row.depth])).toEqual([
      ["Gone/Child", 0],
      ["Other", 0],
      ["Work", 0],
      ["Work/Sheet 2", 1],
      ["Work/Sheet 2/Notes", 2],
      ["Work/Sheet 10", 1],
    ]);
  });

  it("no folders is an empty tree", () => {
    expect(folderTree([])).toEqual([]);
  });
});
