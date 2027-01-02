import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { searchIndexBackfillPass } from "@trafficflow/core/mail";
import { completeFiling } from "@ohmail/organizer/junk-filing";
import { accounts, folderState, mailboxes, messages, workflowRuns } from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import {
  MIGRATED_DB_SETUP_BUDGET_MS, MIGRATED_DB_TEARDOWN_BUDGET_MS, realPgAvailable, throwawayDb,
} from "@trafficflow/db/testing";
import { dbFor, encodeListCursor, MessageService, SearchService, WorkflowsService } from "@trafficflow/services";

const store = throwawayDb("trafficflow_trash_pages");
let owned: OwnedDb;
const service = new MessageService();
const finder = new SearchService();

async function setup() {
  const { db } = owned;
  const accountId = randomUUID();
  const mailboxId = randomUUID();
  const ctx = { db: dbFor(db, accountId), accountId, userId: null, now: () => new Date(), requestId: randomUUID() };
  await db.insert(accounts).values({ id: accountId, name: "Pages" });
  await db.insert(mailboxes).values({
    id: mailboxId, accountId, address: `pages-${mailboxId}@mail.example`, provider: "imap", trashFolder: "Trash",
    organizerRole: "organizer", organizeConsentedAt: ctx.now(),
  });
  return { ctx, accountId, mailboxId };
}

async function deleted(count: number) {
  const { db } = owned;
  const { ctx, accountId, mailboxId } = await setup();
  const ids = Array.from({ length: count }, () => randomUUID()).sort();
  await db.insert(messages).values(ids.map((id, i) => ({
    id, accountId, mailboxId, subject: "Lantern", dedupKey: id, bodyHash: id,
    nativeLocator: { folder: "INBOX", ref: `1:${i + 1}` },
  })));
  await db.insert(folderState).values(ids.map((messageId) => ({
    accountId, messageId, desiredFolder: "INBOX", observedFolder: "INBOX", lastSetBy: "external" as const,
  })));
  await searchIndexBackfillPass({ db: db as never, accountId });
  for (const id of ids) await service.delete(ctx, id);
  return { ctx, accountId, mailboxId, ids };
}

type World = Awaited<ReturnType<typeof deleted>>;

