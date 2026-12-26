import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "@ohmail/client-engine";

/** A person's name or address on the receiving side must be findable, as on the sending side. */

const marigold: EmailAddress = { name: "Marigold", address: "orchard@example.invalid" };
const stranger: EmailAddress = { name: null, address: "stranger@else.example" };

function letter(id: string, from: EmailAddress, to: EmailAddress[], cc: EmailAddress[]): EngineMessage {
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null, subject: "Invoice",
    from, to, cc, date: "2026-09-01T09:00:00.000Z", folder: "INBOX", snippet: "",
    unread: false, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: "2026-09-01T09:00:00.000Z",
  };
}

function built(): SearchIndex {
  const index = new SearchIndex();
  index.add(letter("from", marigold, [stranger], []));
  index.add(letter("to", stranger, [marigold], []));
  index.add(letter("cc", stranger, [stranger], [marigold]));
  return index;
}

const found = (index: SearchIndex, query: string): string[] =>
  index.search(query).items.map((h) => h.message.id).sort();

describe("a name in To or Cc is a word of the letter", () => {
  it("finds all three by the name, by the address prefix, and excludes by either", () => {
    const index = built();
    expect(found(index, "marigold")).toEqual(["cc", "from", "to"]);
    expect(found(index, "orchard@exa")).toEqual(["cc", "from", "to"]);
    expect(found(index, "invoice -marigold")).toEqual([]);
  });

  it("apply takes the replaced letter's words out too", () => {
    const index = built();
    index.apply({ upserted: [letter("cc", stranger, [stranger], [])], removed: [] });
    expect(found(index, "marigold")).toEqual(["from", "to"]);
    expect(found(index, "invoice -marigold")).toEqual(["cc"]);
  });
});