import type { FolderEntity } from "@ohmail/wire";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lists/folders.js", async (importOriginal) => {
  const m = await importOriginal<typeof import("../../src/lists/folders.js")>();
  return { ...m, folderTree: vi.fn(m.folderTree) };
});

import { folderTree } from "../../src/lists/folders.js";
import { shelfInPlace } from "../../src/folder/shelf.js";

const treeSpy = vi.mocked(folderTree);

/** THE SHELF BUILDS EACH MAILBOX'S TREE ONCE: no copy walks the same tree twice. */

const folder = (i: number): FolderEntity => {
  const mailboxId = i % 2 === 1 ? "A" : "B";
  return {
    id: `${i}`,
    name: `Project ${(i * 137) % 480}`,
    mailboxId,
    mailbox: `${mailboxId}@ex.example`,
  };
};
const MANY = Array.from({ length: 480 }, (_, i) => folder(i));
const FACTS = { pinned: ["A|Project 1"], open: "B|Project 8", recent: ["A|Project 3"] };
const AT = [473, 0, 466, 452, 438, 424, 459];

beforeEach(() => {
  treeSpy.mockClear();
});

describe("the shelf builds each mailbox's tree once", () => {
  it("draws the shelf from one tree per mailbox, keeping the original folder objects", () => {
    const shelf = shelfInPlace(MANY, FACTS);
    expect(treeSpy).toHaveBeenCalledTimes(2);
    expect(shelf).toHaveLength(7);
    AT.forEach((index, slot) => {
      expect(shelf[slot]).toBe(MANY[index]);
    });
  });

  it("needs no tree at all for empty folders", () => {
    expect(shelfInPlace([], FACTS)).toEqual([]);
    expect(treeSpy).toHaveBeenCalledTimes(0);
  });
});
