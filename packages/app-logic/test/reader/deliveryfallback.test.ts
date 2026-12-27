import { describe, expect, it } from "vitest";
import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { mailboxLabelResolver } from "../../src/reader/mailbox-label.js";
import { forwardedToNames, rowAddress, senderName } from "../../src/text/format.js";

/** Zero width space and soft hyphen: a name that draws nothing on screen. */
const INVISIBLE = "\u200b\u00ad";
const STORED = "sam@xn--bcher-kva.example";
const READABLE = "sam@bücher.example";

const message = (name: string): EngineMessage => {
  const to: EmailAddress[] = [{ name, address: STORED }];
  return {
    from: { name, address: STORED },
    to,
    folder: "Sent",
    mailboxId: "box",
  } as unknown as EngineMessage;
};

describe("a mailbox named only with characters that draw nothing", () => {
  const facts = (name: string | undefined) => [
    { id: "a", address: "a@box.test", displayName: name },
    { id: "b", address: "b@home.test" },
  ];

  it("falls back to the address for all three forms", () => {
    const resolve = mailboxLabelResolver(facts(INVISIBLE));
    expect(resolve("a")).toBe("a@box.test");
    expect(resolve("a", "label")).toBeNull();
    expect(resolve("a", "short")).toBe("a");
  });

  it("keeps a real trimmed name for all three forms", () => {
    const resolve = mailboxLabelResolver(facts("  Work  "));
    expect(resolve("a")).toBe("Work");
    expect(resolve("a", "label")).toBe("Work");
    expect(resolve("a", "short")).toBe("Work");
  });
});

describe("a line that names a sender with the invisible pair", () => {
  it("shows the readable address where the name would draw nothing", () => {
    const m = message(INVISIBLE);
    expect(senderName(m)).toBe(READABLE);
    expect(forwardedToNames(m)).toBe(READABLE);
    expect(rowAddress(m)).toBeUndefined();
  });

  it("keeps a name that has visible letters beside the invisible pair", () => {
    const m = message(`A${INVISIBLE}B`);
    expect(senderName(m)).toBe(`A${INVISIBLE}B`);
    expect(rowAddress(m)).toBe(READABLE);
  });
});
