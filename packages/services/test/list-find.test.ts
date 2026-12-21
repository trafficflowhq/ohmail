import { beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { accountOfMailbox } from "@trafficflow/db";
import { mailboxFolders, mailboxes } from "@trafficflow/db";
import { searchIndexBackfillPass } from "@trafficflow/core/mail";
import { MessageService, SearchService, setFoldersEnabled, TRASH_FIND_WALK } from "../src/index.js";
import { makeCtx } from "./helpers.js";

/**
 * TRASH'S AND A FOLDER'S OWN FIELD ASK THE WHOLE LIST. Both lists page from the server, so their words are asked
 * there: a letter far past the first page is found on the first answer, a body word as Search finds it, and words
 * that find nothing answer an empty last page. Trash's letters are deleted, so no search arm reaches them: its walk
 * is bounded, and a walk that ends short of a page says where to go on.
 */
const svc = new MessageService();
const finder = new SearchService();
let world: Awaited<ReturnType<typeof makeCtx>>;
let otherBox: string;
let folderId: string;
const ids = new Map<string, string>();
/** The fixture's clock: every letter arrived before the first, every deletion counts back from the second. */
const ARRIVED = new Date(Date.UTC(2026, 6, 20, 9)).toISOString();
const DELETED = Date.UTC(2026, 6, 25, 12);

/** Letters named `key`, newest first by `n`: subject, sender and body as the test names them. */
async function letters(
  rows: Array<{ key: string; n: number; subject: string; body: string; box?: string; folder?: string }>,
): Promise<void> {
  for (const r of rows) {
    const box = r.box ?? world.mailboxId;
    const id = randomUUID();
    ids.set(r.key, id);
    await world.db.execute(sql`
      insert into messages (id, account_id, mailbox_id, body_hash, dedup_key, subject, from_address, date, unread,
        has_attachments, native_locator, to_addresses, cc_addresses)
      values (${id}::uuid, ${world.accountId}::uuid, ${box}::uuid, 'h', ${`find:${r.key}`}, ${r.subject},
        'lotte@kiesel.example', ${ARRIVED}::timestamptz - make_interval(hours => ${r.n}), false, false,
        jsonb_build_object('folder', ${r.folder ?? "INBOX"}::text, 'ref', ${`1:${r.n}`}::text), '[]'::jsonb, '[]'::jsonb)`);
    await world.db.execute(sql`insert into message_bodies (message_id, account_id, text)
      values (${id}::uuid, ${world.accountId}::uuid, ${r.body})`);
    await world.db.execute(sql`insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by)
      values (${id}::uuid, ${world.accountId}::uuid, ${r.folder ?? "INBOX"}, ${r.folder ?? "INBOX"}, 'external')`);
  }
}

/** Deleted in ohmail, the newest deletion first by `n`: tombstoned and filed into the mailbox's Trash. */
async function trash(keys: readonly string[]): Promise<void> {
  for (const [i, key] of keys.entries()) {
    const id = ids.get(key)!;
    const at = new Date(DELETED - i * 60_000);
    await world.db.execute(sql`update messages set deleted_at = ${at.toISOString()}::timestamptz where id = ${id}::uuid`);
    await world.db.execute(sql`update folder_state set desired_folder = 'Trash', trashed_from = 'INBOX',
      updated_at = ${at.toISOString()}::timestamptz where message_id = ${id}::uuid`);
  }
}

beforeAll(async () => {
  world = await makeCtx();
  await world.db.update(mailboxes).set({ trashFolder: "Trash" }).where(sql`id = ${world.mailboxId}::uuid`);
  const [box2] = await world.db.insert(mailboxes)
    .values({ accountId: world.accountId, provider: "imap", address: "zweit@kiesel.example", trashFolder: "Trash" }).returning();
  otherBox = box2!.id;

  // Trash: 70 deleted letters; the one that says "lantern" in its body was deleted first, so it is the oldest row,
  // past the first page of 50. Live mail says "lantern" too, and must never be listed in Trash.
  const trashed = Array.from({ length: 70 }, (_, i) => ({
    key: `t${i}`, n: i, subject: `Kiln notes ${i}`, body: i === 69 ? "The brass lantern goes back to the shelf." : "Glaze tests follow.",
  }));
  await letters([...trashed, { key: "live", n: 500, subject: "Lantern evening", body: "A lantern walk." }]);

  // A folder of 60 letters in this mailbox, the oldest about a rose; the same folder in another mailbox has one too.
  const filed = Array.from({ length: 60 }, (_, i) => ({
    key: `f${i}`, n: 1000 + i, subject: `Menu card ${i}`, folder: "Clients/Rosa",
    body: i === 59 ? "The rose in the corner, a little smaller please." : "Same paper as the others.",
  }));
  await letters([
    ...filed,
    { key: "elsewhere", n: 2000, subject: "Rose garden", body: "A rose.", box: otherBox, folder: "Clients/Rosa" },
    { key: "inbox-rose", n: 2001, subject: "Rose hips", body: "A rose tea." },
  ]);
  const built = await searchIndexBackfillPass({ db: world.db as never, accountId: world.accountId });
  expect(built.marked).toBe(true);

  await trash(trashed.map((t) => t.key));
  await setFoldersEnabled(world.ctx, true);
  const [f] = await world.db.insert(mailboxFolders).values({
    mailboxId: world.mailboxId, accountId: accountOfMailbox(world.mailboxId), folder: "Clients/Rosa",
    uidvalidity: 1n, uidnext: 1n, highestmodseq: 1n,
  }).returning();
  folderId = f!.id;
  await world.db.insert(mailboxFolders).values({
    mailboxId: otherBox, accountId: accountOfMailbox(otherBox), folder: "Clients/Rosa", uidvalidity: 1n, uidnext: 1n, highestmodseq: 1n,
  });
}, 120_000);

describe("Trash's field asks all of Trash", () => {
  it("a body word finds the letter deleted first, past the first page, and nothing that is not in Trash", async () => {
    const first = await svc.listTrash(world.ctx, { view: "trash" });
    expect(first.items.map((m) => m.id)).not.toContain(ids.get("t69"));
    const found = await svc.findInTrash(world.ctx, finder, { q: "lantern" });
    expect(found.items.map((m) => m.id)).toEqual([ids.get("t69")]);
    expect(found.nextCursor).toBeNull();
    // A row says what the list's row says: when it was deleted and where Restore puts it.
    expect(found.items[0]).toMatchObject({ subject: "Kiln notes 69", restoreTo: "INBOX" });
    expect(found.items[0]!.trashedAt).toBe(new Date(DELETED - 69 * 60_000).toISOString());
  });

  it("the start of a word finds it, as Search finds it", async () => {
    const found = await svc.findInTrash(world.ctx, finder, { q: "lant" });
    expect(found.items.map((m) => m.id)).toEqual([ids.get("t69")]);
  });

  it("words that find nothing answer an empty last page", async () => {
    expect(await svc.findInTrash(world.ctx, finder, { q: "zeppelin" })).toEqual({ items: [], nextCursor: null });
  });

  it("many matches page in Trash's order, newest deletion first, every one once", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await svc.findInTrash(world.ctx, finder, { q: "glaze", limit: 25, ...(cursor ? { cursor } : {}) });
      seen.push(...page.items.map((m) => m.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 69 }, (_, i) => ids.get(`t${i}`)));
  });

  it("refuses words longer than Search takes", async () => {
    await expect(svc.findInTrash(world.ctx, finder, { q: "a".repeat(400) })).rejects.toMatchObject({ httpStatus: 400 });
  });
});

