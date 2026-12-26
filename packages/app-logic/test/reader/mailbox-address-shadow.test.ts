import { describe, expect, it } from "vitest";
import { mailboxLabelResolver, type MailboxLabelFact } from "../../src/reader/mailbox-label.js";

/**
 * A display name that reads as another mailbox's whole address is no name: it would label the wrong
 * mailbox and hide the address that tells the two apart.
 */

describe("a name shadowing another mailbox's address", () => {
  const facts: MailboxLabelFact[] = [
    { id: "a", address: "a@box.test", displayName: "b@home.test" },
    { id: "b", address: "b@home.test" },
  ];

  it("falls back to the address for a name that is the other mailbox's address", () => {
    const resolve = mailboxLabelResolver(facts);
    expect(resolve("a")).toBe("a@box.test");
    expect(resolve("b")).toBe("b@home.test");
    expect(resolve("a", "label")).toBeNull();
    expect(resolve("b", "label")).toBeNull();
    expect(resolve("a", "short")).toBe("a");
  });

  it("holds with spaced capitals and reversed facts", () => {
    const resolve = mailboxLabelResolver([
      { id: "b", address: "b@home.test" },
      { id: "a", address: "a@box.test", displayName: " B@HOME.TEST " },
    ]);
    expect(resolve("a")).toBe("a@box.test");
    expect(resolve("b")).toBe("b@home.test");
    expect(resolve("a", "label")).toBeNull();
    expect(resolve("a", "short")).toBe("a");
  });

  it("keeps a name that is the mailbox's own address", () => {
    const resolve = mailboxLabelResolver([
      { id: "a", address: "a@box.test", displayName: "a@box.test" },
      { id: "b", address: "b@home.test" },
    ]);
    expect(resolve("a", "label")).toBe("a@box.test");
  });
});
