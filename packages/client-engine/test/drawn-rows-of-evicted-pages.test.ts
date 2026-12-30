import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { HISTORY_PAGE_CACHE_ROWS, STORE_ROWS_BY_ID, StorePageCache } from "../src/store-pages.js";
import type { SyncChange } from "../src/types.js";

/**
 * A LIST DRAWS MORE OLD LETTERS THAN THE PAGE CACHE HOLDS: "Load older mail" pressed a few times. The first page is
 * evicted then and its letters are still on screen, so a verb pressed on one must find it, and what the store says of
 * it later must reach it. One row a letter is kept for that, the store's last word, under a ceiling of its own.
 */
const letter = (id: string, over: Partial<EngineMessage> = {}): EngineMessage =>
  ({ id, mailboxId: "desk", folder: "Workshops", date: "2025-06-10T09:00:00.000Z", updatedAt: "2025-06-10T09:00:00.000Z", ...over }) as EngineMessage;
const change = (id: string, over: Partial<SyncChange>): SyncChange =>
  ({ type: "message", op: "update", id, seq: 9, updatedAt: "2026-01-01T09:00:00.000Z", ...over }) as SyncChange;
const pageOf = (n: number): EngineMessage[] => Array.from({ length: 2 }, (_, i) => letter(`p${n}-${i}`));

/** Three pages of two under a ceiling of four: the first is gone, and `list` still holds its letters. */
function evicted(): { cache: StorePageCache; list: EngineMessage[] } {
  const cache = new StorePageCache(4);
  const list: EngineMessage[] = [];
  for (const n of [1, 2, 3]) {
    const items = pageOf(n);
    list.push(...items);
    cache.put(`older:${n}`, { items, nextCursor: null }, n * 50, "older");
  }
  return { cache, list };
}