async function walk({ ctx, ids }: World, limit: number, search: boolean, after?: string) {
  const seen: string[] = [];
  let cursor = after;
  do {
    const opts = { limit, ...(cursor ? { cursor } : {}) };
    const page = search
      ? await service.findInTrash(ctx, finder, { q: "lantern", ...opts })
      : await service.listTrash(ctx, { view: "trash", ...opts });
    seen.push(...page.items.map((m) => m.id));
    expect(seen.length).toBeLessThanOrEqual(ids.length);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return seen;
}

async function nearby() {
  const world = await deleted(4);
  // The smaller id was deleted later. A tie on the millisecond would reverse these two.
  for (const [i, fraction] of ["123999", "123456", "123100", "123000"].entries()) {
    const at = `2026-09-09 10:00:01.${fraction}+00`;
    await owned.db.update(folderState).set({ updatedAt: sql`${at}::timestamptz` })
      .where(eq(folderState.messageId, world.ids[i]!));
  }
  return world;
}

describe.skipIf(!(await realPgAvailable()))("pages across one millisecond on Postgres", () => {
  beforeAll(async () => {
    await store.createFromTemplate();
    owned = makeOwnedDb(store.url);
  }, MIGRATED_DB_SETUP_BUDGET_MS);

  afterAll(async () => {
    await owned?.close();
    await store.drop();
  }, MIGRATED_DB_TEARDOWN_BUDGET_MS);

  it("keeps a worker batch together in deletion order over several pages", async () => {
    const world = await deleted(50);
    const { accountId, mailboxId, ids } = world;
    const repo = makeDrizzleRepo(owned.db);
    const pending = await repo.listPendingFolderStates(mailboxId);
    expect(pending).toHaveLength(ids.length);
    await repo.transaction(async (tx) => {
      for (const [i, p] of pending.entries()) {
        await completeFiling(tx, accountId, mailboxId, p, { folder: "Trash", ref: `2:${i + 1}` },
          { trashFolder: "Trash", junkFolder: null, sentFolder: null });
      }
    });
    const stamps = await owned.db.selectDistinct({ at: sql`${folderState.updatedAt}::text` })
      .from(folderState).where(eq(folderState.accountId, accountId));
    expect(stamps).toHaveLength(1);
    // Even if now() fell exactly on a millisecond, exercise a fractional boundary.
    await owned.db.update(folderState).set({ updatedAt: sql`updated_at + interval '1 microsecond'` })
      .where(and(eq(folderState.accountId, accountId), sql`updated_at = date_trunc('milliseconds', updated_at)`));
    const expected = [...ids].reverse();
    expect.soft(await walk(world, 13, false)).toEqual(expected);
    expect(await walk(world, 13, true)).toEqual(expected);
  }, 60_000);

  it("lists and finds distinct instants in order while sending millisecond dates", async () => {
    const world = await nearby();
    expect.soft(await walk(world, 1, false)).toEqual(world.ids);
    expect(await walk(world, 1, true)).toEqual(world.ids);
    const at = new Date(Date.UTC(2026, 8, 9, 10, 0, 1, 123)).toISOString();
    const listed = await service.listTrash(world.ctx, { view: "trash" });
    const found = await service.findInTrash(world.ctx, finder, { q: "lantern" });
    for (const page of [listed, found]) {
      expect.soft(page.items.map((m) => m.trashedAt)).toEqual(world.ids.map(() => at));
    }
  });

  it("continues an open page from its old millisecond and id", async () => {
    const world = await nearby();
    const millis = Date.UTC(2026, 8, 9, 10, 0, 1, 123);
    const cursor = encodeListCursor(`${millis}:${world.ids[0]}`);
    expect.soft(await walk(world, 1, false, cursor)).toEqual(world.ids.slice(1));
    expect(await walk(world, 1, true, cursor)).toEqual(world.ids.slice(1));
  });

  it("replays the whole millisecond when the old page ends at a missing or moved row", async () => {
    const world = await nearby();
    const { ctx, ids } = world;
    const first = await service.listTrash(ctx, { view: "trash", limit: 2 });
    expect(first.items.map((m) => m.id)).toEqual(ids.slice(0, 2));
    const edge = ids[1]!;
    const cursor = encodeListCursor(`${Date.parse(first.items[1]!.trashedAt)}:${edge}`);
    // Only the first letter comes twice from the server. The list keeps its first copy by id.
    const replay = [ids[0], ids[2], ids[3]];
    await service.restore(ctx, edge);
    expect.soft(await walk(world, 1, false, cursor)).toEqual(replay);
    await service.delete(ctx, edge);
    expect.soft(await walk(world, 1, true, cursor)).toEqual(replay);
    await owned.db.delete(folderState).where(eq(folderState.messageId, edge));
    expect(await walk(world, 1, false, cursor)).toEqual(replay);
    // The first letter has a smaller id than the edge. The next millisecond is outside the replay.
    await owned.db.update(folderState).set({ updatedAt: new Date(Date.parse(first.items[1]!.trashedAt) + 1) })
      .where(eq(folderState.messageId, ids[0]!));
    expect(await walk(world, 1, false, cursor)).toEqual(ids.slice(2));
  });

  it("also keeps workflow runs created within one millisecond", async () => {
    const { ctx, accountId } = await setup();
    const ids = [randomUUID(), randomUUID()].sort();
    await owned.db.insert(workflowRuns).values(ids.map((id, i) => ({
      id, accountId, createdAt: sql`'2026-09-09 10:00:00.123456+00'::timestamptz - ${i} * interval '1 microsecond'`,
    })));
    const runs = new WorkflowsService();
    const first = await runs.listRuns(ctx, { limit: 1 });
    const second = await runs.listRuns(ctx, { limit: 1, cursor: first.nextCursor! });
    expect([...first.items, ...second.items].map((r) => r.id)).toEqual(ids);
  });
});