describe("Trash's walk is bounded", () => {
  it("a walk that ends short of a page says where it stopped, and the next answer goes on from there", async () => {
    const big = await makeCtx();
    await big.db.update(mailboxes).set({ trashFolder: "Trash" }).where(sql`id = ${big.mailboxId}::uuid`);
    const n = TRASH_FIND_WALK + 30;
    await big.db.execute(sql`
      insert into messages (account_id, mailbox_id, body_hash, dedup_key, subject, from_address, date, unread, has_attachments,
        native_locator, to_addresses, cc_addresses)
      select ${big.accountId}::uuid, ${big.mailboxId}::uuid, 'h', 'walk:' || g, 'Note ' || g, 'lotte@kiesel.example',
        ${ARRIVED}::timestamptz - make_interval(hours => g), false, false,
        jsonb_build_object('folder', 'INBOX', 'ref', '1:' || g), '[]'::jsonb, '[]'::jsonb
      from generate_series(1, ${n}) g`);
    await big.db.execute(sql`insert into message_bodies (message_id, account_id, text)
      select id, account_id, case when dedup_key = ${`walk:${n}`} then 'the brass lantern' else 'glaze tests' end
      from messages where account_id = ${big.accountId}::uuid`);
    await big.db.execute(sql`insert into folder_state (message_id, account_id, desired_folder, observed_folder, last_set_by)
      select id, account_id, 'INBOX', 'INBOX', 'external' from messages where account_id = ${big.accountId}::uuid`);
    await searchIndexBackfillPass({ db: big.db as never, accountId: big.accountId });
    // Deleted in the order of `g`: the lantern letter (g = n) was deleted first, the oldest row of Trash.
    await big.db.execute(sql`update messages set deleted_at = ${new Date(DELETED).toISOString()}::timestamptz where account_id = ${big.accountId}::uuid`);
    await big.db.execute(sql`update folder_state set desired_folder = 'Trash',
      updated_at = ${new Date(DELETED).toISOString()}::timestamptz - make_interval(secs => substring(m.dedup_key from 6)::int)
      from messages m where m.id = folder_state.message_id and m.account_id = ${big.accountId}::uuid`);

    const first = await svc.findInTrash(big.ctx, finder, { q: "lantern" });
    expect(first.items).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    const next = await svc.findInTrash(big.ctx, finder, { q: "lantern", cursor: first.nextCursor! });
    expect(next.items.map((m) => m.subject)).toEqual([`Note ${n}`]);
    expect(next.nextCursor).toBeNull();
  }, 120_000);
});

