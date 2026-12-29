import { describe, expect, it } from "vitest";
import { mailboxLabelResolver, type MailboxLabelFact } from "../../src/reader/mailbox-label.js";

const ENCODED = "xn--bcher-kva.example";

/** Two business mailboxes with the same local part, one on an encoded domain. */
const facts = (secondName?: string): MailboxLabelFact[] => [
  { id: "first", address: `info@${ENCODED}` },
  { id: "second", address: "info@north.example", ...(secondName ? { displayName: secondName } : {}) },
];

describe("short mailbox forms on international domains", () => {
  it("speaks the domain aloud in the short form", () => {
    const say = mailboxLabelResolver(facts());
    expect(say("first", "short")).toBe("bücher.example");
    expect(say("second", "short")).toBe("north.example");
  });

  it("keeps the chip and the default address as stored", () => {
    const say = mailboxLabelResolver(facts());
    expect(say("first", "chip")).toBe("büch…");
    expect(say("second", "chip")).toBe("north");
    expect(say("first")).toBe(`info@${ENCODED}`);
    expect(say("second")).toBe("info@north.example");
  });

  it("gives way to a telling name and says the readable whole address", () => {
    const say = mailboxLabelResolver(facts("Bücher.example"));
    expect(say("second", "short")).toBe("Bücher.example");
    expect(say("first", "short")).toBe("info@bücher.example");
  });
});
