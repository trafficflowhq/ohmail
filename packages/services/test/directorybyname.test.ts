import { describe, expect, it, vi } from "vitest";
import { brandDialect } from "@trafficflow/db/dialect";
import { SearchService } from "../src/search-service.js";

/**
 * Sender-directory names carry the same cleaning the letter DTO applies: one matching wrapper
 * comes off, apostrophes inside a name stay. A quoted directory name must stay findable after
 * the local archive replaces the suggestion's stored spelling.
 */

const AT = 1780000000000;

/** Four directory rows as the store returns them: address, stored name, count, last instant. */
const ROWS: [string, string, number, number][] = [
  ["p0@example.test", "“Lena Klein”", 1, AT],
  ["p1@example.test", "'Ada'", 2, AT],
  ["p2@example.test", "O'Neill", 3, AT],
  ["p3@example.test", "", 4, AT],
];

function world() {
  const all = vi.fn(async () => ROWS.map((r) => [...r]));
  const db = brandDialect({ all }, "sqlite");
  const ctx = {
    db,
    accountId: "a",
    userId: null,
    requestId: "directory",
    now: () => new Date("2026-12-15T12:00:00.000Z"),
  };
  return { all, ctx };
}

describe("sender directory names", () => {
  it("cleans the stored name the way the letter DTO does", async () => {
    const { ctx } = world();
    const out = await new SearchService().search(ctx as never, { q: "", parts: "senders" });
    expect(out.senders).toEqual([
      { address: "p0@example.test", name: "Lena Klein", count: 1, lastAt: AT },
      { address: "p1@example.test", name: "Ada", count: 2, lastAt: AT },
      { address: "p2@example.test", name: "O'Neill", count: 3, lastAt: AT },
      { address: "p3@example.test", name: "", count: 4, lastAt: AT },
    ]);
  });

  it("keeps the directory's count and shape around the names", async () => {
    const { all, ctx } = world();
    const out = await new SearchService().search(ctx as never, { q: "", parts: "senders" });
    expect(out.total).toBe(10);
    expect(out.totalExact).toBe(true);
    expect(out.items).toEqual([]);
    expect(all).toHaveBeenCalledTimes(1);
  });
});