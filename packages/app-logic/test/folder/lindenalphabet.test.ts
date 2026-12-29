/**
 * The folder tree sorts names in the interface's language, not the device's: a German reader on
 * a Swedish device gets German collation, so Ärzte comes first among roots, matching the Search
 * place picker. These cases pin that order through folderTree.
 */
import { describe, expect, it } from "vitest";
import type { FolderEntity } from "@ohmail/wire";
import { folderTree } from "../../src/lists/folders.js";
import { setFormatWords } from "../../src/text/format-words.js";

function folder(name: string): FolderEntity {
  return { id: name, name, mailboxId: "box", mailbox: "box" };
}

describe("folderTree sorts in the interface language", () => {
  it("German collation puts the umlaut root first, whatever the device locale is", () => {
    const input = [
      folder("Zahlungen"),
      folder("Ärzte"),
      folder("Ärzte/Rechnung 10"),
      folder("Ärzte/Rechnung 2"),
      folder("Büro"),
    ];
    setFormatWords({ locale: () => "de", zone: () => "UTC", translatorOf: () => null });
    try {
      const tree = folderTree(input);
      expect(tree.filter((row) => row.depth === 0).map((row) => row.folder.name)).toEqual([
        "Ärzte",
        "Büro",
        "Zahlungen",
      ]);
    } finally {
      setFormatWords(null);
    }
  });

  it("children follow their parent at depth one, numeric-aware", () => {
    const input = [
      folder("Zahlungen"),
      folder("Ärzte"),
      folder("Ärzte/Rechnung 10"),
      folder("Ärzte/Rechnung 2"),
      folder("Büro"),
    ];
    setFormatWords({ locale: () => "de", zone: () => "UTC", translatorOf: () => null });
    try {
      const tree = folderTree(input);
      const afterRoot = tree.slice(1, 3);
      expect(afterRoot.map((row) => row.folder.name)).toEqual(["Ärzte/Rechnung 2", "Ärzte/Rechnung 10"]);
      expect(afterRoot.map((row) => row.depth)).toEqual([1, 1]);
    } finally {
      setFormatWords(null);
    }
  });
});
