import { describe, expect, it } from "vitest";
import { mailboxLabelResolver, type MailboxLabelFact } from "../../src/reader/mailbox-label.js";

/**
 * A mailbox's name must not be handed back as another mailbox's short form: when a telling name reads
 * like a local part or a domain, the unnamed mailbox falls past that half to the next one.
 */

describe("a telling name is not a short form's fallback", () => {
  it("the probe: a mailbox called work leaves work@home.test to its domain", () => {
    const facts: MailboxLabelFact[] = [
      { id: "a", address: "a@box.test", displayName: "work" },
      { id: "b", address: "work@home.test" },
    ];
    const resolve = mailboxLabelResolver(facts);
    expect([resolve("a", "short"), resolve("b", "short")]).toEqual(["work", "home.test"]);
  });

  it("holds with reversed facts and a capital name", () => {
    const facts: MailboxLabelFact[] = [
      { id: "b", address: "work@home.test" },
      { id: "a", address: "a@box.test", displayName: "Work" },
    ];
    const resolve = mailboxLabelResolver(facts);
    expect([resolve("a", "short"), resolve("b", "short")]).toEqual(["Work", "home.test"]);
  });

  it("skips a domain already a name, falls to the address; un-named it falls to the domain", () => {
    const facts: MailboxLabelFact[] = [
      { id: "a", address: "a@box.test", displayName: "home.test" },
      { id: "b", address: "work@home.test" },
      { id: "c", address: "work@third.test" },
    ];
    const resolve = mailboxLabelResolver(facts);
    expect([resolve("b", "short"), resolve("c", "short")]).toEqual(["work@home.test", "third.test"]);
    const bare = mailboxLabelResolver(facts.map((m) => ({ ...m, displayName: undefined })));
    expect(bare("b", "short"), "without the name the domain is free again").toBe("home.test");
  });

  it("gives two mailboxes their whole address when one's name part is the other's domain", () => {
    const resolve = mailboxLabelResolver([
      { id: "a", address: "a@box.test", displayName: "Work" },
      { id: "b", address: "work@home.test" },
      { id: "c", address: "home.test@other.test" },
    ]);
    expect(["a", "b", "c"].map((id) => resolve(id, "short"))).toEqual([
      "Work",
      "work@home.test",
      "home.test@other.test",
    ]);
  });
});
