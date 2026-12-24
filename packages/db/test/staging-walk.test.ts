import { expect, it } from "vitest";
import { makeSupabaseStagingStorage, reconcileStagingOrphans } from "../src/attachment-staging.js";

/**
 * THE BUCKET IS WALKED WHOLE. The store lists one folder level at a time, by offset, and a folder is there only while
 * something is in it. So a page boundary in one account, or a delete between two pages, must not hide another account.
 */
const OLD = new Date("2026-01-01");
const NOW = new Date("2026-02-01");
const uuid = (n: number, m = 0): string => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-${m.toString(16).padStart(12, "0")}`;

/** The store's own list and delete answers over a set of paths. */
function bucket(paths: string[]) {
  const held = new Set(paths);
  const store = makeSupabaseStagingStorage({ url: "https://store.test", serviceKey: "key", bucket: "staging" }, (async (url: string, init: RequestInit) => {
    const ask = JSON.parse(String(init.body)) as { prefix: string; prefixes: string[]; limit: number; offset: number };
    if (init.method === "DELETE") { for (const path of ask.prefixes) held.delete(path); return Response.json([]); }
    expect(url).toContain("/object/list/");
    const under = ask.prefix === "" ? "" : `${ask.prefix}/`;
    const entries = new Map<string, boolean>();
    for (const path of held) {
      if (!path.startsWith(under)) continue;
      const [name, ...more] = path.slice(under.length).split("/");
      entries.set(name!, more.length === 0);
    }
    return Response.json([...entries].sort(([a], [b]) => (a < b ? -1 : 1)).slice(ask.offset, ask.offset + ask.limit)
      .map(([name, file]) => (file ? { name, id: name, updated_at: OLD.toISOString(), metadata: { size: 1 } } : { name, id: null })));
  }) as unknown as typeof fetch);
  return { held, store };
}

async function walked(paths: string[]): Promise<Set<string>> {
  const { store } = bucket(paths);
  const seen = new Set<string>();
  for (let cursor: string | null = null; ;) {
    const page = await store.list!(cursor, 200);
    for (const o of page.objects) seen.add(o.objectPath);
    if (page.cursor === null) return seen;
    cursor = page.cursor;
  }
}

it.each([
  ["one account holds exactly one page", Array.from({ length: 199 }, (_, n) => `${uuid(250)}/${uuid(1, n)}`)],
  ["another path holds more folders than one page", Array.from({ length: 201 }, (_, n) => `${uuid(250)}x/${uuid(n)}/${uuid(1)}/0`)],
])("names the files of all 500 accounts when %s", async (_, beside) => {
  const own = Array.from({ length: 500 }, (_, n) => `${uuid(n)}/${uuid(n, 9_999)}`);
  const seen = await walked([...own, ...beside]);
  expect(own.filter((path) => !seen.has(path))).toEqual([]);
}, 30_000);

it("removes what no ticket names from all 500 accounts in one run, and only that", async () => {
  const lost = Array.from({ length: 500 }, (_, n) => `${uuid(n)}/${uuid(n)}`);
  const many = Array.from({ length: 450 }, (_, n) => `${uuid(700)}/${uuid(700, n + 1)}`);
  const live = `${uuid(3)}/${uuid(9_000)}`;
  const { held, store } = bucket([...lost, ...many, live]);
  const run = await reconcileStagingOrphans({
    storage: store, now: NOW, ticketsPresent: async (ids) => new Set(ids.filter((id) => id === uuid(9_000))),
  });
  expect([...held]).toEqual([live]);
  expect(run).toMatchObject({ scanned: 951, orphans: 950, deleted: 950, complete: true });
}, 30_000);

/**
 * ONE FOLDER THAT CANNOT BE LISTED costs only its own account. The walk pages over account
 * folders; a store that refuses to list one of them used to throw out of the whole pass before
 * ANYTHING was deleted, so one unreadable folder kept every other account's old files for ever.
 * The walk ends at the folder that cannot be read instead: the pages that completed still delete
 * what they found, and the failure is reported as before — the same error, thrown.
 */
const folderA = uuid(1);
const folderB = uuid(2);
const folderC = uuid(3);
const orphanA = `${folderA}/${uuid(11)}`;
const liveA = `${folderA}/${uuid(12)}`;
const orphanB = `${folderB}/${uuid(21)}`;
const liveB = `${folderB}/${uuid(22)}`;
const orphanC = `${folderC}/${uuid(31)}`;

/** The failure tests' store: the bucket above, except that listing folder C fails with `failure`. */
function bucketWhereFolderFails(paths: string[], failFolder: string, failure: Error) {
  const held = new Set(paths);
  const store = makeSupabaseStagingStorage({ url: "https://store.test", serviceKey: "key", bucket: "staging" }, (async (url: string, init: RequestInit) => {
    const ask = JSON.parse(String(init.body)) as { prefix: string; prefixes: string[]; limit: number; offset: number };
    if (init.method === "DELETE") { for (const path of ask.prefixes) held.delete(path); return Response.json([]); }
    expect(url).toContain("/object/list/");
    if (ask.prefix === failFolder) throw failure;
    const under = ask.prefix === "" ? "" : `${ask.prefix}/`;
    const entries = new Map<string, boolean>();
    for (const path of held) {
      if (!path.startsWith(under)) continue;
      const [name, ...more] = path.slice(under.length).split("/");
      entries.set(name!, more.length === 0);
    }
    return Response.json([...entries].sort(([a], [b]) => (a < b ? -1 : 1)).slice(ask.offset, ask.offset + ask.limit)
      .map(([name, file]) => (file ? { name, id: name, updated_at: OLD.toISOString(), metadata: { size: 1 } } : { name, id: null })));
  }) as unknown as typeof fetch);
  return { held, store };
}

/** The failure tests' judge: only the tickets uuid(12) and uuid(22) have rows. */
const liveTickets = new Set([uuid(12), uuid(22)]);
const ticketsPresentOfLive = async (ids: readonly string[]): Promise<Set<string>> =>
  new Set(ids.filter((id) => liveTickets.has(id)));

it("one folder that cannot be listed costs only its own account, and the failure is still reported", async () => {
  const failure = new Error("the store refuses to list folder " + folderC);
  const { held, store } = bucketWhereFolderFails(
    [orphanA, liveA, orphanB, liveB, orphanC], folderC, failure);
  const run = reconcileStagingOrphans({
    storage: store, now: NOW, ticketsPresent: ticketsPresentOfLive,
  });
  await expect(run).rejects.toBe(failure);
  expect([...held].sort()).toEqual([liveA, liveB, orphanC].sort());
});

it("the same failure on a dry run removes nothing and still reports it", async () => {
  const failure = new Error("the store refuses to list folder " + folderC);
  const { held, store } = bucketWhereFolderFails(
    [orphanA, liveA, orphanB, liveB, orphanC], folderC, failure);
  const run = reconcileStagingOrphans({
    storage: store, now: NOW, dryRun: true, ticketsPresent: ticketsPresentOfLive,
  });
  await expect(run).rejects.toBe(failure);
  expect([...held].sort()).toEqual([orphanA, orphanB, orphanC, liveA, liveB].sort());
});

it("an upload that takes an old path while the walk goes on keeps its bytes", async () => {
  const { held, store } = bucketWhereFolderFails([orphanA, liveA, orphanB, liveB], "nobody", new Error("not reached"));
  let asked = 0;
  // The first answer is the walk's; by the second one a ticket stands for A's old file again.
  const run = await reconcileStagingOrphans({
    storage: store, now: NOW,
    ticketsPresent: async (ids) => {
      asked += 1;
      const present = await ticketsPresentOfLive(ids);
      if (asked > 2 && ids.includes(orphanA.split("/")[1]!)) present.add(orphanA.split("/")[1]!);
      return present;
    },
  });
  expect(asked, "nobody asked again before deleting").toBeGreaterThan(2);
  expect([...held].sort()).toEqual([orphanA, liveA, liveB].sort());
  expect(run).toMatchObject({ orphans: 1, deleted: 1, complete: true });
});
