/**
 * A PAGE THAT REPEATS A LETTER KEEPS ITS FIRST HIT: hidden rows are positions within the raw page,
 * not ids, so a repeat hides the copy after it, never the one above.
 */
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import { PagedWalk, type OhmailEngine, type PageAnswer } from "../src/index.js";

/** One raw page as both the answer and the cache, folded on a row's first letter. */
async function landedPage(ids: readonly string[]): Promise<{ walk: PagedWalk<string>; items: EngineMessage[]; refilled: () => void }> {
  const items = ids.map((id) => ({ id } as unknown as EngineMessage));
  let rev = 0;
  let revision = 0;
  const engine = { storePagesRevision: () => revision, storePageRow: (m: EngineMessage) => m } as unknown as OhmailEngine;
  const walk = new PagedWalk<string>(engine, {
    ask: async (): Promise<PageAnswer<string>> => ({ state: "ready", items, next: null }),
    peek: () => items,
    foldKey: (m) => m.id[0]!,
  }, { clock: () => 0, rev: () => rev, changed: () => { rev += 1; } });
  walk.fetch(0, null, "down");
  await Promise.resolve();
  return { walk, items, refilled: () => { revision += 1; rev += 1; } };
}

function idsAt(walk: PagedWalk<string>, n: number): (string | null)[] {
  return Array.from({ length: n }, (_, i) => {
    const r = walk.rowAt(i);
    return r === null || r === "gone" ? null : r.id;
  });
}

describe("a page that repeats a letter keeps its first hit", () => {
  it("one repeat: the list ends where its rows are, the first copy stands", async () => {
    const { walk, items } = await landedPage(["a", "a", "b"]);
    expect(walk.reached, "two rows, not three").toBe(2);
    expect(walk.end).toBe(2);
    expect(idsAt(walk, 3)).toEqual(["a", "b", null]);
    expect(walk.rowAt(0), "the first copy's own row, not the one below").toBe(items[0]);
  });

  it("two repeats: the same", async () => {
    const { walk, items } = await landedPage(["a", "a", "a", "b"]);
    expect(walk.reached).toBe(2);
    expect(walk.end).toBe(2);
    expect(idsAt(walk, 3)).toEqual(["a", "b", null]);
    expect(walk.rowAt(0)).toBe(items[0]);
  });

  it("keeps the letters below when the same page is read again without the folded one", async () => {
    // The engine's cache of a page is shared: another walk may fill it anew.
    const { walk, items, refilled } = await landedPage(["a1", "a2", "b"]);
    expect(idsAt(walk, 3)).toEqual(["a1", "b", null]);
    items.splice(1, 1);
    refilled();
    expect(idsAt(walk, 3)).toEqual(["a1", "b", null]);
  });

  it("control: distinct letters keep every row, in order", async () => {
    const { walk, items } = await landedPage(["a", "b", "c"]);
    expect(idsAt(walk, 3)).toEqual(["a", "b", "c"]);
    expect(walk.end).toBe(3);
    expect(walk.rowAt(0)).toBe(items[0]);
  });
});