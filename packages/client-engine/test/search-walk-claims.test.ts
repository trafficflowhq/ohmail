/**
 * A search folds conversations over its pages: each one stands once, at the first page that shows it. These read a page
 * again with other contents, as an evicted page comes back after the mail changed, and hold the walk to that rule.
 */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { PagedWalk, type OhmailEngine, type PageAnswer } from "../src/index.js";

/** The rows of each page by its number, a row written `key-number`; page n leads to page n + 1. */
function folded(pages: string[][]) {
  const cache = new Map<number, EngineMessage[]>();
  let cacheRev = 0;
  let rev = 0;
  let asked = 0;
  /** While set, answers wait here and come in the order the test lets them. */
  let held: { at: number; answer: () => void }[] | null = null;
  const engine = {
    storePagesRevision: () => cacheRev,
    storePageRow: (m: EngineMessage) => m,
  } as unknown as OhmailEngine;
  const walk = new PagedWalk<number>(
    engine,
    {
      ask: async (a): Promise<PageAnswer<number>> => {
        const at = a ?? 0;
        asked += 1;
        if (held !== null) await new Promise<void>((answer) => { held!.push({ at, answer }); });
        const items = pages[at]!.map((id) => ({ id }) as EngineMessage);
        cache.set(at, items);
        cacheRev += 1;
        return { state: "ready", items, next: at + 1 < pages.length ? at + 1 : null };
      },
      peek: (a) => cache.get(a ?? 0),
      foldKey: (m) => m.id.split("-")[0]!,
    },
    { clock: () => 0, rev: () => rev, changed: () => { rev += 1; } },
  );
  const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  const drain = async (): Promise<void> => {
    await settle(); // an answer on its way lands before the list is read
    for (let i = 0; i < 80; i++) {
      const gap = Array.from({ length: walk.reached }, (_, k) => k).find((k) => walk.rowAt(k) === null);
      if (gap !== undefined) walk.want(gap, gap + 1);
      else if (walk.atBound) walk.further();
      else if (walk.end === null) walk.more();
      else return;
      await settle();
    }
    throw new Error("the walk does not come to an end");
  };
  return {
    walk,
    drain,
    asked: () => asked,
    /** From here on answers wait until they are let go: every one, or those of one page. */
    hold: () => { held = []; },
    waiting: () => (held ?? []).map(({ at }) => at),
    letGo: async (page?: number) => {
      const go = (held ?? []).filter(({ at }) => page === undefined || at === page);
      held = (held ?? []).filter((one) => !go.includes(one));
      for (const { answer } of go) answer();
      await settle();
    },
    /** Two pages leave the cache and are asked at once; their answers land in the order given by `first`. */
    both: async (one: [at: number, slot: number], two: [at: number, slot: number], first: number) => {
      cache.delete(one[0]);
      cache.delete(two[0]);
      cacheRev += 1;
      held = [];
      walk.fetch(one[1], one[0] === 0 ? null : one[0], "up");
      walk.fetch(two[1], two[0], "down");
      const waiting = held;
      held = null;
      waiting.sort((a, b) => Number(b.at === first) - Number(a.at === first));
      for (const { answer } of waiting) answer();
      await settle();
    },
    evict: (at: number) => { cache.delete(at); cacheRev += 1; },
    /** Page `at` leaves the cache and is read again from its first row's slot; nothing else is asked for. */
    again: async (at: number, slot: number) => {
      cache.delete(at);
      cacheRev += 1;
      walk.want(slot, slot + 1);
      await settle();
    },
    shown: () => Array.from({ length: walk.reached }, (_, k) => {
      const row = walk.rowAt(k);
      return row === null || row === "gone" ? String(row) : row.id;
    }),
  };
}

const keyOf = (id: string): string => id.split("-")[0]!;

/** The rows each page shows: a conversation at its first row, down the pages in order. */
function shownBy(pages: string[][]): string[][] {
  const seen = new Set<string>();
  return pages.map((page) => page.filter((id) => !seen.has(keyOf(id)) && seen.add(keyOf(id))));
}

/** What the list has to read. */
const firstOfEach = (pages: string[][]): string[] => shownBy(pages).flat();

async function begun(pages: string[][]) {
  const f = folded(pages);
  f.walk.fetch(0, null, "down");
  await f.drain();
  expect(f.shown()).toEqual(firstOfEach(pages));
  return f;
}

