import { describe, expect, it } from "vitest";
import { folderUnreadDeep } from "../../src/lists/folders.js";

const folder = (name: string, mailboxId = "m") => ({
  id: name,
  name,
  mailboxId,
  mailbox: mailboxId,
});

describe("folderUnreadDeep", () => {
  it("counts only connected descendants, whatever the row order", () => {
    // Reverse order, deepest first: Bills/2026 is a GAP — Jan hangs off a parent the mailbox
    // does not have, so Jan renders as its own root and must not join Bills' badge.
    const folders = [
      folder("Bills/2026/Jan"),
      folder("Bills/2026", "other"),
      folder("Bills/Direct"),
      folder("Bills"),
    ];
    const counts = new Map([
      ["m|Bills", 1],
      ["m|Bills/Direct", 2],
      ["m|Bills/2026/Jan", 4],
    ]);
    expect(folderUnreadDeep("m", "Bills", counts, folders)).toBe(3);
  });

  it("counts a hanging descendant once its missing parent appears", () => {
    const folders = [folder("Bills/2026/Jan"), folder("Bills/2026"), folder("Bills/Direct"), folder("Bills")];
    const counts = new Map([
      ["m|Bills", 1],
      ["m|Bills/Direct", 2],
      ["m|Bills/2026", 0],
      ["m|Bills/2026/Jan", 4],
    ]);
    expect(folderUnreadDeep("m", "Bills", counts, folders)).toBe(7);
  });
});
