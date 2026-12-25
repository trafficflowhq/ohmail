import { expect, it, vi } from "vitest";
import { ownFolderName, ownFolderOf, ownFolderPlace } from "../../src/press/sender-screening.js";

/** The folder a place stands for; the helper refuses anything that is not a folder place. */
function folder(p: ReturnType<typeof ownFolderPlace>): { mailboxId: string; path: string } {
  const o = ownFolderOf(p);
  if (o === null) throw new Error("not a folder place");
  return o;
}

it("same-mailbox branches that still read alike widen to their full paths", () => {
  const among = [ownFolderPlace("m", "North/Work/Invoices"), ownFolderPlace("m", "South/Work/Invoices")];
  expect(among.map((p) => ownFolderName(folder(p), among))).toEqual([
    "North/Work/Invoices",
    "South/Work/Invoices",
  ]);
});

it("separate leaves keep their two-segment names", () => {
  const among = [ownFolderPlace("m", "Work/Invoices"), ownFolderPlace("m", "Home/Invoices")];
  expect(among.map((p) => ownFolderName(folder(p), among))).toEqual(["Work/Invoices", "Home/Invoices"]);
});

it("a twin in another mailbox still asks the mailbox label", () => {
  const among = [ownFolderPlace("m", "Work/Invoices"), ownFolderPlace("n", "Work/Invoices")];
  const inMailbox = vi.fn((name: string, mailboxId: string) => `${name} (${mailboxId})`);
  const name = ownFolderName(folder(among[0]), among, inMailbox);
  expect(inMailbox).toHaveBeenCalledWith("Invoices", "m");
  expect(name).toBe("Invoices (m)");
});
