import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { SearchIndex } from "../src/search.js";

/**
 * SENDER FACET MERGES THE CASE SPELLINGS OF ONE ADDRESS.
 *
 * Searching "report" gave Pine 1, oak 1, Oak 1 — the facet counted each lower-case
 * spelling as its own sender while choosing either oak in the filter matched both
 * letters. The facet keys by the same equality as the filter (`addressMatchKey`),
 * so one address is one entry carrying the first ranked hit's address and name.
 */

const BASE = {
  accountId: "acct",
  mailboxId: "mb",
  threadId: null,
  messageIdHeader: null,
  to: [],
  cc: [],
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

function msg(o: { id: string; name: string; local: string }): EngineMessage {
  return {
    ...BASE,
    id: o.id,
    subject: "report",
    from: { name: o.name, address: `${o.local}@example.invalid` },
    snippet: "",
    date: "2026-09-01T09:00:00.000Z",
    folder: "INBOX",
  };
}

function corpus(): SearchIndex {
  const idx = new SearchIndex();
  idx.add(msg({ id: "0", name: "Oak", local: "Oak" }));
  idx.add(msg({ id: "1", name: "oak", local: "oak" }));
  idx.add(msg({ id: "2", name: "Pine", local: "Pine" }));
  return idx;
}

describe("sender facet merges the case spellings of one address", () => {
  it("three hits give two sender entries, the merged oak one at two", () => {
    const result = corpus().search("report");
    expect(result.items).toHaveLength(3);
    expect(result.facets.sender).toHaveLength(2);
    expect(result.facets.sender.map((s) => s.count)).toEqual([2, 1]);
  });

  it("the merged entry keeps the first ranked hit's address and name", () => {
    const result = corpus().search("report");
    const firstOak = result.items.find((h) => h.message.from.address.toLowerCase() === "oak@example.invalid")!;
    expect(result.facets.sender[0]!.address).toBe(firstOak.message.from.address);
    expect(result.facets.sender[0]!.name).toBe(firstOak.message.from.name);
  });

  it("the other sender keeps its exact original address and name", () => {
    const result = corpus().search("report");
    expect(result.facets.sender[1]).toEqual({ address: "Pine@example.invalid", name: "Pine", count: 1 });
  });
});