import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "../src/search.js";

/**
 * A query whose first character is a slash brings its own left boundary: `/docs/set` is found in
 * `team/docs/Setup` and in `site.test/docs/setup` even though a letter or a dot sits before it,
 * because the typed slash itself is the boundary. Without that slash the same run stays inside
 * the word `mydocs` and answers nothing there.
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

function msg(o: { id: string; subject: string; snippet?: string }): EngineMessage {
  return {
    ...BASE,
    id: o.id,
    subject: o.subject,
    from: { name: null, address: "someone@mail.test" },
    snippet: o.snippet ?? "",
    date: "2026-09-01T09:00:00.000Z",
  };
}

function corpus(): SearchIndex {
  const idx = new SearchIndex();
  for (const m of [
    msg({ id: "link", subject: "Read https://site.test/docs/setup" }),
    msg({ id: "note", subject: "Memo", snippet: "team/docs/Setup" }),
    msg({ id: "root", subject: "Read /docs/setup" }),
    msg({ id: "inside", subject: "Read mydocs/setup" }),
    msg({ id: "space", subject: "docs setup" }),
  ]) {
    idx.add(m);
  }
  return idx;
}

const ids = (hits: { message: EngineMessage }[]): string[] => hits.map((h) => h.message.id);

describe("a slash-leading query carries its own boundary", () => {
  it("`/docs/set` finds the link, the mid-word run and the root path", () => {
    const res = corpus().search("/docs/set");
    expect(res.tier).toBe("exact");
    expect(ids(res.items).sort()).toEqual(["link", "note", "root"]);
  });

  it("without the slash, the run inside `mydocs` stays out", () => {
    const res = corpus().search("docs/set");
    expect(res.tier).toBe("exact");
    expect(ids(res.items).sort()).toEqual(["link", "note", "root"]);
    expect(res.items.map(({ message }) => message.id)).not.toContain("inside");
  });
});