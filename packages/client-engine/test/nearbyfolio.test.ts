import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { StorePageCache } from "../src/store-pages.js";

/**
 * An undated page and another list's page must not score the same infinity:
 * only the other list is strictly farther, so the same-list page survives.
 */

function row(id: string, date: string | null): EngineMessage {
  return { id, date } as unknown as EngineMessage;
}

describe("the page cache scores distance without fake infinities", () => {
  it("an undated same-list page stays before evicting another list's nearer page", () => {
    const cache = new StorePageCache(2);
    cache.put("a", { items: [row("a", null)], nextCursor: null }, undefined, "older:reads:");
    cache.put("b", { items: [row("b", "2026-02-01T00:00:00.000Z")], nextCursor: null }, undefined, "all");
    cache.put("c", { items: [row("c", "2026-01-01T00:00:00.000Z")], nextCursor: null }, undefined, "older:reads:");
    expect(cache.rows()).toBe(2);
    expect(cache.find("a")).toBeDefined();
    expect(cache.find("b"), "another list's page goes first").toBeUndefined();
    expect(cache.find("c")).toBeDefined();
  });

  it("within one list the undated page is farthest and goes", () => {
    const cache = new StorePageCache(2);
    cache.put("a", { items: [row("a", null)], nextCursor: null }, undefined, "older:reads:");
    cache.put("b", { items: [row("b", "2026-02-01T00:00:00.000Z")], nextCursor: null }, undefined, "older:reads:");
    cache.put("c", { items: [row("c", "2026-01-01T00:00:00.000Z")], nextCursor: null }, undefined, "older:reads:");
    expect(cache.rows()).toBe(2);
    expect(cache.find("a")).toBeUndefined();
    expect(cache.find("b")).toBeDefined();
    expect(cache.find("c")).toBeDefined();
  });
});