/**
 * SEARCH DRAWS A CONVERSATION ONCE, ON THE CLIENT TOO. The walker asks the store for one row per conversation and
 * reads its count of conversations; where an older store answers a row per letter, the walker folds by conversation
 * as the pages land, the first row of a conversation claiming it: a later page's member of a conversation already
 * drawn is hidden, so no row above moves, and the count is the rows walked, never the store's letters.
 */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { HISTORY_PAGE_ROWS, StoreSearchWalker, conversationKeyOf, searchConversationKeyOf } from "../src/index.js";
import { FakeStore, idOf, settle } from "./helpers/fake-store.js";

/** 2,000 rows: every 20th says "invoice", so 100 matches, two pages of 50. */
const ROWS = 2_000;

/** Thread A: three members on page one and two on page two; thread B: one on each page. */
function threaded(fake: FakeStore): { a: string[]; b: string[] } {
  const a = [0, 20, 40, 1_000, 1_020];
  const b = [60, 1_500];
  fake.rows = fake.rows.map((m, n) =>
    a.includes(n) ? { ...m, threadId: "thread-a" } : b.includes(n) ? { ...m, threadId: "thread-b" } : m);
  return { a: a.map(idOf), b: b.map(idOf) };
}

const slots = (walker: StoreSearchWalker): string[] =>
  Array.from({ length: walker.length() }, (_, i) => (walker.rowAt(i) as EngineMessage).id);

