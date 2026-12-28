import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "@ohmail/client-engine";

/** A single CJK surname, typed alone, must find the letter on whichever side it sits: From, To or Cc. */

const han: EmailAddress = { name: "王", address: "surname@example.invalid" };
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
  index.add(letter("from", han, [stranger], []));
  index.add(letter("to", stranger, [han], []));
  index.add(letter("cc", stranger, [stranger], [han]));
  return index;
}

describe("a single CJK surname", () => {
  it("finds the letter on whichever side the name sits, all with the same score", () => {
    const items = built().search("王").items;
    expect(items.map((h) => h.message.id).sort()).toEqual(["cc", "from", "to"]);
    const scores = items.map((h) => h.score);
    expect(scores.every((s) => s === scores[0])).toBe(true);
  });

  it("leaves an older row without to or cc out when the character is only in the snippet", () => {
    const index = built();
    const older = {
      ...letter("older", stranger, [], []),
      snippet: "王 said so",
      to: undefined,
      cc: undefined,
    } as unknown as EngineMessage;
    index.add(older);
    expect(index.search("王").items.map((h) => h.message.id).sort()).toEqual(["cc", "from", "to"]);
  });
});