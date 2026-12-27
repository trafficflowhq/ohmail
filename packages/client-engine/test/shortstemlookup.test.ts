import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "@ohmail/client-engine";

/** A query opening with a single letter keeps the words the tokenizer would drop, plus the separators. */

function letter(id: string, from: EmailAddress, subject: string, date: string): EngineMessage {
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null, subject,
    from, to: [], cc: [], date, folder: "INBOX", snippet: "",
    unread: false, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: date,
  };
}

function built(): SearchIndex {
  const index = new SearchIndex();
  index.add(letter("0", { name: null, address: "j@site.example" }, "X/Setup", "2026-09-01T09:00:00.000Z"));
  index.add(letter("1", { name: null, address: "k@site.example" }, "Docs setup", "2026-09-02T09:00:00.000Z"));
  index.add(letter("2", { name: null, address: "jj@site.example" }, "Docs setup", "2026-09-03T09:00:00.000Z"));
  return index;
}

describe("a query that opens with one letter", () => {
  it("j@site.exa reaches the letter it opens with, not the whole domain", () => {
    expect(built().search("j@site.exa").items.map((h) => h.message.id)).toEqual(["0"]);
  });

  it("X/Set reaches the subject that holds the typed path", () => {
    expect(built().search("X/Set").items.map((h) => h.message.id)).toEqual(["0"]);
  });

  it("jj@site.exa still reaches only its own letter", () => {
    expect(built().search("jj@site.exa").items.map((h) => h.message.id)).toEqual(["2"]);
  });
});