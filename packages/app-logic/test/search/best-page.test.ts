import { SearchIndex, SERVER_SEARCH_SORTS } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { expect, it, vi } from "vitest";
import { orderHits } from "../../src/search/order.js";

function randomMail(seed: number, size: number) {
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  const index = new SearchIndex();
  for (let i = 0; i < size; i++) {
    const day = pick(4);
    index.add({
      id: `${pick(size)}-${i}`,
      mailboxId: String(pick(3)),
      date: day ? new Date(day * 86400000).toISOString() : null,
      subject: pick(2) ? "Studio invoice" : "Invoice from Studio",
      snippet: "Studio",
      from: { name: null, address: `sender${pick(6)}@harbor.example` },
      folder: "INBOX",
      unread: !!pick(2),
      hasAttachments: !!pick(2),
    } as EngineMessage);
  }
  return index;
}

it("keeps the same first page, ties and facets as a full ranking in every displayed order", () => {
  const ranks = new Map([
    ["1", 0],
    ["0", 1],
  ]);
  for (const size of [49, 50, 51, 137, 512]) {
    const index = randomMail(size, size);
    for (const query of ["studio", "studio invoice", "invoce"]) {
      // A custom comparator sees every candidate. Equal comparisons keep the full relevance order.
      const full = index.search(query, { compare: () => 0 });
      const page = index.search(query);
      expect(page).toEqual(full);
      const tier = page.tier === "similar" ? "similar" : "items";
      expect(page[tier]).toHaveLength(Math.min(size, 50));
      for (const sort of SERVER_SEARCH_SORTS) {
        expect(orderHits(page[tier], sort, ranks)).toEqual(orderHits(full[tier], sort, ranks));
      }
    }
  }
});

it("never sorts the whole match set for the default page", () => {
  const index = randomMail(42, 500);
  const sort = vi.spyOn(Array.prototype, "sort");
  try {
    const page = index.search("studio");
    const largest = Math.max(0, ...sort.mock.contexts.filter(Array.isArray).map((rows) => rows.length));
    expect(page.items).toHaveLength(50);
    expect(largest).toBeLessThanOrEqual(50);
  } finally {
    sort.mockRestore();
  }
});