describe("the search walker folds by conversation", () => {
  it("an older store's letters fold as they land: first claim, the rows above never move, the count is the rows", async () => {
    const fake = new FakeStore(ROWS, { perLetter: true });
    const { a, b } = threaded(fake);
    const engine = await fake.engine();
    const walker = new StoreSearchWalker(engine);
    walker.start({ query: "invoice", sort: "date_desc" }, () => [], 0);
    await settle();
    expect(walker.state()).toBe("ready");
    // Page one: thread A's three members are one row, at its first; B's first member stands.
    expect(walker.length()).toBe(HISTORY_PAGE_ROWS - 2);
    const pageOne = slots(walker);
    expect(pageOne[0]).toBe(a[0]);
    expect(pageOne.filter((id) => a.includes(id))).toEqual([a[0]]);
    expect(walker.info()?.total, "the rows walked, not the store's letters").toBe(HISTORY_PAGE_ROWS - 2);
    expect(walker.info()?.totalExact).toBe(false);
    expect(walker.info()?.facetsExact, "a count of letters is no chip's count").toBe(false);
    expect(walker.info()?.facets, "the store's facets still filter on the store").not.toBeNull();

    walker.more();
    await settle();
    expect(walker.atEnd()).toBe(true);
    const all = slots(walker);
    expect(all.slice(0, pageOne.length), "page one where it was").toEqual(pageOne);
    expect(all.length).toBe(2 * HISTORY_PAGE_ROWS - 5);
    const keys = all.map((id) => conversationKeyOf(fake.rows.find((m) => m.id === id)!));
    expect(new Set(keys).size, "no conversation twice").toBe(keys.length);
    expect(all.filter((id) => b.includes(id))).toEqual([b[0]]);
    expect(walker.info()?.total).toBe(all.length);
    expect(walker.info()?.totalExact, "exact at the walk's end").toBe(true);
  });

  it("an older store's facets stay with their counts unsaid, so a sender picked there filters on the store", async () => {
    const fake = new FakeStore(ROWS, { perLetter: true });
    const walker = new StoreSearchWalker(await fake.engine());
    walker.start({ query: "invoice", sort: "date_desc" }, () => [], 0);
    await settle();
    const info = walker.info()!;
    expect(info.grouped).toBe(false);
    expect(info.facetsExact).toBe(false);
    expect(info.facets?.sender.length, "the senders the store found").toBeGreaterThan(0);
    expect(fake.searched, "no summary for a store that counts letters").not.toContain("summary");
    // At the walk's end the count of rows is exact; the facets still count letters, said so.
    walker.more();
    await settle();
    expect(walker.atEnd()).toBe(true);
    expect(walker.info()?.totalExact).toBe(true);
    expect(walker.info()?.facetsExact).toBe(false);
    expect(walker.info()?.facets).not.toBeNull();
  });

  it("asks one row per conversation and reads the store's count of them, the page, the estimate and the summary", async () => {
    const fake = new FakeStore(ROWS);
    const engine = await fake.engine();
    const walker = new StoreSearchWalker(engine);
    walker.start({ query: "invoice", sort: "date_desc" }, () => [], 0);
    await settle();
    expect(fake.searchedWith.length).toBeGreaterThanOrEqual(2);
    expect(fake.searchedWith.every((o) => o.group === "conversation")).toBe(true);
    const info = walker.info()!;
    expect(info.grouped).toBe(true);
    expect(info.total).toBe(100);
    expect(info.totalExact).toBe(true);
    expect(info.facets).not.toBeNull();
  });

  it("no two drawn rows share a conversation, down past the page cache, back to the top and on again", async () => {
    // 10,000 rows, 500 matches over ten pages; the first 400 matches come in pairs that share a thread, spread over eight pages.
    const fake = new FakeStore(10_000, { perLetter: true });
    let k = 0;
    fake.rows = fake.rows.map((m) => (m.subject.includes("invoice") && k < 400 ? { ...m, threadId: `t-${(k++) % 200}` } : m));
    const engine = await fake.engine();
    const walker = new StoreSearchWalker(engine);
    walker.start({ query: "invoice", sort: "date_desc" }, () => [], 0);
    await settle();
    const drawnUnique = (step: string): void => {
      const keys: string[] = [];
      for (let i = 0; i < walker.length(); i++) {
        const row = walker.rowAt(i);
        if (row !== null && row !== "gone") keys.push(searchConversationKeyOf(row));
      }
      expect(new Set(keys).size, step).toBe(keys.length);
    };
    for (let guard = 0; guard < 40 && !walker.atEnd(); guard++) {
      const end = walker.length();
      walker.want(Math.max(0, end - 20), end);
      walker.more();
      await settle(4);
      drawnUnique(`down to ${walker.length()}`);
    }
    expect(walker.atEnd()).toBe(true);
    expect(walker.length(), "one row per paired thread plus the single letters").toBe(300);
    const firstWay = Array.from({ length: walker.length() }, (_, i) => walker.rowAt(i));
    walker.want(0, 20);
    await settle();
    drawnUnique("back at the top");
    walker.want(150, 170);
    await settle();
    drawnUnique("the middle again");
    walker.want(280, 300);
    await settle();
    drawnUnique("the end again");
    for (const i of [0, 10, 160, 290]) {
      const row = walker.rowAt(i);
      if (row !== null && row !== "gone") expect(row.id, `slot ${i} holds the row it held`).toBe((firstWay[i] as EngineMessage).id);
    }
  });

  it("under relevance the device's conversation keeps its place, drawn by the store's row for it", async () => {
    const fake = new FakeStore(ROWS, { perLetter: true });
    const { a, b } = threaded(fake);
    const engine = await fake.engine();
    const walker = new StoreSearchWalker(engine);
    // The device drew thread B by a member the store's page does not lead with; then a letter of thread A.
    walker.start({ query: "invoice" }, () => ["thread-b", "thread-a"], 0);
    await settle();
    const first = slots(walker);
    expect(first.slice(0, 2)).toEqual([b[0], a[0]]);
    expect(first.length).toBe(HISTORY_PAGE_ROWS - 2);
    const keys = first.map((id) => conversationKeyOf(fake.rows.find((m) => m.id === id)!));
    expect(new Set(keys).size).toBe(keys.length);
  });
});