describe("a search page read again with other contents", () => {
  it("takes a conversation from a page below, and the list holds it once", async () => {
    const pages = [["a-1", "x-1"], ["b-1"]];
    const f = await begun(pages);
    pages[0] = ["b-2", "x-1"];
    f.evict(0);
    await f.drain();
    expect(f.shown()).toEqual(["b-2", "x-1"]);
    expect([f.walk.reached, f.walk.end]).toEqual([2, 2]);
  });

  it("gives up a conversation that a wholly hidden page still holds", async () => {
    const pages = [["a-1", "x-1"], ["a-2"], ["b-1"]];
    const f = await begun(pages);
    pages[0] = ["c-1", "x-1"];
    f.evict(0);
    await f.drain();
    expect(f.shown()).toEqual(["c-1", "x-1", "a-2", "b-1"]);
    expect([f.walk.reached, f.walk.end]).toEqual([4, 4]);
  });

  it("keeps every row above the first page that is concerned", async () => {
    const pages = [["a-1"], ["b-1"], ["a-2", "c-1"]];
    const f = await begun(pages);
    pages[0] = ["x-1"];
    await f.again(0, 0);
    expect(f.walk.rowAt(1), "the row between them never goes blank").toMatchObject({ id: "b-1" });
    await f.drain();
    expect(f.shown()).toEqual(["x-1", "b-1", "a-2", "c-1"]);
  });

  it("forgets what a page hid once that page no longer holds it", async () => {
    const pages = [["a-1"], ["a-2", "b-1"], ["c-1"]];
    const f = await begun(pages);
    pages[1] = ["b-1"];
    await f.again(1, 1);
    pages[0] = ["x-1"];
    const before = f.asked();
    await f.again(0, 0);
    expect(f.shown()).toEqual(["x-1", "b-1", "c-1"]);
    expect(f.asked() - before, "page one alone").toBe(1);
  });

  it("goes on from the right one of two wholly hidden pages at one slot", async () => {
    const pages = [["a-1", "b-1"], ["a-2"], ["b-2"], ["c-1"]];
    const f = await begun(pages);
    pages[0] = ["a-1", "x-1"];
    const before = f.asked();
    await f.again(0, 0);
    await f.drain();
    expect(f.shown()).toEqual(["a-1", "x-1", "b-2", "c-1"]);
    expect(f.asked() - before, "page one, then from the page that hid it").toBe(3);
    // The page above lands once more: the slot keeps the cursor it goes on by.
    await f.again(0, 0);
    await f.again(2, 2);
    expect(f.shown()).toEqual(["a-1", "x-1", "b-2", "c-1"]);
  });

  it("counts a page above that is still being read when the list is cut below it", async () => {
    for (const first of [2, 0]) {
      const pages = [["a-1"], ["b-1"], ["c-1"], ["c-2", "d-1"]];
      const f = await begun(pages);
      pages[0] = ["c-0"];
      pages[2] = ["e-1"];
      await f.both([0, 0], [2, 2], first);
      await f.drain();
      expect(f.shown(), `page ${first} answers first`).toEqual(["c-0", "b-1", "e-1", "d-1"]);
      expect(f.walk.end).toBe(4);
    }
  });

  /** The list asks for the rows on screen after every change of the walk, as its window does (`store-pass.ts`). */
  const looking = async (f: Awaited<ReturnType<typeof begun>>, from: number, to: number, turns: number) => {
    for (let i = 0; i < turns; i++) {
      f.walk.want(from, Math.min(to, f.walk.reached));
      f.walk.more();
      await f.letGo();
    }
  };

  it("still reads a row above the cut that was waiting for its turn", async () => {
    const pages = [["a-1"], ["b-1"], ["c-1"]];
    const f = await begun(pages);
    pages[0] = ["c-0"];
    f.evict(0);
    f.evict(1);
    f.hold();
    f.walk.want(0, 1);
    f.walk.want(1, 2);
    await looking(f, 0, 2, 5);
    expect(f.shown()).toEqual(["c-0", "b-1"]);
  });

  it("goes on below while a page above never answers", async () => {
    const pages = [["a-1"], ["b-1"], ["c-1"]];
    const f = await begun(pages);
    pages[1] = ["b-1", "d-1"];
    f.evict(0);
    f.evict(1);
    f.hold();
    f.walk.want(1, 3);
    f.walk.want(0, 1);
    await f.letGo(1);
    f.walk.more();
    expect(f.waiting()).toContain(2);
    await f.letGo(2);
    expect(f.shown()).toEqual(["null", "b-1", "d-1", "c-1"]);
    await looking(f, 0, 3, 3);
    expect(f.shown()).toEqual(["a-1", "b-1", "d-1", "c-1"]);
  });

  it("counts an empty page once towards the pages it looks through", async () => {
    const pages = [["a-1"], ["b-1"], ["c-1"], ["d-1"], ["e-1"], ["f-1"], ["g-1"]];
    const f = await begun(pages);
    for (const at of [1, 2, 3, 4]) pages[at] = [];
    f.evict(0);
    f.evict(1);
    f.hold();
    f.walk.want(1, 3);
    f.walk.want(0, 1);
    await f.letGo(1);
    await f.letGo(0);
    await looking(f, 0, 2, 8);
    expect(f.walk.atBound, "four empty pages are fewer than the walk looks through").toBe(false);
    expect(f.shown()).toEqual(["a-1", "f-1", "g-1"]);
  });

  it("reads the other rows on screen while a page above never answers", async () => {
    const pages = [["a-1"], ["b-1"], ["c-1"], ["d-1"]];
    const f = await begun(pages);
    pages[2] = ["c-1", "e-1"];
    for (const at of [0, 1, 2]) f.evict(at);
    f.hold();
    f.walk.want(2, 4);
    f.walk.want(0, 3);
    await f.letGo(2);
    for (let i = 0; i < 5; i++) {
      f.walk.want(0, 3);
      f.walk.more();
      for (const at of [1, 3]) await f.letGo(at);
    }
    expect(f.shown()).toEqual(["null", "b-1", "c-1", "e-1", "d-1"]);
  });

  it("keeps an answer above the cut that comes in the same turn, while another page never answers", async () => {
    const pages = [["a-1"], ["b-1"], ["c-1"], ["d-1"]];
    const f = await begun(pages);
    pages[2] = ["c-1", "e-1"];
    for (const at of [0, 1, 2]) f.evict(at);
    f.hold();
    f.walk.fetch(2, 2, "down");
    f.walk.fetch(1, 1, "up");
    f.walk.want(0, 2);
    await Promise.all([f.letGo(2), f.letGo(1)]);
    for (let i = 0; i < 5; i++) {
      f.walk.want(0, 2);
      f.walk.more();
      await f.letGo(3);
    }
    expect(f.shown()).toEqual(["null", "b-1", "c-1", "e-1", "d-1"]);
  });

  it("reads every wanted page above a cut", async () => {
    const pages = [["a-1"], ["b-1"], ["c-1"], ["d-1"], ["a-2", "e-1"]];
    const f = await begun(pages);
    pages[0] = ["x-1"];
    for (const at of [0, 2, 3]) f.evict(at);
    f.hold();
    f.walk.want(3, 4);
    f.walk.want(0, 4);
    await f.letGo(0);
    await looking(f, 0, 6, 8);
    expect(f.shown()).toEqual(["x-1", "b-1", "c-1", "d-1", "a-2", "e-1"]);
  });

  it("reads nothing below again when its conversations concern no other page", async () => {
    const pages = [["a-1", "x-1"], ["b-1"], ["c-1"]];
    const f = await begun(pages);
    const before = f.asked();
    pages[0] = ["d-1", "x-1"];
    f.evict(0);
    await f.drain();
    expect(f.shown()).toEqual(["d-1", "x-1", "b-1", "c-1"]);
    expect(f.asked() - before, "page one alone").toBe(1);
  });

  it("agrees with a plain reading of the pages after any order of evictions and changes", async () => {
    let state = 20261228;
    const random = (below: number): number => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return (state >>> 8) % below;
    };
    let row = 0;
    const page = (): string[] =>
      Array.from({ length: 1 + random(3) }, () => `${"abcdefghijkl"[random(12)]}-${(row += 1)}`);
    for (let round = 0; round < 200; round++) {
      const pages = Array.from({ length: 8 }, page);
      const f = await begun(pages);
      for (let step = 0; step < 12; step++) {
        const at = random(8);
        // Only a page with a row on screen can be asked again by a person who scrolls to it.
        const first = firstOfEach(pages);
        const slot = first.findIndex((id) => pages[at]!.includes(id));
        if (slot < 0) continue;
        const old = shownBy(pages);
        if (random(3) > 0) pages[at] = page();
        const now = shownBy(pages);
        await f.again(at, slot);
        // As many rows as before: the pages up to the first one that shows something else stay drawn.
        if (now[at]!.length === old[at]!.length) {
          const same = now.findIndex((rows, n) => n > at && rows.join() !== old[n]!.join());
          const stays = now.slice(0, same < 0 ? now.length : same).flat();
          expect(f.shown().slice(0, stays.length), `round ${round}, step ${step}: a row above went blank`).toEqual(stays);
        }
        await f.drain();
        expect(f.shown(), `round ${round}, step ${step}, page ${at}`).toEqual(firstOfEach(pages));
        expect(f.walk.end).toBe(f.walk.reached);
      }
    }
  });

  it("agrees with a plain reading when two pages change and are read at once, whichever answers first", async () => {
    let state = 1228;
    const random = (below: number): number => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return (state >>> 8) % below;
    };
    let row = 0;
    const page = (): string[] =>
      Array.from({ length: 1 + random(3) }, () => `${"abcdefghijkl"[random(12)]}-${(row += 1)}`);
    for (let round = 0; round < 400; round++) {
      const pages = Array.from({ length: 8 }, page);
      const f = await begun(pages);
      for (let step = 0; step < 6; step++) {
        const shown = shownBy(pages);
        const slotOf = (at: number): number => shown.slice(0, at).flat().length;
        const seen = shown.flatMap((rows, at) => (rows.length > 0 ? [at] : []));
        const one = seen[random(seen.length)]!;
        const two = seen[random(seen.length)]!;
        if (one >= two) continue;
        const slots = [slotOf(one), slotOf(two)] as const;
        if (random(3) > 0) pages[one] = page();
        if (random(3) > 0) pages[two] = page();
        await f.both([one, slots[0]], [two, slots[1]], random(2) === 0 ? one : two);
        await f.drain();
        expect(f.shown(), `round ${round}, step ${step}: pages ${one} and ${two}`).toEqual(firstOfEach(pages));
        expect(f.walk.end).toBe(f.walk.reached);
      }
    }
  });

  it("holds each conversation once and comes to its end, however pages, answers and the window mix", async () => {
    let state = 58;
    const random = (below: number): number => {
      state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
      return (state >>> 8) % below;
    };
    let row = 0;
    const page = (): string[] => Array.from({ length: random(4) }, () => `${"abcdefghij"[random(10)]}-${(row += 1)}`);
    for (let round = 0; round < 300; round++) {
      const pages = Array.from({ length: 7 }, () => [`${"abcdefghij"[random(10)]}-${(row += 1)}`, ...page()]);
      const f = await begun(pages);
      f.hold();
      let top = 0;
      for (let step = 0; step < 25; step++) {
        const does = random(6);
        if (does === 0) f.evict(random(7));
        else if (does === 1) {
          const at = random(7);
          pages[at] = page();
          f.evict(at);
        } else if (does === 2) top = random(Math.max(1, f.walk.reached));
        else if (does === 3) f.walk.more();
        else {
          const waiting = f.waiting();
          if (waiting.length > 0) await f.letGo(waiting[random(waiting.length)]);
        }
        f.walk.want(top, Math.min(top + 3, f.walk.reached));
        const ids = f.shown().filter((id) => id !== "null");
        expect(new Set(ids.map(keyOf)).size, `round ${round}, step ${step}: ${ids.join()}`).toBe(ids.length);
      }
      // The person rests, and every answer comes.
      for (let i = 0; i < 60 && (f.walk.end === null || f.shown().includes("null")); i++) {
        f.walk.want(Math.max(0, f.shown().indexOf("null")), f.walk.reached);
        if (f.walk.atBound) f.walk.further();
        f.walk.more();
        await f.letGo();
      }
      expect(f.shown(), `round ${round}: a row stays blank`).not.toContain("null");
      expect(f.walk.end, `round ${round}: the walk stops`).toBe(f.walk.reached);
    }
  });
});
