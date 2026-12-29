/**
 * Typing the whole path of a folder must take that folder first, not an archive copy of it: both find surfaces rank
 * the exact path above any leaf-prefix match.
 */
import { describe, expect, it } from "vitest";
import type { FolderEntity } from "@ohmail/wire";
import { foldOf, matchingFolders } from "../../src/folder/shelf.js";

const NAMES = [
  "Archive",
  "Archive/Work",
  "Archive/Work/Bills",
  "Family",
  "Invoices",
  "Notes",
  "Orders",
  "Travel",
  "Work",
  "Work/Bills",
];

function folder(id: string, name: string): FolderEntity {
  return { id, name, mailboxId: "m", mailbox: "m" };
}

const folders = NAMES.map((name, at) => folder(`f${at}`, name));

function found(query: string): string[] {
  return foldOf(folders, new Set(), query)
    .flatMap((g) => g.rows)
    .map((r) => r.folder.name);
}

function matched(query: string): string[] {
  return matchingFolders(
    folders.map((f) => ({ folder: f })),
    query,
  ).map((r) => r.folder.name);
}

describe("the typed whole path takes its folder", () => {
  it("ranks the exact path first in both surfaces for work/bills and work", () => {
    expect(matched("work/bills")).toEqual(["Work/Bills", "Archive/Work/Bills"]);
    expect(found("work/bills")).toEqual(["Work/Bills", "Archive/Work/Bills"]);
    expect(matched("work")).toEqual(["Work", "Archive/Work", "Archive/Work/Bills", "Work/Bills"]);
    expect(found("work")).toEqual(["Work", "Archive/Work", "Archive/Work/Bills", "Work/Bills"]);
  });

  it("keeps a partial word finding both bills folders in their tree order", () => {
    expect(matched("bill")).toEqual(["Archive/Work/Bills", "Work/Bills"]);
    expect(found("bill")).toEqual(["Archive/Work/Bills", "Work/Bills"]);
  });
});
