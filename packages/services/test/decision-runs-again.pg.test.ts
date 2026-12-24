import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { brandDialect } from "@trafficflow/db/dialect";
import { and, eq, sql } from "drizzle-orm";
import {
  accounts, accountSyncState, auditLog, changeLog, contacts, drafts, folderState, idempotencyKeys,
  mailboxes, messageBodies, messages, organizerRequests, outboundSends, rules,
} from "@trafficflow/db";
import { makeOwnedDb, schema } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import { SendNotSubmitted } from "@trafficflow/core";
import type { OpenSendAdapter, OutboundMessage, SendOptions } from "@trafficflow/core";
import { ScreenerService, SendService, dbFor, resetScreeningState } from "../src/index.js";
import type { ServiceContext } from "../src/index.js";
import { HELD_RELEASE_AUDIT_ACTION, releaseHeld } from "../src/held-release-service.js";
import { RUN_AGAIN_WAITS_MS } from "../src/run-again.js";

/**
 * A DECISION AND A FINISHED SEND WRITE THE SAME CONTACT — on real Postgres, the transaction that
 * Postgres kills in the crossing is run again instead of failing the press.
 *
 * The crossing, as it happens on a server: a person lets a sender in (`decide` writes the rule,
 * takes the account's change-log counter, then writes the sender's contact row); a send to the
 * same address settles (`finalizeSent` writes the contact row, takes the counter last). Each
 * holds what the other needs and waits for what the other holds, so Postgres kills one side of
 * the cycle and the re-run finishes both. What is held here:
 *
 *  1. the crossing itself, real — a third connection holds the counter, the two parties take the
 *     contact and the counter in the order that forms the cycle, and whichever side Postgres
 *     kills, it runs again and everything lands;
 *  2. the decision as the victim for certain — planted once, it runs again and lands as in one;
 *  3. every try killed — the caller is told the code, and no rule, no contact and no moved
 *     letter is left behind;
 *  4. the same idempotency key asking again — the stored answer is the first one, no second rule;
 *  5. a held release killed on its first try — released once, one audit row, one line;
 *  6. a screening reset killed on its first try — the rule and the contact go once, one delete
 *     row in the change log;
 *  7. the second try asking again which mailbox decides — one that became this install's own
 *     between the tries takes no request to its former holder.
 *
 * Each interleaving is forced by gates read in `pg_stat_activity`, never by a sleep or by load.
 * PGlite cannot run any of it: it is one connection.
 */
const PG_UP = await realPgAvailable();
const NOW = new Date("2026-10-05T09:00:00.000Z");
const GATE = "ohmail/Screener";
const DEADLOCK = "40P01";

const watch = postgres(PG_TEST_URL, { max: 4, onnotice: () => {} });
const dbW = brandDialect(drizzle(watch, { schema }), "pg");
const sleep15 = (): Promise<void> => new Promise<void>((r) => { setTimeout(r, 15); });
const codeOf = (e: unknown): string => {
  const x = e as { code?: unknown; cause?: { code?: unknown } } | null;
  return String(x?.code ?? x?.cause?.code ?? x?.message ?? e);
};
type Settled<T> = { ok: true; v: T } | { ok: false; e: unknown };
const settled = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e }));

/**
 * One party of a race: a pool of the factory's under its own application name, every error a
 * transaction of it ended on, and a plant. While `plant.armed`, each of its next `plant.left`
 * transactions runs its whole body and is then killed by the server with the code a deadlock's
 * victim gets, raised through the real driver — exactly as the send-settle pattern plants it.
 * `plant.onDead`, when set, runs after the kill's rollback and before the error travels on: the
 * gap between the tries, where the world can move.
 */
