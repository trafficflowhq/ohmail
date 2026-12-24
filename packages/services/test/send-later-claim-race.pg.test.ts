import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { runtimePg } from "../../../test/support/runtime-pg.js";
import { eq } from "drizzle-orm";
import { drafts, mailboxes, outboundSends, scheduledSendFiles, bindDb } from "@trafficflow/db";
import { makeOwnedDb, passRosterFor } from "@trafficflow/db/cloud";
import { realPgAvailable } from "@trafficflow/db/testing";
import { StaticKeyProvider, type OpenSendAdapter, type OutboundMessage } from "@trafficflow/core";
import { DraftsService, ScheduleService, dbFor, keepScheduledFilesSealed, runScheduledSendPass } from "../src/index.js";
import type { ScheduledFilesKeeping, ServiceContext, StagedAttachmentSource } from "../src/index.js";

/**
 * SEND LATER's CANCEL vs the worker's CLAIM, under a genuinely HELD cross-connection row lock —
 * the two interleavings the whole feature's honesty rests on, and the ones PGlite structurally
 * cannot run (single connection; nothing can hold a lock against anything).
 *
 * The contract (`ScheduleService.cancel`'s header): exactly one of the two writers wins the row
 * lock. Cancel first ⇒ the row leaves `'scheduled'` and the claim's due scan matches nothing —
 * the mail NEVER leaves. Claim first ⇒ cancel's predicate matches zero rows, the locked re-read
 * waits out the claim and reports the SETTLED state — 409 "already being sent", never a false
 * "cancelled". A third property rides the same lock: the pass's claim is `SKIP LOCKED`, so it
 * never BLOCKS behind a held row (a serverless invocation waiting on somebody's open
 * transaction is a deadline it cannot control) and never double-claims one appointment.
 *
 * ## Why REAL Postgres (AGENTS.md)
 * Every case is one connection blocking (or deliberately NOT blocking) behind another's
 * uncommitted transaction, then re-evaluating. Three production bugs were invisible to PGlite;
 * this is exactly the class.
 */
const PG_UP = await realPgAvailable();

const api = runtimePg(PG_UP);
// Arranging contention requires a separate transaction that can hold the fixture row.
let dbA: typeof api.db;
let sqlB: ReturnType<typeof api.fixtureSql>;

async function runPass(deps: Parameters<typeof runScheduledSendPass>[1]) {
  const walk = bindDb(api.db, { account: null });
  return runScheduledSendPass(walk, { ...deps, roster: await passRosterFor(walk, "drafts") });
}

const NOW = new Date("2026-08-28T12:00:00.000Z");
const DUE = new Date("2026-08-28T12:30:00.000Z");
const schedules = new ScheduleService();
const sleep = (ms: number): Promise<void> => new Promise<void>((r) => { setTimeout(r, ms); });

/** A fake SendAdapter — no network; counts deliveries. */
function fakeAdapter() {
  const state = { delivered: [] as OutboundMessage[] };
  const factory: OpenSendAdapter = async () => ({
    async send(msg: OutboundMessage) {
      state.delivered.push(msg);
      return { providerMessageId: msg.messageId! };
    },
    async messageInSent() { return false; },
    async close() { /* nothing to tear down */ },
  });
  return { factory, state };
}

async function seeded(
  files?: { filename: string; contentType: string; content: Buffer }[], keeping?: ScheduledFilesKeeping, sendAt = DUE,
) {
  const accountId = randomUUID();
  const tag = randomUUID().slice(0, 8);
  const [mb] = await dbA.insert(mailboxes).values({
    accountId, provider: "imap", address: `later-${tag}@race.test`,
  }).returning();
  const [d] = await dbA.insert(drafts).values({
    accountId, mailboxId: mb!.id, subject: "the appointment", body: "words",
    to: [{ name: null, address: "you@example.com" }], status: "draft",
    createdAt: NOW, updatedAt: NOW,
  }).returning();
  const ctx: ServiceContext = { db: dbFor(api.db, accountId), accountId, userId: null, now: () => NOW, requestId: "r" };
  await schedules.schedule(ctx, d!.id, sendAt.toISOString(), files ? { files, surfaceMaxTotalBytes: null, ...(keeping ? { keeping } : {}) } : undefined);
  return { ctx, accountId, draftId: d!.id, mailboxId: mb!.id };
}

beforeAll(() => {
  if (!PG_UP) return;
  dbA = api.fixtures;
  sqlB = api.fixtureSql();
});
afterAll(async () => { await sqlB?.end({ timeout: 5 }); });

