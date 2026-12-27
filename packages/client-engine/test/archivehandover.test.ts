/**
 * A NEWER CONTACT RESULT MUST WIN OVER AN OLDER HISTORY PAGE: a page row handed a fresher copy —
 * a contact result marked read after the cached page was written — shows that copy, while the
 * cache's own newest row still stands where nothing fresher comes in.
 */
import { describe, expect, it } from "vitest";
import { FakeStore, storeMessage } from "./helpers/fake-store.js";

describe("a page row takes the newer of the cache and the result in hand", () => {
  it("a fresher row shown as read replaces the older cached unread one", async () => {
    const old = storeMessage(20, { unread: true, updatedAt: "2026-12-01T00:00:00.000Z" });
    const fake = new FakeStore(3, {
      mirror: 1,
      engine: { serverSearch: async () => ({ items: [old], total: 1 }) },
    });
    const engine = await fake.engine();
    const ready = await engine.pageSearch({ query: "invoice" });
    expect(ready.state).toBe("ready");

    // A fresher copy of the same row — read later — is the row to show.
    const fresh = { ...old, unread: false, updatedAt: "2026-12-02T00:00:00.000Z" };
    expect(engine.storePageRow(fresh)).toBe(fresh);

    // Same instant, nothing newer: the cache's own row (unread) still wins.
    const equal = { ...old, unread: false };
    expect(engine.storePageRow(equal)).toBe(old);
    expect(engine.storePageRowById(old.id)).toBe(old);
  });
});