import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { folderStanding, foldersToMoveInto } from "../../src/folder/move.js";
import { setFormatWords } from "../../src/text/format-words.js";

/** ONE PASS OVER THE FOLDERS: the move menu's rows must read the mirror's folder list once. */

const letter = (over: Partial<EngineMessage> = {}): EngineMessage =>
  ({ id: "m1", mailboxId: "mb", folder: "INBOX", subject: "Kiln", ...over }) as unknown as EngineMessage;

const folder = (id: string, name: string, over: Partial<FolderEntity> = {}): FolderEntity => ({
  id,
  name,
  mailboxId: "mb",
  mailbox: "someone@ex.example",
  ...over,
});

/** What the old per-row mapping said: filter, sort, and folderStanding over the same rows, uncounted. */
function expectedRows(
  reader: EntityReader,
  rows: FolderEntity[],
  message: EngineMessage,
  junk: string | null,
) {
  return rows
    .filter(
      (f) =>
        f.mailboxId === message.mailboxId &&
        f.name !== message.folder &&
        (junk === null || (f.name !== junk && !f.name.startsWith(`${junk}/`))),
    )
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
    .map((folder) => {
      const standing = folderStanding(reader, message.mailboxId, folder.name);
      return { folder, disabled: standing !== "ready" && standing !== "making" };
    });
}

function counting(rows: FolderEntity[]) {
  const list = vi.fn(() => rows);
  return { reader: { list } as unknown as EntityReader, list };
}

describe("the move menu reads the folder list once", () => {
  it("gives the same rows as the per-row lookups for ordinary paths", () => {
    const rows = [folder("f1", "A"), folder("f2", "B"), folder("f3", "C")];
    const message = letter();
    const { reader, list } = counting(rows);
    const got = foldersToMoveInto(reader, message, { junkFolder: "Junk" });
    const uncounted = { list: () => rows } as unknown as EntityReader;
    expect(got).toEqual(expectedRows(uncounted, rows, message, "Junk"));
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith("folder");
  });

  it("keeps every standing right and reads the list once", () => {
    const rows = [
      folder("r1", "Ready", { mailboxId: "mb2", op: { kind: "rename", to: "Read" } }),
      folder("r2", "Ready"),
      folder("n1", "New", { op: { kind: "create" } }),
      folder("x1", "Failed", { op: { kind: "create", error: "no_such_folder" } }),
      folder("b1", "Busy", { op: { kind: "rename", to: "Busy later" } }),
      folder("b2", "Busy"),
      folder("j1", "Junk"),
      folder("j2", "Junk/Old"),
      folder("i1", "INBOX"),
    ];
    const message = letter();
    const { reader, list } = counting(rows);
    const got = foldersToMoveInto(reader, message, { junkFolder: "Junk" });
    const uncounted = { list: () => rows } as unknown as EntityReader;
    expect(got).toEqual(expectedRows(uncounted, rows, message, "Junk"));
    const disabledOf = (name: string) =>
      got.filter((row) => row.folder.name === name).map((row) => row.disabled);
    expect(disabledOf("Busy")).toEqual([true, true]);
    expect(disabledOf("Failed")).toEqual([true]);
    expect(disabledOf("New")).toEqual([false]);
    expect(disabledOf("Ready")).toEqual([false]);
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("the move menu lists the folders in the order the folder list shows them", () => {
  const offered = (names: string[], from = "INBOX") =>
    foldersToMoveInto(
      counting(names.map((name) => folder(name, name))).reader,
      letter({ folder: from as EngineMessage["folder"] }),
      { junkFolder: "Junk" },
    ).map((row) => row.folder.name);
  afterEach(() => setFormatWords(null));

  it("counts numbers, and puts an umlaut and a small letter where the alphabet has them", () => {
    setFormatWords({ locale: () => "de", zone: () => "UTC", translatorOf: () => null });
    expect(offered(["Zahlungen", "Ärzte", "Ordner 10", "Ordner 2", "arbeit"])).toEqual([
      "arbeit",
      "Ärzte",
      "Ordner 2",
      "Ordner 10",
      "Zahlungen",
    ]);
  });

  it("keeps a folder's own folders together under it, also under the one the letter is in", () => {
    const names = ["Kunden", "Kunden 2", "Kunden/Werft", "Archiv"];
    expect(offered(names)).toEqual(["Archiv", "Kunden", "Kunden/Werft", "Kunden 2"]);
    expect(offered(names, "Kunden")).toEqual(["Archiv", "Kunden/Werft", "Kunden 2"]);
  });

  it("lists each folder once while a name is held twice", () => {
    const rows = [folder("old", "Kunden"), folder("new", "Kunden"), folder("below", "Kunden/Werft")];
    const got = foldersToMoveInto(counting(rows).reader, letter(), { junkFolder: "Junk" });
    expect(got.map((row) => row.folder.id)).toEqual(["old", "below", "new"]);
  });
});
