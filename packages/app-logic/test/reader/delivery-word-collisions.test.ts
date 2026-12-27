import { describe, expect, it } from "vitest";
import { mailboxLabelResolver, type MailboxLabelFact } from "../../src/reader/mailbox-label.js";

/**
 * The words the delivery answer builds — the display name and the short form — must collide the same
 * way for both spellings the same mailbox word can arrive in: extra spaces, and decomposed umlauts.
 */

const DECOMPOSED = "Büro"; // typed letter by letter, the same umlaut NFC folds away

describe("delivery words read alike are one word", () => {
  it("two names that differ only in whitespace hold neither as a telling name", () => {
    const facts: MailboxLabelFact[] = [
      { id: "a", address: "east@a.test", displayName: "Blue  Desk" },
      { id: "b", address: "west@b.test", displayName: "Blue Desk" },
    ];
    const resolve = mailboxLabelResolver(facts);
    expect(resolve("a", "label"), "the double-spaced name reads like the other, so no label").toBeNull();
    expect(resolve("b", "label")).toBeNull();
    expect(["a", "b"].map((id) => resolve(id, "short"))).toEqual(["east", "west"]);
  });

  it("a decomposed name and a second mailbox's matching local part are one word", () => {
    const facts: MailboxLabelFact[] = [
      { id: "a", address: "a@example.test", displayName: DECOMPOSED },
      { id: "b", address: "büro@b.test" },
    ];
    const resolve = mailboxLabelResolver(facts);
    expect(["a", "b"].map((id) => resolve(id, "short"))).toEqual([DECOMPOSED, "b.test"]);
  });

  it("distinct names keep their spelling as the short form", () => {
    const facts: MailboxLabelFact[] = [
      { id: "a", address: "a@home.test", displayName: "Home" },
      { id: "b", address: "b@work.test", displayName: "Work" },
    ];
    const resolve = mailboxLabelResolver(facts);
    expect(["a", "b"].map((id) => resolve(id, "short"))).toEqual(["Home", "Work"]);
  });
});