describe("a folder's field asks the whole folder", () => {
  it("a body word finds the folder's oldest letter, past the first page, in this mailbox only", async () => {
    const first = await svc.list(world.ctx, { view: "folder", folderId });
    expect(first.items.map((m) => m.id)).not.toContain(ids.get("f59"));
    const found = await svc.findInFolder(world.ctx, finder, { folderId, q: "rose" });
    expect(found.items.map((m) => m.id)).toEqual([ids.get("f59")]);
    expect(found.nextCursor).toBeNull();
  });

  it("many matches come newest first, every one once", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await svc.findInFolder(world.ctx, finder, { folderId, q: "paper", limit: 25, ...(cursor ? { cursor } : {}) });
      seen.push(...page.items.map((m) => m.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 59 }, (_, i) => ids.get(`f${i}`)));
  });

  it("words that find nothing answer an empty last page, never the closest words", async () => {
    expect(await svc.findInFolder(world.ctx, finder, { folderId, q: "zeppelin" })).toEqual({ items: [], nextCursor: null });
    // "rosw" is a typo of a word the folder holds: Search would offer the closest words; the folder says nothing matches.
    expect(await svc.findInFolder(world.ctx, finder, { folderId, q: "rosw" })).toEqual({ items: [], nextCursor: null });
  });

  it("a folder that names nothing answers an empty last page", async () => {
    expect(await svc.findInFolder(world.ctx, finder, { folderId: randomUUID(), q: "rose" })).toEqual({ items: [], nextCursor: null });
  });
});
