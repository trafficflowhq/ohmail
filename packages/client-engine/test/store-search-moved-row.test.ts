/**
 * A SEARCH ROW KEEPS ITS PLACE WHILE ITS LETTER MOVES. A letter in a held folder stands alone in Search, one in any
 * other place stands for its conversation. So a move to Screened out, or back, changes what the letter is keyed by:
 * the row on screen is found by its letter and stays.
 */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { StoreSearchWalker, searchConversationKeyOf } from "../src/index.js";
import { FakeStore, settle } from "./helpers/fake-store.js";

const SCREENED = "ohmail/Screened";
const NEWS = "ohmail/News";

/** Twelve letters that match, each in a conversation of its own, all in one place. */
async function answered(folder: string, device: (keys: string[]) => string[] = () => []) {
  const fake = new FakeStore(240);
  fake.rows = fake.rows.map((m, n) => ({ ...m, folder, threadId: `thread-${n}` }));
  const engine = await fake.engine();
  const keys = fake.rows.filter((m) => m.subject?.startsWith("invoice")).map(searchConversationKeyOf);
  const walker = new StoreSearchWalker(engine);
  walker.start({ query: "invoice", sort: "relevance" }, () => device(keys), 0);
  await settle();
  expect(walker.state()).toBe("ready");
  return { fake, engine, walker };
}

const rows = (walker: StoreSearchWalker) =>
  Array.from({ length: walker.length() }, (_, i) => walker.rowAt(i) as EngineMessage | "gone" | null);
const ids = (walker: StoreSearchWalker) => rows(walker).map((m) => (m === null || m === "gone" ? m : m.id));

describe("a search row whose letter moves", () => {
  for (const [from, to] of [[NEWS, SCREENED], [SCREENED, NEWS]] as const) {
    it(`stays in its place from ${from} to ${to}`, async () => {
      const { engine, walker } = await answered(from);
      const before = ids(walker);
      expect(before).toHaveLength(12);
      for (const id of before.slice(0, 8)) await engine.mutate({ kind: "move", messageId: id as string, folder: to });
      await engine.syncOnce();
      await settle();
      expect(ids(walker)).toEqual(before);
      expect(rows(walker).map((m) => (m as EngineMessage).folder)).toEqual([
        ...Array<string>(8).fill(to),
        ...Array<string>(4).fill(from),
      ]);
    });
  }

  it("keeps the order of the first paint, also where page one is read again", async () => {
    const { engine, walker } = await answered(NEWS, (keys) => [...keys].reverse());
    const before = ids(walker);
    expect(before[0]).not.toBe([...before].sort().reverse()[0]);
    for (const id of before.slice(0, 5)) await engine.mutate({ kind: "move", messageId: id as string, folder: SCREENED });
    await engine.syncOnce();
    await settle();
    expect(ids(walker)).toEqual(before);
    engine.resetStorePages();
    walker.want(0, 12);
    await settle();
    expect(ids(walker)).toEqual(before);
  });

  /** Matches 0 and 1 are two letters of one conversation, the ones named stand in Screened out. */
  async function pair(screened: number[]) {
    const fake = new FakeStore(240);
    fake.rows = fake.rows.map((m, n) => ({
      ...m,
      threadId: `thread-${n === 20 ? 0 : n}`,
      folder: screened.includes(n / 20) ? SCREENED : NEWS,
    }));
    const engine = await fake.engine();
    const walker = new StoreSearchWalker(engine);
    walker.start({ query: "invoice", sort: "relevance" }, () => [], 0);
    await settle();
    const back = async (n: number) => {
      await engine.mutate({ kind: "move", messageId: fake.rows[n * 20]!.id, folder: NEWS });
      await engine.syncOnce();
      await settle();
    };
    return { fake, engine, walker, back };
  }

  it.each([[[0]], [[1]], [[0, 1]]])("a conversation let back in stands once, at its first place: %j", async (screened) => {
    const { fake, walker, back } = await pair(screened);
    expect(ids(walker)).not.toContain("gone");
    for (const n of screened) await back(n);
    expect(ids(walker).slice(0, 3)).toEqual([fake.rows[0]!.id, "gone", fake.rows[40]!.id]);
  });

  it("the same across two pages, and the other letter takes the place where the first is deleted", async () => {
    const fake = new FakeStore(1_400);
    fake.rows = fake.rows.map((m, n) => ({
      ...m,
      threadId: `thread-${n === 1_020 ? 0 : n}`,
      folder: n === 0 || n === 1_020 ? SCREENED : NEWS,
    }));
    const [first, other] = [fake.rows[0]!.id, fake.rows[1_020]!.id];
    const engine = await fake.engine();
    const walker = new StoreSearchWalker(engine);
    walker.start({ query: "invoice", sort: "relevance" }, () => [], 0);
    await settle();
    walker.more();
    await settle();
    expect(ids(walker)).toHaveLength(70);
    for (const id of [other, first]) await engine.mutate({ kind: "move", messageId: id, folder: NEWS });
    await engine.syncOnce();
    await settle();
    expect(ids(walker)[0]).toBe(first);
    expect(ids(walker).filter((id) => id === "gone")).toHaveLength(1);
    expect(ids(walker)).not.toContain(other);
    await engine.mutate({ kind: "message_delete", messageId: first });
    await engine.syncOnce();
    await settle();
    expect(ids(walker)[0]).toBe("gone");
    expect(ids(walker)).toContain(other);
  });

  it("a letter let back in stands for its conversation where the other row was deleted", async () => {
    const { fake, engine, walker } = await pair([1]);
    await engine.mutate({ kind: "message_delete", messageId: fake.rows[0]!.id });
    const kept = fake.rows.find((m) => m.threadId === "thread-0")!;
    await engine.mutate({ kind: "move", messageId: kept.id, folder: NEWS });
    await engine.syncOnce();
    await settle();
    expect(ids(walker)).toContain(kept.id);
  });

  it("a deleted letter still leaves an empty place, and so does the place before the first row", async () => {
    const { engine, walker } = await answered(NEWS);
    expect(walker.rowAt(-1)).toBe("gone");
    const before = ids(walker);
    await engine.mutate({ kind: "message_delete", messageId: before[3] as string });
    await engine.syncOnce();
    await settle();
    expect(ids(walker)).toEqual(before.map((id, i) => (i === 3 ? "gone" : id)));
  });
});
