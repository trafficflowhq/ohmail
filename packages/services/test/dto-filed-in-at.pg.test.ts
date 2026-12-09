import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import { accounts, applyMessageMove, changeLog, folderState, mailboxes, messages, threads } from "@trafficflow/db";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import type { ScreenDecisionResult } from "@ohmail/wire";
import { MessageService, ScreenerService, type ServiceContext } from "@trafficflow/services";
import { materializeMessages } from "../src/dto/materialize.js";
import { bridgeTx, dbFor } from "../src/context.js";

/**
 * WHEN A LETTER WAS FILED INTO THE OHBOX, ON THE WIRE (`MessageDTO.filedInAt`), on real Postgres. The reported shape:
 * a conversation whose letters stand in the Ohbox, one of its letters held in the Screener; the person lets the
 * sender in. The letter's projection then carries the instant of that filing, which the move-to-INBOX change row
 * records, while a letter that arrived in the Ohbox carries none. A later move out and back carries the later
 * instant. The read goes through the change log's partial index, and the plan says so.
 */

const PG_UP = await realPgAvailable();

let client: ReturnType<typeof postgres>;
let owned: OwnedDb;
let db: OwnedDb["db"];

const SENDER = "danny@filed.test";
const T_FILE = new Date(Date.UTC(2026, 11, 7, 18, 23, 8));
const T_BACK = new Date(Date.UTC(2026, 11, 7, 19, 0, 0));

const ctx = (accountId: string, at: Date): ServiceContext => ({
  db: dbFor(db, accountId),
  accountId,
  userId: null,
  now: () => at,
  requestId: `filed-${randomUUID().slice(0, 8)}`,
});

async function world() {
  const accountId = randomUUID();
  await db.insert(accounts).values({ id: accountId, name: `filed-${accountId.slice(0, 8)}` });
  const [mb] = await db.insert(mailboxes).values({
    accountId, provider: "imap", address: `filed-${accountId.slice(0, 8)}@example.test`,
  }).returning();
  const [thread] = await db.insert(threads).values({ accountId, subject: "Plan", rootMessageIdHeader: `<root-${randomUUID()}@x>` }).returning();
  const seed = async (i: number, folder: string, from: string, unread: boolean) => {
    const [m] = await db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: `h${i}`, dedupKey: `filed:${randomUUID()}`, subject: "Plan",
      fromAddress: from, threadId: thread!.id, unread, date: new Date(Date.UTC(2026, 11, 7, 8 + i, 0, 0)),
      nativeLocator: { folder, ref: `1:${i}` },
    }).returning();
    await db.insert(folderState).values({
      messageId: m!.id, accountId, desiredFolder: folder, observedFolder: folder,
      lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    return m!.id;
  };
  const arrived = await seed(0, "INBOX", "lena@colleague.test", false);
  const held = await seed(1, "ohmail/Screener", SENDER, true);
  return { accountId, arrived, held };
}

const dtoOf = async (accountId: string, id: string) => (await materializeMessages(db, accountId, [id])).get(id)!;

