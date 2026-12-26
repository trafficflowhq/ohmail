import { describe, expect, it } from "vitest";
import { mailboxLabelResolver, type MailboxLabelFact } from "../../src/reader/mailbox-label.js";

/**
 * Two mailboxes whose names read the same but differ on the wire: one precomposed, one decomposed.
 * NFC folds them together, so no name may tell the mailboxes apart and the addresses must answer.
 */
const DECOMPOSED = "Bu\u0308ro"; // the same umlaut typed letter by letter
const COMPOSED = "Büro";

const twins = (first: string): MailboxLabelFact[] => [
  { id: "0", address: "0@example.org", displayName: first },
  { id: "1", address: "1@example.org", displayName: DECOMPOSED },
];

describe("two mailboxes whose names read alike", () => {
  it("precomposed and decomposed spellings of one name tell neither apart, so the address answers", () => {
    const resolve = mailboxLabelResolver(twins(COMPOSED));
    expect([resolve("0"), resolve("1")], "the default form must fall back to the addresses").toEqual([
      "0@example.org",
      "1@example.org",
    ]);
    expect([resolve("0", "label"), resolve("1", "label")]).toEqual([null, null]);
    expect([resolve("0", "short"), resolve("1", "short")]).toEqual(["0", "1"]);
  });

  it("a distinct name keeps the original trimmed spelling, decomposed or not", () => {
    const resolve = mailboxLabelResolver(twins("Home"));
    expect(resolve("0")).toBe("Home");
    expect(resolve("1"), "the decomposed spelling must survive as it was written").toBe(DECOMPOSED);
    expect(resolve("1", "label")).toBe(DECOMPOSED);
  });
});
