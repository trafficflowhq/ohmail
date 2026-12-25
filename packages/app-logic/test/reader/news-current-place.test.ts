import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { moveTargetsOf } from "../../src/reader/move-model.js";

/**
 * The earlier News spelling and a customer's own folder are not members of the wire's Folder
 * union; the function only reads the string, so the fixture casts past the union.
 */
const letterIn = (folder: string): Pick<EngineMessage, "folder"> => ({
  folder: folder as unknown as EngineMessage["folder"],
});

describe("the News pile recognized under its earlier name", () => {
  it("each News spelling omits the current pile, in the menu's order", () => {
    expect(moveTargetsOf(letterIn("ohmail/News"))).toEqual(["ohbox", "receipts", "screened", "spam"]);
    expect(moveTargetsOf(letterIn("ohmail/Reads"))).toEqual(["ohbox", "receipts", "screened", "spam"]);
  });

  it("the reads press itself still offers every place, reads second", () => {
    const all = ["ohbox", "reads", "receipts", "screened", "spam"];
    expect(moveTargetsOf(letterIn("ohmail/News"), "reads")).toEqual(all);
    expect(moveTargetsOf(letterIn("ohmail/Reads"), "reads")).toEqual(all);
  });

  it("the inbox omits the ohbox and a folder of one's own offers all five", () => {
    expect(moveTargetsOf(letterIn("INBOX"))).toEqual(["reads", "receipts", "screened", "spam"]);
    const all = ["ohbox", "reads", "receipts", "screened", "spam"];
    expect(moveTargetsOf(letterIn("Projects"))).toEqual(all);
  });
});