describe.skipIf(!PG_UP)("cancel vs the scheduled-send claim, across two real connections", () => {
  it("a cancel blocked behind an UNCOMMITTED claim re-evaluates and answers 409 — never a false 'cancelled'", async () => {
    const w = await seeded();

    // Connection B is "the worker's claim": the same write `claimDue` commits — the row leaves
    // 'scheduled' for the claim window ('draft', send_at/key standing) — held open under its lock.
    let releaseLock!: () => void;
    const held = new Promise<void>((r) => { releaseLock = r; });
    const claimTx = sqlB.begin(async (tx) => {
      await tx`update drafts set status = 'draft', updated_at = now()
               where id = ${w.draftId} and status = 'scheduled'`;
      await held;
    });
    await sleep(150); // let the claim take its row lock

    // Connection A cancels. It must WAIT for the claim, not decide from a pre-claim snapshot.
    let settledEarly = false;
    const cancelP = schedules.cancel(w.ctx, w.draftId)
      .then(() => { settledEarly = true; return null; })
      .catch((e: unknown) => { settledEarly = true; return e as { httpStatus?: number }; });
    await sleep(300);
    expect(settledEarly, "cancel answered from a snapshot the claim's lock should have held back").toBe(false);

    releaseLock();
    await claimTx;
    const err = await cancelP;

    // The claim won: the honest answer is "already being sent", and the appointment STANDS for
    // the sender the claim belongs to — nothing here may unwind a send in flight.
    expect(err).not.toBeNull();
    expect(err!.httpStatus).toBe(409);
    const [row] = await dbA.select().from(drafts).where(eq(drafts.id, w.draftId));
    expect(row!.status).toBe("draft");
    expect(row!.sendAt).not.toBeNull();
    expect(row!.sendKey).not.toBeNull();
  });

  it("a claim behind a COMMITTED cancel finds nothing: a cancelled appointment never sends", async () => {
    const w = await seeded();
    await schedules.cancel(w.ctx, w.draftId);

    const fake = fakeAdapter();
    // Assertions are scoped to THIS account: the shared :5433 database accumulates residue
    // rows from earlier (including killed) runs, and the pass legitimately claims those — a
    // global `claimed === 0` here would be an assertion about other tests' leftovers.
    await runPass({
      openSendAdapter: fake.factory, now: () => new Date(DUE.getTime() + 60_000),
    });
    const [row] = await dbA.select().from(drafts).where(eq(drafts.id, w.draftId));
    expect(row!.status, "a cancelled appointment was claimed").toBe("draft");
    expect(row!.sendAt).toBeNull();
    const reservations = await dbA.select().from(outboundSends)
      .where(eq(outboundSends.accountId, w.accountId));
    expect(reservations, "a cancelled appointment minted a reservation").toHaveLength(0);
  });

  it("the claim SKIPS a held row rather than waiting on it — and takes it cleanly once released", async () => {
    const w = await seeded();

    // Connection B holds the row (an open cancel, an edit ceremony — any owner of the lock).
    let releaseLock!: () => void;
    const held = new Promise<void>((r) => { releaseLock = r; });
    const holdTx = sqlB.begin(async (tx) => {
      await tx`select id from drafts where id = ${w.draftId} for update`;
      await held;
    });
    await sleep(150);

    // The pass must answer NOW with nothing — `SKIP LOCKED` — not block behind the lock: on the
    // hosted deployment this runs inside a serverless invocation whose deadline nobody's open
    // transaction may spend. Watched red against a plain `FOR UPDATE`: this call simply hung
    // until the release below.
    const fake = fakeAdapter();
    const started = Date.now();
    const r1 = await runPass({
      openSendAdapter: fake.factory, now: () => new Date(DUE.getTime() + 60_000),
    });
    expect(Date.now() - started, "the claim blocked behind a held row lock").toBeLessThan(2_000);
    expect(r1.claimed).toBe(0);
    expect(fake.state.delivered).toHaveLength(0);

    releaseLock();
    await holdTx;

    // Released ⇒ the next pass takes it and the appointment is kept — the skip deferred the
    // send by one cycle, it did not lose it.
    const r2 = await runPass({
      openSendAdapter: fake.factory, now: () => new Date(DUE.getTime() + 120_000),
    });
    expect(r2).toMatchObject({ claimed: 1, sent: 1 });
    expect(fake.state.delivered).toHaveLength(1);
  });

  it("WITH FILES (mail 0179): a cancel that loses to the claim deletes no file; the claim sends them", async () => {
    const files = [{ filename: "a.pdf", contentType: "application/pdf", content: Buffer.from("%PDF the page") }];
    const w = await seeded(files);
    let releaseLock!: () => void;
    const held = new Promise<void>((r) => { releaseLock = r; });
    const claimTx = sqlB.begin(async (tx) => {
      await tx`update drafts set status = 'draft', updated_at = now()
               where id = ${w.draftId} and status = 'scheduled'`;
      await held;
    });
    await sleep(150);
    const cancelP = schedules.cancel(w.ctx, w.draftId).then(() => null, (e: unknown) => e as { httpStatus?: number });
    await sleep(300);
    releaseLock();
    await claimTx;
    expect((await cancelP)?.httpStatus).toBe(409);
    const kept = await dbA.select().from(scheduledSendFiles).where(eq(scheduledSendFiles.draftId, w.draftId));
    expect(kept.map((f) => f.filename), "a refused cancel took the files of a letter being sent").toEqual(["a.pdf"]);

    // The claim window's recovery sends the letter once, with its file.
    const fake = fakeAdapter();
    await runPass({ openSendAdapter: fake.factory, now: () => new Date(DUE.getTime() + 11 * 60_000) });
    const mine = fake.state.delivered.filter((m) => m.subject === "the appointment" && m.attachments?.length);
    expect(mine.map((m) => m.attachments!.map((a) => a.filename))).toEqual([["a.pdf"]]);
  });

  it("WITH FILES: a cancel that wins takes the files, and the claim sends nothing", async () => {
    const w = await seeded([{ filename: "b.png", contentType: "image/png", content: Buffer.from("png") }]);
    await schedules.cancel(w.ctx, w.draftId);
    expect(await dbA.select().from(scheduledSendFiles).where(eq(scheduledSendFiles.draftId, w.draftId))).toHaveLength(0);
    await runPass({ openSendAdapter: fakeAdapter().factory, now: () => new Date(DUE.getTime() + 60_000) });
    expect(await dbA.select().from(outboundSends).where(eq(outboundSends.accountId, w.accountId))).toHaveLength(0);
  });

  it("SEALED (mail 0180): two passes at once over a server's sealed letter deliver it once, with its file", async () => {
    const keeping = keepScheduledFilesSealed(new StaticKeyProvider({ 1: randomBytes(32) }));
    if (keeping.atRest !== "sealed") throw new Error("a server's keeping is sealed");
    const content = randomBytes(200_000);
    // A minute ahead of every other appointment here, so the claim's (send_at, id) order reaches it first.
    const w = await seeded([{ filename: "c.pdf", contentType: "application/pdf", content }], keeping, new Date(DUE.getTime() - 60_000));
    const fake = fakeAdapter();
    const files = { open: keeping.sealer.open.bind(keeping.sealer), tidy: true };
    const at = (): Date => new Date(DUE.getTime() + 60_000);
    await Promise.all([
      runPass({ openSendAdapter: fake.factory, now: at, files }),
      runPass({ openSendAdapter: fake.factory, now: at, files }),
    ]);
    const mine = fake.state.delivered.filter((m) => m.attachments?.some((a) => a.filename === "c.pdf"));
    expect(mine, "the sealed letter was delivered other than once").toHaveLength(1);
    const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
    expect(sha(mine[0]!.attachments![0]!.content)).toBe(sha(content));
    expect(await dbA.select().from(outboundSends).where(eq(outboundSends.accountId, w.accountId))).toHaveLength(1);
    expect(await dbA.select().from(scheduledSendFiles).where(eq(scheduledSendFiles.draftId, w.draftId))).toHaveLength(0);
  });
});

