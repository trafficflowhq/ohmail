/**
 * A typed spelling with plain letters must find folders whose names hide ß or a sigma, in All folders and in the
 * Move menu alike; a plain name keeps matching itself.
 */
import { describe, expect, it } from "vitest";
import type { FolderEntity } from "@ohmail/wire";
import { foldOf, matchingFolders } from "../../src/folder/shelf.js";

function folder(id: string, name: string): FolderEntity {
  return { id, name, mailboxId: "m", mailbox: "m" };
}

function found(names: [string, string][], query: string): string[] {
  const folders = names.map(([id, name]) => folder(id, name));
  return foldOf(folders, new Set(), query)
    .flatMap((g) => g.rows)
    .map((r) => r.folder.name);
}

function matched(names: [string, string][], query: string): string[] {
  const rows = names.map(([id, name]) => ({ folder: folder(id, name) }));
  return matchingFolders(rows, query).map((r) => r.folder.name);
}

describe("folded letters in folder finds", () => {
  it("finds folders hiding a sharp s from the plain spelling, prefix first", () => {
    const names: [string, string][] = [
      ["a", "Alt Straße"],
      ["b", "Straße Nord"],
      ["c", "Steuer"],
    ];
    expect(found(names, "strasse")).toEqual(["Straße Nord", "Alt Straße"]);
    expect(matched(names, "strasse")).toEqual(["Straße Nord", "Alt Straße"]);
  });

  it("finds ΟΣ from the small spelling and keeps a plain name intact", () => {
    const names: [string, string][] = [
      ["a", "ΟΣ"],
      ["b", "Steuer"],
    ];
    expect(found(names, "οσ")).toEqual(["ΟΣ"]);
    expect(matched(names, "οσ")).toEqual(["ΟΣ"]);
    expect(found(names, "steuer")).toEqual(["Steuer"]);
    expect(matched(names, "steuer")).toEqual(["Steuer"]);
  });
});
