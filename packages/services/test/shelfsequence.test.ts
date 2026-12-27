import type { UserFolderRow } from "../src/folders.js";
import { listUserFolders } from "../src/folders.js";
import { describe, expect, it } from "vitest";

/* THE RAIL'S ORDER IS THE LIST'S ORDER: with two mailboxes holding the same paths, the folder
   sequence must not depend on which mailbox's rows the query returned first. Equal paths break
   the tie by mailbox id, so both input orders give the same sequence. No database, no timing. */

type JoinedRow = {
  id: string;
  folder: string;
  mailboxId: string;
  address: string;
  updatedAt: Date;
  opKind: string | null;
  opTo: string | null;
  opStatus: string | null;
  opError: string | null;
  sentFolder: string | null;
};

const STAMP = new Date("2026-06-02T10:00:00Z");

function rowOf(mailboxId: string, folder: string): JoinedRow {
  return {
    id: mailboxId + folder,
    folder,
    mailboxId,
    address: "",
    updatedAt: STAMP,
    opKind: null,
    opTo: null,
    opStatus: null,
    opError: null,
    sentFolder: null,
  };
}

function stubOf(rows: readonly JoinedRow[]): Parameters<typeof listUserFolders>[0] {
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => Promise.resolve(rows),
  };
  return { select: () => chain } as unknown as Parameters<typeof listUserFolders>[0];
}

function rowsFor(mailboxId: string): JoinedRow[] {
  return ["Archive", "Bills", "Courses", "Desk"].map((folder) => rowOf(mailboxId, folder));
}

describe("the folder list order under two mailboxes with the same paths", () => {
  it("gives the same sequence whichever mailbox's rows come first", async () => {
    const a = rowsFor("a");
    const b = rowsFor("b");
    const ids = (rows: readonly UserFolderRow[]): string[] => rows.map((r) => r.id);

    const bFirst = await listUserFolders(stubOf([...b, ...a]), "acct");
    expect(ids(bFirst)).toEqual([
      "aArchive", "bArchive", "aBills", "bBills",
      "aCourses", "bCourses", "aDesk", "bDesk",
    ]);

    const aFirst = await listUserFolders(stubOf([...a, ...b]), "acct");
    expect(ids(aFirst)).toEqual(ids(bFirst));
  });

  it("leaves a single mailbox's order untouched and settles its ops", async () => {
    const rows = ["Desk", "INBOX", "Bills"].map((folder) => rowOf("only", folder));
    const out = await listUserFolders(stubOf(rows), "acct");
    expect(out.map((r) => r.folder)).toEqual(["Bills", "Desk"]);
    expect(out.map((r) => r.op)).toEqual([null, null]);
  });
});