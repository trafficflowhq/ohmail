import { describe, expect, it } from "vitest";
import { mailboxLabelResolver, type MailboxLabelFact } from "../../src/reader/mailbox-label.js";

/**
 * Two mailboxes called with one name in different capitals sound alike when read aloud, so no name
 * tells them apart: every form falls back to the addresses, then to the halves of the addresses that
 * tell. A name in a different word still tells them apart, and keeps its spelling.
 */

describe("two mailboxes whose names differ only in capitals", () => {
  it("falls back to the addresses and their telling halves", () => {
    const facts: MailboxLabelFact[] = [
      { id: "a", address: "a@box.test", displayName: "Work" },
      { id: "b", address: "b@home.test", displayName: "work" },
    ];
    const resolve = mailboxLabelResolver(facts);
    expect(resolve("a")).toBe("a@box.test");
    expect(resolve("b")).toBe("b@home.test");
    expect(resolve("a", "label")).toBeNull();
    expect(resolve("b", "label")).toBeNull();
    expect(resolve("a", "short")).toBe("a");
    expect(resolve("b", "short")).toBe("b");
  });

  it("keeps names in different words, with their spelling", () => {
    const facts: MailboxLabelFact[] = [
      { id: "a", address: "a@box.test", displayName: "Work" },
      { id: "b", address: "b@home.test", displayName: "Home" },
    ];
    const resolve = mailboxLabelResolver(facts);
    expect(resolve("a", "short")).toBe("Work");
    expect(resolve("b", "short")).toBe("Home");
    expect(resolve("a", "label")).toBe("Work");
    expect(resolve("b", "label")).toBe("Home");
  });
});
