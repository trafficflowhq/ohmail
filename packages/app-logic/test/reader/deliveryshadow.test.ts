import { describe, expect, it } from "vitest";
import { mailboxLabelResolver, type MailboxLabelFact } from "../../src/reader/mailbox-label.js";

/**
 * A display name may hide an invisible word joiner or byte order mark that reads as nothing on
 * screen. A name that looks like another mailbox's address only on the key must still fall back,
 * and a plain name keeps its trimmed form in every spelling.
 */

describe("a delivery mailbox shadowed by an invisible break control", () => {
  const shadowed: MailboxLabelFact[] = [
    { id: "a", address: "a@box.test", displayName: "b@ho\u2060me.test" },
    { id: "b", address: "b@home.test" },
  ];

  it("falls back to the address when the name hides a word joiner", () => {
    const resolve = mailboxLabelResolver(shadowed);
    expect(resolve("a")).toBe("a@box.test");
    expect(resolve("a", "label")).toBeNull();
    expect(resolve("a", "short")).toBe("a");
  });

  it("falls back to the address when the name hides a byte order mark", () => {
    const resolve = mailboxLabelResolver([
      { id: "a", address: "a@box.test", displayName: "b@ho\ufeffme.test" },
      { id: "b", address: "b@home.test" },
    ]);
    expect(resolve("a")).toBe("a@box.test");
    expect(resolve("a", "label")).toBeNull();
    expect(resolve("a", "short")).toBe("a");
  });

  it("keeps a plain name trimmed in all three forms", () => {
    const resolve = mailboxLabelResolver([
      { id: "a", address: "a@box.test", displayName: "  Work  " },
      { id: "b", address: "b@home.test" },
    ]);
    expect(resolve("a")).toBe("Work");
    expect(resolve("a", "label")).toBe("Work");
    expect(resolve("a", "short")).toBe("Work");
  });
});