describe.skipIf(!PG_UP)("editing originals vs booking a scheduled send", () => {
  it.each([{ stateRevision: false }, { stateRevision: true }])("refuses files prepared before another connection removed an original ($stateRevision)", async ({ stateRevision }) => {
    const w = await seeded();
    await schedules.cancel(w.ctx, w.draftId);
    const originals = ["Workshop plans", "Materials list"].map((subject) => ({
      filename: `${subject}.eml`, contentType: "message/rfc822",
      content: Buffer.from(`Subject: ${subject}\r\n\r\nAn original message.\r\n`),
    }));
    const sources = originals.map(({ filename, content }) => ({
      id: randomUUID(), filename, sender: "Workshop", subject: filename,
      sha256: createHash("sha256").update(content).digest("hex"),
    }));
    await dbA.update(drafts).set({ forwardSources: sources }).where(eq(drafts.id, w.draftId));
    const keeping = keepScheduledFilesSealed(new StaticKeyProvider({ 1: randomBytes(32) }));
    if (keeping.atRest !== "sealed") throw new Error("a server's keeping is sealed");
    const secondConnection = makeOwnedDb(api.databaseUrl);
    try {
      const secondDevice = { ...w.ctx, db: dbFor(secondConnection.db, w.accountId) };
      const draftsService = new DraftsService();
      const shown = await draftsService.get(w.ctx, w.draftId);
      const tickets = new Map(originals.map((file) => [randomUUID(), file]));
      const ids = [...tickets.keys()];
      const source: StagedAttachmentSource = {
        async declare(_account, ids) {
          return ids.map((id) => {
            const file = tickets.get(id)!;
            return { id, filename: file.filename, contentType: file.contentType, sizeBytes: file.content.length, expiresAt: DUE };
          });
        },
        async fetch(_account, ticketIds) {
          if (ticketIds[0] === ids[0]) {
            await draftsService.update(secondDevice, w.draftId, { forwardSources: sources.slice(0, 1) });
          }
          return ticketIds.map((id) => tickets.get(id)!);
        },
      };
      const failed = await schedules.schedule(w.ctx, w.draftId, DUE.toISOString(), {
        keeping, staged: { ids, source },
      }, stateRevision ? shown.contentRevision : undefined).catch((error: unknown) => error);
      expect.soft(failed).toMatchObject({
        code: stateRevision ? "draft_changed" : "forward_original_unavailable", httpStatus: 409,
      });
      expect.soft(await draftsService.get(secondDevice, w.draftId)).toMatchObject({
        status: "draft", forwardSources: sources.slice(0, 1),
      });

      const fake = fakeAdapter();
      const pass = {
        mailboxIds: [w.mailboxId], openSendAdapter: fake.factory,
        now: () => new Date(DUE.getTime() + 60_000),
        files: { open: keeping.sealer.open.bind(keeping.sealer), tidy: true },
      };
      await runPass(pass);
      expect(fake.state.delivered).toEqual([]);

      const [remaining] = originals;
      const { draft } = await schedules.schedule(w.ctx, w.draftId, DUE.toISOString(), { keeping, files: [remaining!] });
      expect(draft).toMatchObject({ status: "scheduled", sendFiles: 1, forwardSources: sources.slice(0, 1) });
      await expect(draftsService.update(secondDevice, w.draftId, { forwardSources: [] })).rejects.toMatchObject({ httpStatus: 409 });
      expect(await runPass(pass)).toMatchObject({ sent: 1, failed: 0 });
      expect(fake.state.delivered.map(({ attachments }) => attachments)).toEqual([[remaining]]);
    } finally {
      await secondConnection.close();
    }
  });

  it("keeps an appointment queued when the database suppresses its claim", async () => {
    const w = await seeded();
    const fake = fakeAdapter();
    await sqlB`create function omit_claim() returns trigger language plpgsql as
      $$ begin return null; end $$`;
    await sqlB`create trigger omit_claim before update on drafts
      for each row when (old.status = 'scheduled' and new.status = 'draft') execute function omit_claim()`;
    try {
      const result = await runPass({
        mailboxIds: [w.mailboxId], openSendAdapter: fake.factory, now: () => new Date(DUE.getTime() + 60_000),
      });
      expect(result).toMatchObject({ claimed: 0, sent: 0, failed: 0 });
      expect(fake.state.delivered).toEqual([]);
      const [row] = await dbA.select({ status: drafts.status }).from(drafts).where(eq(drafts.id, w.draftId));
      expect(row?.status).toBe("scheduled");
    } finally {
      await sqlB`drop trigger omit_claim on drafts`;
      await sqlB`drop function omit_claim()`;
    }
  });
});

it.skipIf(!PG_UP)("two copies of one scheduling press return the same change", async () => {
  const { ctx, draftId } = await seeded();
  await schedules.cancel(ctx, draftId);
  const key = randomUUID();
  const press = () => schedules.schedule(ctx, draftId, DUE.toISOString(), undefined, undefined, key);
  const [a, b] = await Promise.all([press(), press()]);
  expect(b.seq).toBe(a.seq);
  await schedules.cancel(ctx, draftId);
});
