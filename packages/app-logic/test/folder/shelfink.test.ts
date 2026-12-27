/**
 * A folder whose name hides a zero width space or a discretionary hyphen must still be found by the letters
 * visible in it: the hidden marks are cleaned out before matching and ranking, while the folder itself stays.
 */
import { describe, expect, it } from "vitest";
import type { FolderEntity } from "@ohmail/wire";
import { foldOf, matchingFolders } from "../../src/folder/shelf.js";

const hyphen = "\u00ad";
const mark = "\u200b";

function folder(id: string, name: string): FolderEntity {
  return { id, name, mailboxId: "m", mailbox: "m" };
}

function fixtures(): FolderEntity[] {
  return [folder("0", "Alt Rechnungen"), folder("1", `Rech${hyphen}nungen`), folder("2", "Rechnungen/April")];
}

describe("finding a folder by the letters visible in its name", () => {
  it("finds the folder with a hidden mark through both spellings, prefix first", () => {
    const folders = fixtures();
    for (const query of ["rechnungen", `rech${hyphen}nungen`]) {
      expect(foldOf(folders, new Set(), query)[0]!.rows.map((row) => row.folder.id)).toEqual(["1", "0", "2"]);
      expect(
        matchingFolders(
          folders.map((f) => ({ folder: f })),
          query,
        ).map(({ folder }) => folder.id),
      ).toEqual(["1", "0", "2"]);
    }
  });

  it("keeps the original folder object in the result", () => {
    const folders = fixtures();
    const first = foldOf(folders, new Set(), "rechnungen")[0]!.rows[0]!;
    expect(first.folder).toBe(folders[1]);
  });

  it("shows nothing for a lone hidden mark", () => {
    const folders = fixtures();
    expect(foldOf(folders, new Set(), mark)).toEqual([]);
    expect(
      matchingFolders(
        folders.map((f) => ({ folder: f })),
        mark,
      ),
    ).toEqual([]);
  });
});
