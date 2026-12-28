import { expect, it } from "vitest";
import { ownFolderName, ownFolderOf, ownFolderPlace } from "../../src/press/sender-screening.js";

/** The folder a place stands for; the helper refuses anything that is not a folder place. */
function folder(p: ReturnType<typeof ownFolderPlace>): { mailboxId: string; path: string } {
  const o = ownFolderOf(p);
  if (o === null) throw new Error("not a folder place");
  return o;
}

it("twin two-segment branches in other mailboxes keep their own full paths", () => {
  const among = [
    ownFolderPlace("north", "North/Work/Invoices"),
    ownFolderPlace("south", "South/Work/Invoices"),
  ];
  expect(among.map((p) => ownFolderName(folder(p), among, (name) => name))).toEqual([
    "North/Work/Invoices",
    "South/Work/Invoices",
  ]);
});

it("a hidden combining mark across mailboxes still tells them apart with the label", () => {
  const hidden = ["Work/In", String.fromCharCode(0x200b), "voices"].join("");
  const among = [ownFolderPlace("a", "Work/Invoices"), ownFolderPlace("b", hidden)];
  const label = (name: string, mailboxId: string) => `${name} (${mailboxId})`;
  expect(among.map((p) => ownFolderName(folder(p), among, label))).toEqual([
    "Invoices (a)",
    ["In", String.fromCharCode(0x200b), "voices (b)"].join(""),
  ]);
});

it("a plain twin branch across mailboxes shows both two-segment paths", () => {
  const among = [ownFolderPlace("a", "Work/Invoices"), ownFolderPlace("b", "Home/Invoices")];
  expect(among.map((p) => ownFolderName(folder(p), among))).toEqual(["Work/Invoices", "Home/Invoices"]);
});
