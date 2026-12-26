import type { EngineMessage, FolderEntity } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import type { EntityReader } from "@ohmail/client-engine";
import { folderStanding, foldersToMoveInto } from "../../src/folder/move.js";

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
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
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