function party(name: string) {
  const app = `${name}-${randomUUID().slice(0, 8)}`;
  const address = new URL(PG_TEST_URL);
  address.searchParams.set("application_name", app);
  const pool = makeOwnedDb(address.toString());
  const db = pool.db;
  const ended: string[] = [];
  const plant: { armed: boolean; left: number; fired: number; onDead?: () => Promise<void> } = { armed: false, left: 0, fired: 0 };
  type Body = (tx: { execute: (q: unknown) => Promise<unknown> }, ...more: unknown[]) => Promise<unknown>;
  const h = db as unknown as { transaction: (fn: Body, ...rest: unknown[]) => Promise<unknown> };
  const inner = h.transaction;
  Object.defineProperty(h, "transaction", {
    configurable: true, writable: true,
    value(this: unknown, fn: Body, ...rest: unknown[]) {
      let killed = false;
      return inner.call(this, async (tx, ...more) => {
        const out = await fn(tx, ...more);
        if (plant.armed && plant.left > 0) {
          plant.left -= 1;
          plant.fired += 1;
          killed = true;
          await tx.execute(sql`do $$ begin raise exception 'planted: this transaction is the deadlock victim' using errcode = '40P01'; end $$`);
        }
        return out;
      }, ...rest).catch(async (e: unknown) => {
        ended.push(codeOf(e));
        if (killed && codeOf(e) === DEADLOCK && plant.onDead) await plant.onDead();
        throw e;
      });
    },
  });
  return { app, pool, db, ended, plant };
}
type Party = ReturnType<typeof party>;

/** The statement a backend of `waiter` waits for a lock at, when one of `holder` blocks it. */
async function blockedOn(waiter: string, holder: string | null, ms = 15_000): Promise<string | null> {
  const end = Date.now() + ms;
  for (;;) {
    const rows = await watch<{ q: string }[]>`
      select w.query as q from pg_stat_activity w
       where w.datname = current_database() and w.application_name = ${waiter}
         and w.wait_event_type = 'Lock'
         and exists (select 1 from pg_stat_activity h
                      where h.application_name = ${holder} and h.pid = any(pg_blocking_pids(w.pid)))`;
    if (rows[0]) return rows[0].q.replace(/\s+/g, " ");
    if (Date.now() >= end) return null;
    await sleep15();
  }
}

/** Waits for `seen` to answer true, looking every 15 ms; false when it never does within `ms`. */
async function until(seen: () => boolean | Promise<boolean>, ms = 15_000): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await seen()) return true;
    if (Date.now() >= end) return false;
    await sleep15();
  }
}