describe.skipIf(!PG_UP)("MessageDTO.filedInAt on real Postgres", () => {
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    client = postgres(PG_TEST_URL, { max: 4, onnotice: () => {} });
    owned = makeOwnedDb(PG_TEST_URL);
    db = owned.db;
  }, 120_000);
  afterAll(async () => {
    await owned?.close();
    await client?.end({ timeout: 5 });
  });

  it("is the instant a Screener answer filed the held letter into the Ohbox; absent on a letter that arrived there", async () => {
    const w = await world();
    expect((await dtoOf(w.accountId, w.held)).filedInAt, "held: nothing filed it in yet").toBeUndefined();
    const result = await new ScreenerService({}).decide(ctx(w.accountId, T_FILE), w.held, { decision: "yes" }) as ScreenDecisionResult;
    expect(result).toBeTruthy();
    const [fs] = await db.select().from(folderState).where(eq(folderState.messageId, w.held));
    expect(fs?.desiredFolder, "the answer filed it into the Ohbox").toBe("INBOX");
    const [moved] = await db.select({ at: changeLog.createdAt }).from(changeLog).where(and(
      eq(changeLog.accountId, w.accountId), eq(changeLog.entityId, w.held), eq(changeLog.op, "move"),
    ));
    const filed = await dtoOf(w.accountId, w.held);
    expect(filed.folder).toBe("INBOX");
    expect(filed.filedInAt, "the move-to-INBOX change row's instant").toBe(moved!.at.toISOString());
    const arrived = await dtoOf(w.accountId, w.arrived);
    expect("filedInAt" in arrived, "a letter that arrived in the Ohbox carries no filing").toBe(false);
  });

  it("carries the latest filing after a move out and back", async () => {
    const w = await world();
    await new ScreenerService({}).decide(ctx(w.accountId, T_FILE), w.held, { decision: "yes" });
    const first = (await dtoOf(w.accountId, w.held)).filedInAt!;
    await new MessageService().move(ctx(w.accountId, T_BACK), w.held, { folder: "ohmail/News" });
    expect((await dtoOf(w.accountId, w.held)).filedInAt, "filed out: still the last filing in").toBe(first);
    await new MessageService().move(ctx(w.accountId, T_BACK), w.held, { folder: "INBOX" });
    const back = (await dtoOf(w.accountId, w.held)).filedInAt!;
    expect(Date.parse(back), "the later filing").toBeGreaterThan(Date.parse(first));
  });

  it("does not give a letter already in the Ohbox a filing time", async () => {
    const w = await world();
    const service = new MessageService();
    expect((await dtoOf(w.accountId, w.arrived)).filedInAt).toBeUndefined();
    await service.move(ctx(w.accountId, T_FILE), w.arrived, { folder: "INBOX" });
    expect((await dtoOf(w.accountId, w.arrived)).filedInAt).toBeUndefined();
  });

  it("ignores a repeated placement from a message patch as well", async () => {
    const w = await world();
    await new MessageService().patch(ctx(w.accountId, T_FILE), w.arrived, { folder: "INBOX" });
    expect((await dtoOf(w.accountId, w.arrived)).filedInAt).toBeUndefined();
  });

  it("does not advance the time while the first filing is still being reconciled", async () => {
    const w = await world();
    const service = new MessageService();
    await service.move(ctx(w.accountId, T_FILE), w.held, { folder: "INBOX" });
    const first = (await dtoOf(w.accountId, w.held)).filedInAt;
    expect(first).toBeDefined();
    await service.move(ctx(w.accountId, T_BACK), w.held, { folder: "INBOX" });
    expect((await dtoOf(w.accountId, w.held)).filedInAt).toBe(first);
  });

  it("counts overlapping requests to file the same letter once", async () => {
    const w = await world();
    const service = new MessageService();
    await Promise.all(Array.from({ length: 4 }, () =>
      service.move(ctx(w.accountId, T_FILE), w.held, { folder: "INBOX" }),
    ));
    const moves = await db.select({ meta: changeLog.meta }).from(changeLog).where(and(
      eq(changeLog.accountId, w.accountId), eq(changeLog.entityId, w.held), eq(changeLog.op, "move"),
    ));
    expect(moves.filter(({ meta }) => (meta as { from: string }).from === "ohmail/Screener")).toHaveLength(1);
  });

  it("records an Undo back to the Ohbox before the worker moves the letter", async () => {
    const w = await world();
    const service = new MessageService();
    await service.move(ctx(w.accountId, T_FILE), w.arrived, { folder: "ohmail/News" });
    await service.move(ctx(w.accountId, T_BACK), w.arrived, { folder: "INBOX", from: "ohmail/News" });
    expect((await dtoOf(w.accountId, w.arrived)).filedInAt).toBeDefined();
  });

  async function requestPlacement(accountId: string, id: string, destination: "inbox" | "reads") {
    const [message] = await db.select({ dedupKey: messages.dedupKey, mailboxId: messages.mailboxId })
      .from(messages).where(and(eq(messages.accountId, accountId), eq(messages.id, id)));
    const result = await db.transaction((tx) => applyMessageMove(bridgeTx(tx), {
      accountId, mailboxId: message!.mailboxId,
      payload: { dedupKey: message!.dedupKey, destination }, now: T_BACK,
    }));
    expect(result.applied).toBe(true);
  }

  it("preserves the filing time when a reader device repeats an unsettled move to the Ohbox", async () => {
    const w = await world();
    await requestPlacement(w.accountId, w.held, "inbox");
    const first = (await dtoOf(w.accountId, w.held)).filedInAt;
    expect(first).toBeDefined();
    await requestPlacement(w.accountId, w.held, "inbox");
    expect((await dtoOf(w.accountId, w.held)).filedInAt).toBe(first);
  });

  it("records a reader device's Undo back to the Ohbox before the worker moves the letter", async () => {
    const w = await world();
    await requestPlacement(w.accountId, w.arrived, "reads");
    expect((await dtoOf(w.accountId, w.arrived)).folder).toBe("ohmail/News");
    await requestPlacement(w.accountId, w.arrived, "inbox");
    const back = await dtoOf(w.accountId, w.arrived);
    expect(back.folder).toBe("INBOX");
    expect(back.filedInAt).toBeDefined();
  });

  it("counts a Screener release before the worker moves the held letter", async () => {
    const w = await world();
    await db.update(folderState).set({ observedFolder: "INBOX", reconcileStatus: "pending" })
      .where(and(eq(folderState.accountId, w.accountId), eq(folderState.messageId, w.held)));
    await new ScreenerService({}).decide(ctx(w.accountId, T_FILE), w.held, { decision: "yes" });
    expect((await dtoOf(w.accountId, w.held)).folder).toBe("INBOX");
    expect((await dtoOf(w.accountId, w.held)).filedInAt).toBeDefined();
  });

  it("reads the move rows through the change log's partial index", async () => {
    const w = await world();
    await new ScreenerService({}).decide(ctx(w.accountId, T_FILE), w.held, { decision: "yes" });
    // One connection, the planner kept off a sequential scan of the small test table, so the index's fitness is read.
    const one = await client.reserve();
    try {
      await one.unsafe("begin");
      await one.unsafe("set local enable_seqscan = off");
      const plan = await one.unsafe(`explain (format text) select max(cl.created_at) from change_log cl
        where cl.account_id = $1 and cl.entity_id = $2 and cl.entity_type = 'message' and cl.op = 'move'
          and cl.meta ->> 'to' = 'INBOX'`, [w.accountId, w.held]);
      await one.unsafe("rollback");
      expect(plan.map((r) => String(Object.values(r)[0])).join("\n")).toContain("change_log_move_to_inbox_idx");
    } finally {
      one.release();
    }
  });
});