describe("a letter whose page left the cache while a list still draws it", () => {
  it("is found, and the ceiling holds as before", () => {
    const { cache, list } = evicted();
    expect([cache.rows(), cache.get("older:1")]).toEqual([4, undefined]);
    expect(cache.find("p1-0")).toBe(list[0]);
    expect(cache.resolve(list[0]!)).toBe(list[0]);
  });

  it("takes the store's later word: a move, then an update, each once", () => {
    const { cache, list } = evicted();
    const before = cache.revision();
    expect(cache.adopt([change("p1-0", { op: "move", move: { from: "Workshops", to: "Clients" } } as Partial<SyncChange>)])).toBe(true);
    expect(cache.revision()).toBeGreaterThan(before);
    expect(cache.resolve(list[0]!)).toMatchObject({ id: "p1-0", folder: "Clients" });
    const read = letter("p1-0", { folder: "Clients", unread: false, updatedAt: "2026-01-02T09:00:00.000Z" });
    cache.adopt([change("p1-0", { entity: read })]);
    expect(cache.find("p1-0")).toBe(read);
    expect(cache.resolve(list[1]!)).toBe(list[1]);
  });

  it("keeps the word the store said while the page was still held", () => {
    const cache = new StorePageCache(4);
    const first = pageOf(1);
    cache.put("older:1", { items: first, nextCursor: null }, 50, "older");
    cache.adopt([change("p1-0", { op: "move", move: { from: "Workshops", to: "Clients" } } as Partial<SyncChange>)]);
    for (const n of [2, 3]) cache.put(`older:${n}`, { items: pageOf(n), nextCursor: null }, n * 50, "older");
    expect(cache.get("older:1")).toBeUndefined();
    expect(cache.resolve(first[0]!)).toMatchObject({ folder: "Clients" });
  });

  it("two lists that hold their own copy: the newer one answers", () => {
    const { cache, list } = evicted();
    const other = letter("p1-0", { folder: "Clients", updatedAt: "2026-02-01T09:00:00.000Z" });
    cache.put("search:1", { items: [other], nextCursor: null }, 0, "search");
    for (const n of [4, 5]) cache.put(`older:${n}`, { items: pageOf(n), nextCursor: null }, n * 50, "older");
    expect(cache.get("search:1")).toBeUndefined();
    expect(cache.resolve(list[0]!)).toBe(other);
  });

  it("between two copies of the same update, the one asked for later answers", () => {
    const cache = new StorePageCache(4);
    const before = cache.asked();
    cache.put("search:1", { items: [letter("p1-0", { folder: "Clients" })], nextCursor: null }, 0, "search", cache.asked());
    cache.put("older:1", { items: [letter("p1-0")], nextCursor: null }, 50, "older", before);
    expect(cache.find("p1-0")?.folder).toBe("Clients");
    cache.put("older:2", { items: [letter("p1-0")], nextCursor: null }, 50, "older");
    expect(cache.find("p1-0")?.folder).toBe("Workshops");
  });

  it("a letter taken away is not found, an older page does not bring it back, and its return does", () => {
    const { cache, list } = evicted();
    const before = cache.asked();
    cache.adopt([change("p1-0", { op: "delete" })]);
    expect(cache.find("p1-0")).toBeUndefined();
    cache.put("search:1", { items: [letter("p1-0")], nextCursor: null }, 0, "search", before);
    expect(cache.find("p1-0")).toBeUndefined();
    cache.adopt([change("p1-0", { op: "create", entity: list[0] })]);
    expect(cache.find("p1-0")).toBe(list[0]);
  });

  it("of two changes the later one in the feed stands, whichever comes in first", () => {
    const { cache } = evicted();
    cache.adopt([change("p1-0", { seq: 12, entity: letter("p1-0", { folder: "Clients" }) })]);
    cache.adopt([change("p1-0", { seq: 10, entity: letter("p1-0", { folder: "Archive" }) })]);
    cache.adopt([change("p1-0", { seq: 11, op: "delete" })]);
    expect(cache.find("p1-0")?.folder).toBe("Clients");
  });

  it("a change heard while a page was on its way stands against the page", () => {
    const cache = new StorePageCache(4);
    const before = cache.asked();
    cache.adopt([change("p1-0", { entity: letter("p1-0", { folder: "Clients" }) })]);
    expect(cache.find("p1-0"), "no page brought it yet").toBeUndefined();
    cache.put("older:1", { items: pageOf(1), nextCursor: null }, 50, "older", before);
    expect([cache.find("p1-0")?.folder, cache.find("p1-1")?.folder]).toEqual(["Clients", "Workshops"]);
  });

  it("a page between two changes does not forget how far the feed was", () => {
    const { cache } = evicted();
    cache.adopt([change("p1-0", { seq: 12, entity: letter("p1-0", { folder: "Receipts" }) })]);
    cache.put("search", { items: [letter("p1-0", { folder: "Receipts" })], nextCursor: null });
    cache.adopt([change("p1-0", { seq: 11, entity: letter("p1-0", { folder: "Notes" }) })]);
    expect(cache.find("p1-0")?.folder).toBe("Receipts");
  });

  it("a deleted letter and a removed mailbox's stay gone through a rebuild; one never told of is drawn as it came", () => {
    const { cache } = evicted();
    cache.adopt([change("p1-0", { seq: 12, op: "delete" }), { ...change("away", { seq: 13, op: "delete" }), type: "mailbox" }]);
    cache.put("late", { items: [letter("far", { mailboxId: "away" })], nextCursor: null });
    cache.wipe();
    expect(["p1-0", "far", "p1-1", "new"].map((id) => [cache.gone(id), cache.resolve(letter(id))?.id])).toEqual([
      [true, undefined], [true, undefined], [false, "p1-1"], [false, "new"],
    ]);
  });

  it("a removed mailbox goes before a change heard of its letter and a page that was on its way", () => {
    const { cache } = evicted();
    const before = cache.asked();
    cache.adopt([change("far", { seq: 12, entity: letter("far", { mailboxId: "away", folder: "Clients" }) })]);
    cache.adopt([{ ...change("away", { seq: 13, op: "delete" }), type: "mailbox" }]);
    cache.put("older:9", { items: [letter("far", { mailboxId: "away" })], nextCursor: null }, 450, "older", before);
    expect([cache.find("far"), cache.gone("far")]).toEqual([undefined, true]);
    cache.wipe();
    expect(cache.gone("far")).toBe(true);
  });

  it("the letters of a removed mailbox are not found, the other mailbox's are", () => {
    const { cache } = evicted();
    const before = cache.asked();
    cache.put("search:1", { items: [letter("other", { mailboxId: "home" })], nextCursor: null }, 0, "search");
    cache.adopt([change("desk", { type: "mailbox", op: "delete" })]);
    cache.put("older:4", { items: pageOf(4), nextCursor: null }, 200, "older", before);
    expect(["p1-0", "p3-0", "p4-0", "other"].map((id) => cache.find(id)?.id)).toEqual([undefined, undefined, undefined, "other"]);
  });

  it("a new visit drops the pages and keeps the letters", () => {
    const { cache } = evicted();
    expect(cache.find("never")).toBeUndefined();
    cache.clear();
    expect([cache.rows(), cache.find("p1-0")?.id]).toEqual([0, "p1-0"]);
  });

  it("a wiped mirror: a page on its way is not held, its letters are found, and the next word replaces them", () => {
    const { cache } = evicted();
    const newer = { updatedAt: "2026-01-05T09:00:00.000Z" };
    cache.adopt([change("p1-0", { seq: 90, entity: letter("p1-0", { folder: "Clients", ...newer }) })]);
    const before = cache.asked();
    cache.wipe();
    cache.put("older:4", { items: [letter("p1-0", { folder: "Old", ...newer }), ...pageOf(4)], nextCursor: null }, 200, "older", before);
    expect(["p1-0", "p4-0"].map((id) => cache.find(id)?.folder)).toEqual(["Old", "Workshops"]);
    expect([cache.rows(), cache.era() > before]).toEqual([0, true]);
    cache.put("older:4", { items: pageOf(4), nextCursor: null }, 200, "older");
    cache.adopt([change("p1-0", { seq: 3, entity: letter("p1-0", { folder: "Archive" }) })]);
    expect([cache.find("p1-0")?.folder, cache.rows()]).toEqual(["Archive", 2]);
  });

  it("the letters have a ceiling of their own: the longest untouched go first", () => {
    const cache = new StorePageCache(2, 4);
    for (const n of [1, 2, 1, 3]) cache.put(`older:${n}`, { items: pageOf(n), nextCursor: null }, n * 50, "older");
    expect(["p1-0", "p2-0", "p3-0"].map((id) => cache.find(id)?.id)).toEqual(["p1-0", undefined, "p3-0"]);
    expect(STORE_ROWS_BY_ID).toBeGreaterThan(HISTORY_PAGE_CACHE_ROWS);
  });
});
