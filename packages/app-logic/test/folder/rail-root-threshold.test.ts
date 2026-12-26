import type { FolderEntity } from "@ohmail/wire";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lists/folders.js", async (importOriginal) => {
  const m = await importOriginal<typeof import("../../src/lists/folders.js")>();
  return { ...m, folderTree: vi.fn(m.folderTree) };
});

import { folderTree } from "../../src/lists/folders.js";
import { listsEveryFolder } from "../../src/folder/shelf.js";

const treeSpy = vi.mocked(folderTree);

/** THE RAIL'S WHOLE-LISTING CHECK READS NO TREE: roots by path, not by walk. */

const root = (i: number, mailboxId = "A"): FolderEntity => ({
  id: String(i),
  name: `Project ${(i * 137) % 240}`,
  mailboxId,
  mailbox: `${mailboxId}@ex.example`,
});

const MANY_ROOTS = Array.from({ length: 240 }, (_, i) => root(i));

beforeEach(() => {
  treeSpy.mockClear();
});

describe("the rail's whole-listing check reads no tree", () => {
  it("says no for many roots without walking a tree", () => {
    expect(listsEveryFolder(MANY_ROOTS)).toBe(false);
    expect(treeSpy).toHaveBeenCalledTimes(0);
  });

  it("says yes for a few roots and their children", () => {
    const few = Array.from({ length: 10 }, (_, i) => root(i));
    const note: FolderEntity = {
      id: "note-a",
      name: "Project 0/Notes",
      mailboxId: "A",
      mailbox: "A@ex.example",
    };
    expect(listsEveryFolder([...few, note])).toBe(true);
    const orphan: FolderEntity = {
      id: "note-b",
      name: "Project 0/Notes",
      mailboxId: "B",
      mailbox: "B@ex.example",
    };
    expect(listsEveryFolder([...few, note, orphan])).toBe(false);
  });
});
