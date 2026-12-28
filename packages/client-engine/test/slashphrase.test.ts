import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "../src/search.js";

/**
 * A quoted path keeps its slash. Typing `"docs/setup"` must ask for the compound `docs/setup`,
 * the same question the bare path asks — the quotes only mark the path, they are not part of it.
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

function msg(o: { id: string; subject: string }): EngineMessage {
  return {
    ...BASE,
    id: o.id,
    subject: o.subject,
    from: { name: null, address: "someone@mail.test" },
    snippet: "",
    date: "2026-09-01T09:00:00.000Z",
  };
}

function corpus(): SearchIndex {
  const idx = new SearchIndex();
  for (const m of [
    msg({ id: "path", subject: "docs/setup" }),
    msg({ id: "dot", subject: "docs.setup" }),
    msg({ id: "space", subject: "docs setup" }),
  ]) {
    idx.add(m);
  }
  return idx;
}

describe("a quoted search path keeps its slash", () => {
  it('`"docs/setup"` finds only the letter whose subject holds the path', () => {
    const res = corpus().search('"docs/setup"');
    expect(res.items.map(({ message }) => message.id)).toEqual(["path"]);
  });

  it("bare docs/setup still finds only the path", () => {
    const res = corpus().search("docs/setup");
    expect(res.items.map(({ message }) => message.id)).toEqual(["path"]);
  });
});