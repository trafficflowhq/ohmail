import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "../src/search.js";

/**
 * A TYPED DECIMAL IS A COMPLETE NUMBER: `3.14` names one token, and while the digits are still being typed the
 * prefix scan must not carry a longer number (`3.141`) into the answer as an exact hit.
 */

const BASE = {
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  to: [],
  cc: [],
  folder: "ohmail/News",
  unread: false,
  hasAttachments: false,
  attachmentCount: 0,
  sensitivity: {
    sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false,
  },
  triage: null,
  labels: [],
  remoteContent: "none",
  updatedAt: "2026-09-08T12:00:00.000Z",
} satisfies Partial<EngineMessage>;

function msg(id: string, subject: string): EngineMessage {
  return {
    ...BASE,
    id,
    subject,
    from: { name: null, address: "someone@mail.test" },
    snippet: "",
    date: "2026-09-01T09:00:00.000Z",
  };
}

function corpus(): SearchIndex {
  const idx = new SearchIndex();
  idx.add(msg("exact", "Budget 3.14."));
  idx.add(msg("longer", "Budget 3.141"));
  idx.add(msg("thirteen", "Budget 13.14"));
  idx.add(msg("spaced", "Budget 3 14"));
  return idx;
}

const ids = (hits: { message: EngineMessage }[]): string[] => hits.map((h) => h.message.id);

describe("a decimal needle keeps out the longer number", () => {
  it("the typed decimal reaches only the subject that spells it whole", () => {
    expect(ids(corpus().search("3.14").items)).toEqual(["exact"]);
  });

  it("the query with the word in front is the same question", () => {
    expect(ids(corpus().search("budget 3.14").items)).toEqual(["exact"]);
  });

  it("an ordinary word prefix still gathers every letter", () => {
    expect(ids(corpus().search("bud").items).sort()).toEqual(["exact", "longer", "spaced", "thirteen"]);
  });
});