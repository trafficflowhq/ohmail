import { describe, expect, it } from "vitest";
import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { forwardedToNames, rowAddress, senderName, sentRowRecipient } from "../../src/text/format.js";

const STORED = "sam@xn--bcher-kva.example";
const READABLE = "sam@bücher.example";

/** One row as the list reads it: a sender, the same person in To, and the sent bookkeeping. */
const message = (name: string): EngineMessage => {
  const to: EmailAddress[] = [{ name, address: STORED }];
  return {
    from: { name, address: STORED },
    to,
    folder: "Sent",
    mailboxId: "box",
  } as unknown as EngineMessage;
};

describe("one international address, read when a mailer uses it as a name", () => {
  it("reads the sender's own encoded address in its readable spelling", () => {
    const m = message(`"${STORED}"`);
    expect(senderName(m)).toBe(READABLE);
    expect(forwardedToNames(m)).toBe(READABLE);
    expect(rowAddress(m)).toBeUndefined();
  });

  it("names a sent row's recipient readably and keeps its address as stored", () => {
    expect(sentRowRecipient(message(`"${STORED}"`))).toEqual({ name: READABLE, address: STORED, extra: 0 });
  });

  it("leaves a different address-shaped name exactly as the writer wrote it", () => {
    const m = message("other@xn--bcher-kva.example");
    expect(senderName(m)).toBe("other@xn--bcher-kva.example");
    expect(rowAddress(m)).toBe(READABLE);
  });
});
