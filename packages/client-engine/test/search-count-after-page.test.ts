/**
 * THE COUNT AFTER THE PAGE, WHEN THE ROWS ALREADY DISAGREE: a store whose exact grouped count
 * comes in below the conversations the walk has on screen — the search verdict must still read the
 * rows drawn, never the count's claim of nothing.
 */
import { describe, expect, it } from "vitest";
import { StoreSearchWalker } from "../src/index.js";
import { FakeStore, settle, storeMessage } from "./helpers/fake-store.js";

/** Page two conversations, then the count the test names, both grouped by conversation. */
async function walkWithCount(count: number): Promise<StoreSearchWalker> {
  const fake = new FakeStore(3, {
    mirror: 1,
    engine: {
      serverSearch: async (_q, o) =>
        o.parts === "page"
          ? { items: [storeMessage(1), storeMessage(2)], total: 2, grouped: "conversation", conversations: 2, totalExact: false }
          : { items: [], total: count, grouped: "conversation", conversations: count, totalExact: true },
    },
  });
  const walker = new StoreSearchWalker(await fake.engine());
  walker.start({ query: "note" }, () => [], 0);
  await settle();
  await settle();
  return walker;
}

describe("the count against the conversations already on screen", () => {
  it("the store's zero over two drawn conversations keeps the rows, not the empty claim", async () => {
    const walker = await walkWithCount(0);
    try {
      expect(walker.length(), "the two drawn conversations stand").toBe(2);
      const info = walker.info();
      expect(info).toMatchObject({ grouped: true, total: 2, totalExact: false, about: null, facetsExact: false });
      expect(walker.info(), "the reading is kept while nothing moved").toBe(info);
    } finally {
      walker.clear();
    }
  });

  it("a count of one against two drawn conversations is folded the same way", async () => {
    const walker = await walkWithCount(1);
    try {
      expect(walker.length()).toBe(2);
      expect(walker.info()).toMatchObject({ grouped: true, total: 2, totalExact: false, about: null, facetsExact: false });
    } finally {
      walker.clear();
    }
  });

  it("a count that agrees with the drawn conversations stays exact", async () => {
    const walker = await walkWithCount(2);
    try {
      expect(walker.length()).toBe(2);
      expect(walker.info()).toMatchObject({ grouped: true, total: 2, totalExact: true });
    } finally {
      walker.clear();
    }
  });
});