/** A connection that takes one lock in a transaction and keeps it until `release()`. */
function holder(name: string) {
  const app = `${name}-${randomUUID().slice(0, 8)}`;
  const client = postgres(PG_TEST_URL, { max: 1, onnotice: () => {}, connection: { application_name: app } });
  let release: () => void = () => {};
  let done: Promise<unknown> = Promise.resolve();
  return {
    app,
    hold(take: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<void> {
      return new Promise<void>((took, failed) => {
        const released = new Promise<void>((r) => { release = r; });
        done = client.begin(async (tx) => { await take(tx); took(); await released; }).catch(failed);
      });
    },
    async release(): Promise<void> { release(); await done; },
    async end(): Promise<void> { release(); await done; await client.end({ timeout: 5 }); },
  };
}

/**
 * A transport shaped as the settle pattern's: the release gate is passed before the server can
 * answer (the row reads `complete`), and the answer can be held.
 */
function transport(o: { hold?: boolean } = {}) {
  const state = { delivered: [] as OutboundMessage[] };
  let release: () => void = () => {};
  const held = o.hold ? new Promise<void>((r) => { release = r; }) : Promise.resolve();
  const factory: OpenSendAdapter = async () => {
    return {
      async send(msg: OutboundMessage, opts?: SendOptions) {
        state.delivered.push(msg);
        try {
          await opts?.beforeRelease?.();
        } catch (err) {
          throw new SendNotSubmitted("data", err);
        }
        await held;
        return { providerMessageId: msg.messageId! };
      },
      async fileSentCopy(_raw: Buffer, _messageId: string) { return null; },
      async messageInSent(_messageId: string) { return false; },
      async close() { /* nothing to tear down */ },
    };
  };
  return { factory, state, release };
}

/** A held letter of `from`, waiting at the Screener's gate. */
async function heldLetter(accountId: string, mailboxId: string, from: string, n: number): Promise<string> {
  const [m] = await dbW.insert(messages).values({
    accountId, mailboxId, bodyHash: `h${n}`, dedupKey: `cross:${randomUUID()}`,
    subject: `Note ${n}`, snippet: "", fromAddress: from, date: NOW, unread: true, createdAt: NOW,
    nativeLocator: { folder: GATE, ref: `1:${n}` },
  }).returning();
  await dbW.insert(folderState).values({
    messageId: m!.id, accountId, desiredFolder: GATE, observedFolder: GATE,
    lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
  });
  return m!.id;
}

/** An account with one organizer mailbox, its counter row, one held letter and one draft to the sender. */
async function crossing(sender: string) {
  const accountId = randomUUID();
  await dbW.insert(accounts).values({ id: accountId, name: `cross-${accountId.slice(0, 8)}` });
  const [mb] = await dbW.insert(mailboxes).values({
    accountId, provider: "imap", address: `mine-${accountId.slice(0, 8)}@crossing.test`,
  }).returning();
  // The counter row exists before either party arrives: whoever takes it first is the one the
  // other waits for, and the wait is the whole of the crossing.
  await dbW.insert(accountSyncState).values({ accountId });
  const letterId = await heldLetter(accountId, mb!.id, sender, 0);
  const [draft] = await dbW.insert(drafts).values({
    accountId, mailboxId: mb!.id, subject: "the letter", body: "words",
    to: [{ name: null, address: sender }], status: "draft", createdAt: NOW, updatedAt: NOW,
  }).returning();
  const ctx = (p: Party, now: Date = NOW): ServiceContext =>
    ({ db: dbFor(p.db, accountId), accountId, userId: null, now: () => now, requestId: p.app });
  return { accountId, mailboxId: mb!.id, letterId, draftId: draft!.id, ctx };
}

/** An account whose contact holds held mail: the world a held release presses. */
async function contactWorld(sender: string) {
  const accountId = randomUUID();
  await dbW.insert(accounts).values({ id: accountId, name: `rel-${accountId.slice(0, 8)}` });
  const [mb] = await dbW.insert(mailboxes).values({
    accountId, provider: "imap", address: `mine-${accountId.slice(0, 8)}@release.test`,
    organizerRole: "organizer",
  }).returning();
  await dbW.insert(contacts).values({ accountId, address: sender });
  const letterId = await heldLetter(accountId, mb!.id, sender, 0);
  await dbW.insert(messageBodies).values({ messageId: letterId, accountId, text: "", html: null, headers: {} });
  const ctx = (p: Party): ServiceContext =>
    ({ db: dbFor(p.db, accountId), accountId, userId: null, now: () => NOW, requestId: p.app });
  return { accountId, mailboxId: mb!.id, letterId, ctx };
}

const sendOfDraft = async (draftId: string) => (await dbW.select().from(outboundSends).where(eq(outboundSends.draftId, draftId)))[0];
const draftRow = async (id: string) => (await dbW.select().from(drafts).where(eq(drafts.id, id)))[0];
const folderRow = async (messageId: string) => (await dbW.select().from(folderState).where(eq(folderState.messageId, messageId)))[0];
const rulesFor = async (accountId: string, match: string) =>
  dbW.select().from(rules).where(and(eq(rules.accountId, accountId), eq(rules.match, match)));
const contactsFor = async (accountId: string) => dbW.select().from(contacts).where(eq(contacts.accountId, accountId));
const ruleChanges = async (accountId: string) =>
  dbW.select().from(changeLog).where(and(eq(changeLog.accountId, accountId), eq(changeLog.entityType, "rule")));

/** Every log line captured so far, and the ones for `event` on this account. */
const lines: string[] = [];
const linesFor = (accountId: string, event: string) =>
  lines.filter((l) => l.includes(`"event":"${event}"`) && l.includes(accountId));

/** What both the crossing and its planted-victim case must find when all is done. */
async function expectTheCrossingSettled(
  w: { accountId: string; letterId: string; draftId: string }, sender: string,
) {
  expect((await folderRow(w.letterId))?.desiredFolder, "the letter's desired folder is the Ohbox").toBe("INBOX");
  const made = await rulesFor(w.accountId, sender);
  expect(made, "one enabled rule for the address").toHaveLength(1);
  expect(made[0]).toMatchObject({ kind: "sender", match: sender, destination: "INBOX", enabled: true });
  const known = await contactsFor(w.accountId);
  expect(known, "exactly one contact, the person's").toHaveLength(1);
  expect(known[0]).toMatchObject({ address: sender, source: "person" });
  expect((await draftRow(w.draftId))?.status, "the draft is sent").toBe("sent");
  const reservation = await sendOfDraft(w.draftId);
  expect(reservation?.status, "the reservation is sent").toBe("sent");
  const ruleRows = await ruleChanges(w.accountId);
  expect(ruleRows, "the change log holds the rule once").toHaveLength(1);
  expect(ruleRows[0]?.entityId).toBe(made[0]!.id);
}

beforeAll(async () => { if (PG_UP) await runMigrations(PG_TEST_URL); }, 120_000);
afterAll(async () => { await watch.end({ timeout: 5 }); });

describe.skipIf(!PG_UP)("a decision and a finished send write the same contact", () => {
  beforeEach(() => {
    lines.length = 0;
    vi.spyOn(console, "log").mockImplementation((line: unknown) => { lines.push(String(line)); });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("the crossing, real: both parties land, and whichever Postgres killed runs again", async () => {
    const sender = `held-${randomUUID().slice(0, 8)}@crossing.test`;
    const p = party("cross-decision");
    const q = party("cross-send");
    const gate = holder("cross-counter");
    try {
      const w = await crossing(sender);
      const t = transport({ hold: true });
      const sendRun = settled(new SendService().send(w.ctx(q), w.draftId, "key", { openSendAdapter: t.factory }));
      expect(await until(async () => (await sendOfDraft(w.draftId))?.offerState === "complete"),
        "the press never reached its release").toBe(true);

      /* The counter, held by a third connection. The decision is asked first and reaches the
         counter first, so when the gate opens the decision holds the counter while it waits for
         the contact row the settle already holds — the two waits form the cycle. */
      await gate.hold((tx) => tx`select account_id from account_sync_state where account_id = ${w.accountId} for update`);
      const decisionRun = settled(new ScreenerService({}).decide(w.ctx(p), w.letterId, { decision: "yes" }));
      const waitsCounter = await blockedOn(p.app, gate.app);
      expect(waitsCounter, "the decision never reached the counter").toMatch(/account_sync_state/i);
      t.release();
      // Second in line for one row: Postgres lets it wait for the one before it, not for the row's holder.
      const waitsSettle = await blockedOn(q.app, p.app);
      expect(waitsSettle, "the settle never reached the counter").toMatch(/account_sync_state/i);

      await gate.release();
      const [decision, send] = await Promise.all([decisionRun, sendRun]);
      expect(decision.ok ? "answered" : `threw ${codeOf(decision.e)}`, "the decision landed").toBe("answered");
      expect(send.ok ? "answered" : `threw ${codeOf(send.e)}`, "the settle landed").toBe("answered");

      const decisionWasVictim = p.ended.filter((c) => c === DEADLOCK).length;
      const sendWasVictim = q.ended.filter((c) => c === DEADLOCK).length;
      expect(decisionWasVictim + sendWasVictim, "Postgres killed exactly one of the two").toBe(1);
      const victim = decisionWasVictim === 1 ? "decision" : "send";
      const victimEvent = victim === "decision" ? "screener_decision_retried" : "send_settle_retried";
      const otherEvent = victim === "decision" ? "send_settle_retried" : "screener_decision_retried";
      const retried = lines.filter((l) => l.includes(w.accountId)
        && (l.includes(`"event":"${victimEvent}"`) || l.includes(`"event":"${otherEvent}"`)));
      expect(retried, "one retry line, for the party Postgres killed").toHaveLength(1);
      expect(retried[0], "the retry line names the party that was killed").toContain(`"event":"${victimEvent}"`);
      // What Postgres chose, for the report: the run prints it where the tests print.
      process.stdout.write(`[the crossing] Postgres chose: ${victim}\n`);

      await expectTheCrossingSettled(w, sender);
    } finally {
      await gate.end();
      await p.pool.close();
      await q.pool.close();
    }
  }, 60_000);

  it("the decision is the victim for certain: planted once, it runs again and everything lands", async () => {
    const sender = `held-${randomUUID().slice(0, 8)}@crossing.test`;
    const p = party("victim-decision");
    const q = party("free-send");
    try {
      const w = await crossing(sender);
      const t = transport({ hold: true });
      const sendRun = settled(new SendService().send(w.ctx(q), w.draftId, "key", { openSendAdapter: t.factory }));
      expect(await until(async () => (await sendOfDraft(w.draftId))?.offerState === "complete"),
        "the press never reached its release").toBe(true);

      // The pattern's plant: the decision's first transaction runs its whole body — its contacts
      // insert among them — and is then killed by the server as a deadlock's victim. The settle
      // waits at its 250 the whole time, so the plant is the only thing that can kill.
      p.plant.armed = true;
      p.plant.left = 1;
      const decision = await new ScreenerService({}).decide(w.ctx(p), w.letterId, { decision: "yes" });
      p.plant.armed = false;
      expect(p.plant.fired, "the plant never reached the decision").toBe(1);
      expect(p.ended.filter((c) => c === DEADLOCK), "the first try died as the victim").toHaveLength(1);
      expect(decision).toMatchObject({ messageId: w.letterId, appliedFolder: "INBOX" });
      expect(linesFor(w.accountId, "screener_decision_retried")).toHaveLength(1);

      t.release();
      const send = await sendRun;
      expect(send.ok ? send.v.status : `threw ${codeOf(send.e)}`).toBe("sent");
      expect(linesFor(w.accountId, "send_settle_retried"), "the settle was never killed").toHaveLength(0);
      await expectTheCrossingSettled(w, sender);
    } finally {
      await p.pool.close();
      await q.pool.close();
    }
  }, 60_000);

  it("every try is killed: the caller is told the code, and nothing of the decision is written", async () => {
    const sender = `held-${randomUUID().slice(0, 8)}@crossing.test`;
    const p = party("doomed-decision");
    try {
      const w = await crossing(sender);
      p.plant.armed = true;
      p.plant.left = RUN_AGAIN_WAITS_MS.length + 1;
      const out = await settled(new ScreenerService({}).decide(w.ctx(p), w.letterId, { decision: "yes" }));
      p.plant.armed = false;
      expect(out.ok ? "answered" : codeOf(out.e), "the press is told the code Postgres gives a victim").toBe(DEADLOCK);
      expect(p.plant.fired, "every try was killed").toBe(RUN_AGAIN_WAITS_MS.length + 1);
      expect(p.ended.filter((c) => c === DEADLOCK)).toHaveLength(RUN_AGAIN_WAITS_MS.length + 1);
      expect(linesFor(w.accountId, "screener_decision_retried"), "one line per wait, none for the last").toHaveLength(RUN_AGAIN_WAITS_MS.length);
      expect(await rulesFor(w.accountId, sender), "no rule is written").toEqual([]);
      expect(await contactsFor(w.accountId), "no contact is written").toEqual([]);
      expect((await folderRow(w.letterId))?.desiredFolder, "the letter still waits at the gate").toBe(GATE);
      expect(await ruleChanges(w.accountId), "no change row of the decision survives").toEqual([]);
    } finally {
      await p.pool.close();
    }
  }, 60_000);

  it("the same idempotency key asks again: the stored answer is the first one and no second rule", async () => {
    const sender = `held-${randomUUID().slice(0, 8)}@crossing.test`;
    const p = party("keyed-decision");
    try {
      const w = await crossing(sender);
      p.plant.armed = true;
      p.plant.left = 1;
      const idem = { key: `press-${randomUUID().slice(0, 8)}`, requestHash: "one-press" };
      const first = await new ScreenerService({}).decide(w.ctx(p), w.letterId, { decision: "yes" }, { idempotency: idem });
      p.plant.armed = false;
      expect(p.plant.fired, "the first press was the victim once").toBe(1);
      expect(first).toMatchObject({ messageId: w.letterId, appliedFolder: "INBOX" });
      expect(linesFor(w.accountId, "screener_decision_retried")).toHaveLength(1);

      // A second letter from the same sender waits at the gate; the same key asks again over it.
      const second = await heldLetter(w.accountId, w.mailboxId, sender, 1);
      await expect(new ScreenerService({}).decide(w.ctx(p), second, { decision: "yes" }, { idempotency: idem }))
        .rejects.toMatchObject({ name: "IdempotencyRaceLost" });

      expect(await rulesFor(w.accountId, sender), "no second rule").toHaveLength(1);
      const [stored] = await dbW.select().from(idempotencyKeys)
        .where(and(eq(idempotencyKeys.accountId, w.accountId), eq(idempotencyKeys.key, idem.key)));
      expect(stored?.responseStatus).toBe(200);
      expect(stored?.responseJson, "the key still answers the first press").toEqual(first);
      expect((await folderRow(w.letterId))?.desiredFolder, "the first letter is in the Ohbox").toBe("INBOX");
      expect((await folderRow(second))?.desiredFolder, "the losing press rolled its move back").toBe(GATE);
    } finally {
      await p.pool.close();
    }
  }, 60_000);

  it("a held release killed on its first try runs again: released once, one audit row, one line", async () => {
    const sender = `released-${randomUUID().slice(0, 8)}@release.test`;
    const p = party("released-decision");
    try {
      const w = await contactWorld(sender);
      p.plant.left = 1;
      p.plant.armed = true;
      const out = releaseHeld(w.ctx(p), { senders: [sender] });
      const released = await out;
      p.plant.armed = false;
      expect(p.plant.fired, "the first try of the press was the victim").toBe(1);
      expect(p.ended.filter((c) => c === DEADLOCK)).toHaveLength(1);
      expect(released.releasedSenders).toEqual([{ sender, count: 1 }]);
      expect(released.total).toBe(1);
      const audits = await dbW.select().from(auditLog)
        .where(and(eq(auditLog.accountId, w.accountId), eq(auditLog.action, HELD_RELEASE_AUDIT_ACTION)));
      expect(audits, "one audit row for the release").toHaveLength(1);
      expect(audits[0]?.payload).toEqual({ sender, count: 1 });
      expect(linesFor(w.accountId, "held_release_retried")).toHaveLength(1);
      const [rule] = await rulesFor(w.accountId, sender);
      expect(rule).toMatchObject({ kind: "sender", destination: "INBOX", enabled: true });
      expect((await folderRow(w.letterId))?.desiredFolder, "the held mail is desired into the Ohbox").toBe("INBOX");
    } finally {
      await p.pool.close();
    }
  }, 60_000);

  it("a reset killed on its first try runs again: the rule and the contact go once, one delete row, one line", async () => {
    const sender = `reset-${randomUUID().slice(0, 8)}@reset.test`;
    const p = party("reset-screening");
    try {
      const accountId = randomUUID();
      await dbW.insert(accounts).values({ id: accountId, name: `reset-${accountId.slice(0, 8)}` });
      await dbW.insert(mailboxes).values({
        accountId, provider: "imap", address: `mine-${accountId.slice(0, 8)}@reset.test`,
        organizerRole: "organizer",
      });
      const [rule] = await dbW.insert(rules).values({
        accountId, kind: "sender", match: sender, destination: "ohmail/Screened",
        priority: 0, enabled: true, provenance: "manual",
      }).returning();
      await dbW.insert(contacts).values({ accountId, address: sender });
      const ctx: ServiceContext = { db: dbFor(p.db, accountId), accountId, userId: null, now: () => NOW, requestId: p.app };
      p.plant.armed = true;
      p.plant.left = 1;
      const result = await resetScreeningState(ctx);
      p.plant.armed = false;
      expect(p.plant.fired, "the plant never reached the reset").toBe(1);
      expect(p.ended.filter((c) => c === DEADLOCK), "the first try died as the victim").toHaveLength(1);
      expect(result).toMatchObject({ rulesDeleted: 1, contactsDeleted: 1 });
      expect(linesFor(accountId, "screening_reset_retried")).toHaveLength(1);
      expect(await rulesFor(accountId, sender), "the rule is gone").toEqual([]);
      expect(await contactsFor(accountId), "the contact is gone").toEqual([]);
      const rows = await ruleChanges(accountId);
      expect(rows, "the change log holds the rule's delete once").toHaveLength(1);
      expect(rows[0]).toMatchObject({ op: "delete", entityId: rule!.id });
    } finally {
      await p.pool.close();
    }
  }, 60_000);

  it("the second try asks again which mailbox decides: the mailbox that became this install's own takes no request", async () => {
    const sender = `replan-${randomUUID().slice(0, 8)}@replan.test`;
    const p = party("replan-decision");
    try {
      const accountId = randomUUID();
      await dbW.insert(accounts).values({ id: accountId, name: `replan-${accountId.slice(0, 8)}` });
      const [first] = await dbW.insert(mailboxes).values({
        accountId, provider: "imap", address: `mine-${accountId.slice(0, 8)}@replan.test`,
        organizerRole: "organizer",
      }).returning();
      // The second mailbox belongs to another install that takes requests — the row the
      // ScreenerService tests seed for a reader: held, advertising "requests".
      const [second] = await dbW.insert(mailboxes).values({
        accountId, provider: "imap", address: `other-${accountId.slice(0, 8)}@replan.test`,
        organizerRole: "reader", organizerState: "held", organizedByCapabilities: "requests",
        organizedByKind: "local", organizedByName: "the-other-laptop",
      }).returning();
      const letterId = await heldLetter(accountId, first!.id, sender, 0);
      const ctx: ServiceContext = { db: dbFor(p.db, accountId), accountId, userId: null, now: () => NOW, requestId: p.app };
      // Between the kill and the next try, the second mailbox becomes this install's own.
      p.plant.onDead = async () => {
        await dbW.update(mailboxes).set({ organizerRole: "organizer" }).where(eq(mailboxes.id, second!.id));
      };
      p.plant.armed = true;
      p.plant.left = 1;
      const result = await new ScreenerService({}).decide(ctx, letterId, { decision: "yes" });
      p.plant.armed = false;
      expect(p.plant.fired, "the plant never reached the decision").toBe(1);
      expect(p.ended.filter((c) => c === DEADLOCK), "the first try died as the victim").toHaveLength(1);
      expect(result).toMatchObject({ messageId: letterId, appliedFolder: "INBOX" });
      expect(linesFor(accountId, "screener_decision_retried")).toHaveLength(1);
      expect(await rulesFor(accountId, sender), "the rule landed").toHaveLength(1);
      expect((await folderRow(letterId))?.desiredFolder, "the letter is in the Ohbox").toBe("INBOX");
      const left = await dbW.select().from(organizerRequests)
        .where(and(eq(organizerRequests.accountId, accountId), eq(organizerRequests.mailboxId, second!.id)));
      expect(left, "no request is left for the mailbox that became this install's own").toEqual([]);
    } finally {
      await p.pool.close();
    }
  }, 60_000);

  it("the second try after the mailbox found another organizer asks that one, and writes no rule here", async () => {
    const sender = `handed-${randomUUID().slice(0, 8)}@handed.test`;
    const p = party("handed-decision");
    try {
      const w = await crossing(sender);
      await dbW.update(mailboxes).set({ organizerRole: "organizer" }).where(eq(mailboxes.id, w.mailboxId));
      p.plant.onDead = async () => {
        await dbW.update(mailboxes).set({
          organizerRole: "reader", organizerState: "held", organizedByCapabilities: "requests",
          organizedByKind: "local", organizedByName: "the-other-laptop",
        }).where(eq(mailboxes.id, w.mailboxId));
      };
      p.plant.armed = true;
      p.plant.left = 1;
      const result = await new ScreenerService({}).decide(w.ctx(p), w.letterId, { decision: "yes" });
      p.plant.armed = false;
      expect(p.plant.fired, "the plant never reached the decision").toBe(1);
      expect(result, "the answer says it waits for the other install").toMatchObject({ pending: true });
      expect(await rulesFor(w.accountId, sender), "no rule of a decision this install may not make").toEqual([]);
      expect(await contactsFor(w.accountId), "no contact either").toEqual([]);
      const asked = await dbW.select().from(organizerRequests).where(eq(organizerRequests.accountId, w.accountId));
      expect(asked, "the holder is asked once").toHaveLength(1);
      expect((await folderRow(w.letterId))?.desiredFolder, "the letter waits for the holder").toBe(GATE);
    } finally {
      await p.pool.close();
    }
  }, 60_000);
});
