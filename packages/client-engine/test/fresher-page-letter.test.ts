import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { StorePageCache } from "../src/store-pages.js";

/** One letter as a page row: id fixed, the update instant and the read flag varied. */
function row(unread: boolean, updatedAt: string): EngineMessage {
  return { id: "x", date: "2026-12-01T00:00:00.000Z", updatedAt, unread } as unknown as EngineMessage;
}

describe("a letter held by History and Search reads its newest update", () => {
  it("the row Search cached later wins, even after History's page was just read", () => {
    const cache = new StorePageCache(100);
    const history = row(true, "2026-12-01T00:00:00.000Z");
    const search = row(false, "2026-12-02T00:00:00.000Z");
    cache.put("history", { items: [history], nextCursor: null }, 0, "all");
    cache.put("search", { items: [search], nextCursor: null }, 0, "search");
    cache.get("history");
    expect(cache.find("x")).toBe(search);
  });

  it("a newer page for the same id answers, and an id no page holds stays undefined", () => {
    const cache = new StorePageCache(100);
    const older = row(true, "2026-12-01T00:00:00.000Z");
    const fresher = row(false, "2026-12-02T00:00:00.000Z");
    cache.put("history", { items: [older], nextCursor: null }, 0, "all");
    cache.put("search", { items: [fresher], nextCursor: null }, 0, "search");
    expect(cache.find("x")).toBe(fresher);
    const newest = row(true, "2026-12-03T00:00:00.000Z");
    cache.put("history", { items: [newest], nextCursor: null }, 0, "all");
    expect(cache.find("x")).toBe(newest);
    expect(cache.find("never-held")).toBeUndefined();
  });
});