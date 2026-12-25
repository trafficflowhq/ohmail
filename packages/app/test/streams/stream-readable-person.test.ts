/** The stream's sender line reads an internationalized domain as the reader prints it. */
import { describe, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { senderOf } from "../../src/stream/words.js";

const IDN = "Reader@xn--bcher-kva.example";
const READABLE = "Reader@bücher.example";
const PLAIN = "verify@atlas-identity.invalid";

function letter(from: { name: string | null; address: string }): EngineMessage {
  return {
    id: "one",
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: "Weekly notes",
    from,
    to: [],
    cc: [],
    date: "2026-12-01T09:00:00.000Z",
    folder: "INBOX",
    snippet: "s",
    unread: false,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: "2026-12-01T09:00:00.000Z",
  };
}

describe("senderOf", () => {
  it("names a nameless sender by the readable domain and keeps the stored address", () => {
    const missing = senderOf(letter({ name: null, address: IDN }));
    expect(missing.name).toBe(READABLE);
    expect(missing.address).toBe(IDN);

    const blank = senderOf(letter({ name: "   ", address: IDN }));
    expect(blank.name).toBe(READABLE);
    expect(blank.address).toBe(IDN);
  });

  it("trims a name, unwraps matching curly quotes and leaves an ordinary sender alone", () => {
    expect(senderOf(letter({ name: "  Ada  ", address: "ada@ex.example" })).name).toBe("Ada");
    expect(senderOf(letter({ name: "“Ada”", address: "ada@ex.example" })).name).toBe("Ada");

    const plain = senderOf(letter({ name: null, address: PLAIN }));
    expect(plain.name).toBe(PLAIN);
    expect(plain.address).toBe(PLAIN);
  });
});
