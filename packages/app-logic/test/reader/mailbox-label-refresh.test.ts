import { describe, expect, it } from "vitest";
import {
  mailboxLabelKey,
  mailboxLabelResolver,
  type MailboxLabelFact,
} from "../../src/reader/mailbox-label.js";

/**
 * A mailbox's name becoming its own address must move the memo key: between the two states the
 * resolver's label and short form both change, so a key that held still would let a poll keep the
 * stale map for a label that is no longer null.
 */

const PLAIN: MailboxLabelFact[] = [
  { id: "a", address: "ada@example.org", displayName: null },
  { id: "b", address: "team@example.net" },
];
const NAMED: MailboxLabelFact[] = [
  { id: "a", address: "ada@example.org", displayName: "ada@example.org" },
  { id: "b", address: "team@example.net" },
];

describe("a null name that becomes its own address", () => {
  it("moves the key, and the label and short form change with it", () => {
    const plain = mailboxLabelResolver(PLAIN);
    const named = mailboxLabelResolver(NAMED);
    expect(plain("a", "label")).toBeNull();
    expect(named("a", "label")).toBe("ada@example.org");
    expect(plain("a", "short")).toBe("ada");
    expect(named("a", "short")).toBe("ada@example.org");
    expect(mailboxLabelKey(NAMED)).not.toBe(mailboxLabelKey(PLAIN));
  });

  it("holds the first key for null, missing, empty and blank names; a padded address gives the second, rows reversed", () => {
    const first = mailboxLabelKey(PLAIN);
    expect(mailboxLabelKey([...PLAIN]), "a copy must not make a new key").toBe(first);
    for (const displayName of [undefined, "", "   "]) {
      const facts = [
        { id: "a", address: "ada@example.org", displayName },
        { id: "b", address: "team@example.net" },
      ];
      expect(mailboxLabelKey(facts)).toBe(first);
    }
    const padded: MailboxLabelFact[] = [
      { id: "b", address: "team@example.net" },
      { id: "a", address: "ada@example.org", displayName: "  ada@example.org  " },
    ];
    expect(mailboxLabelKey(padded)).not.toBe(first);
    expect(mailboxLabelKey(padded), "a padded name trims to the plain name key").toBe(mailboxLabelKey(NAMED));
  });
});
