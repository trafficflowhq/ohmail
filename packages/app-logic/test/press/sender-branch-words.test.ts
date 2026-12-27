import { expect, it, vi } from "vitest";
import { ownFolderName, ownFolderOf, ownFolderPlace } from "../../src/press/sender-screening.js";

/** The folder a place stands for; the helper refuses anything that is not a folder place. */
function folder(p: ReturnType<typeof ownFolderPlace>): { mailboxId: string; path: string } {
  const o = ownFolderOf(p);
  if (o === null) throw new Error("not a folder place");
  return o;
}

it("combining-mark branches of one mailbox still widen to their full paths", () => {
  const among = [
    ownFolderPlace("m", "North/B\u00fcro/Caf\u00e9"),
    ownFolderPlace("m", "South/Bu\u0308ro/Caf\u00e9"),
  ];
  expect(among.map((p) => ownFolderName(folder(p), among))).toEqual([
    "North/B\u00fcro/Caf\u00e9",
    "South/Bu\u0308ro/Caf\u00e9",
  ]);
});

it("alike-reading spellings across mailboxes take the mailbox label in each one's own spelling", () => {
  const among = [ownFolderPlace("m", "Work/Caf\u00e9"), ownFolderPlace("n", "Work/Cafe\u0301")];
  const inMailbox = vi.fn((name: string, mailboxId: string) => `${name} (${mailboxId})`);
  expect(among.map((p) => ownFolderName(folder(p), among, inMailbox))).toEqual([
    "Caf\u00e9 (m)",
    "Cafe\u0301 (n)",
  ]);
  expect(inMailbox).toHaveBeenCalledWith("Caf\u00e9", "m");
  expect(inMailbox).toHaveBeenCalledWith("Cafe\u0301", "n");
});

it("two identical spellings across mailboxes stay bare leaves without the label", () => {
  const among = [ownFolderPlace("m", "Work/Caf\u00e9"), ownFolderPlace("n", "Work/Caf\u00e9")];
  expect(among.map((p) => ownFolderName(folder(p), among))).toEqual(["Caf\u00e9", "Caf\u00e9"]);
});
