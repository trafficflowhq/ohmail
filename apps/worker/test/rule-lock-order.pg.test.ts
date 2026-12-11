import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { carryDialect } from "@trafficflow/db/dialect";
import {
  accounts, accountSettings, accountSyncState, approvals, changeLog, contacts, folderState, graduations, learningSignals, mailboxFolders, mailboxes, messageBodies,
  messageInstances, messages, organizerRequests, routingDecisions, rules, applyScreenerDecision,
  ACCOUNT_RULE_KEY_LOCK_CLASS, SCREENER_SUGGESTION_PROVENANCE, SCREENER_SUGGESTION_STATUS, type Tx,
} from "@trafficflow/db";
import { StaticKeyProvider } from "@trafficflow/core";
import { makeTestDb } from "@trafficflow/db/testing";
import {
  deriveRequestKey, type MetaRecordsList, type RequestReaderIo, type RequestOrganizerIo, type RawMetaMessage,
} from "@trafficflow/core/adapters/organizer-lease";
import type { MailboxAdapter } from "@trafficflow/core/adapters/imap";
import { applyMetaRequests, driveOutstandingRequests } from "@ohmail/organizer/request-drain";
import { makeOwnedDb, workerHeartbeats, type OwnedDb } from "@trafficflow/db/cloud";
import { runMigrations } from "@trafficflow/db/admin";
import { PG_TEST_URL, realPgAvailable } from "@trafficflow/db/testing";
import type { Logger } from "@trafficflow/core/mail";
import {
  ApprovalService, LearningService, MailboxService, MessageService, RulesService, ScreenerService, dbFor, deleteAccount, releaseHeld,
  resetScreeningState, setDormancyDays, type Db as ServicesDb, type ServiceContext,
} from "@trafficflow/services";
import { makeDrizzleRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core/mail";
import { runSyncCycle } from "@ohmail/organizer/sync";
import { makeSyncWriteFence, stampMailboxSyncNow, type LeaderFence } from "../src/mailboxes.js";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";
import { FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";
import { screenerAutoActPass, type ScreenerActConsent } from "@ohmail/organizer/screener-auto-act";
import { screenerCorrespondentRetroPass } from "@ohmail/organizer/screener-correspondent-retro";

/**
 * ONE LOCK ORDER UNDER A SENDER'S KEY, DRIVEN AS TWO TRANSACTIONS ON REAL POSTGRES: accounts fence,
 * `account_settings`, the rule-key lock, the mailbox row, `contacts`, `folder_state`, the change-log
 * counter, and a graduation's row after it. Each case parks one writer at a known statement, starts
 * the other until it waits too, then lets both go: at the base (or with the order its control puts
 * back) each pair deadlocked (40P01); in order they queue and both commit. The erasure is the
 * shipped `deleteAccount`, the decision `applyScreenerDecision`: a copy would test the copy.
 */
const AVAILABLE = await realPgAvailable();
const NOW = new Date("2026-10-04T12:00:00.000Z");
const CONNECT = new Date("2026-09-01T08:00:00.000Z");
const WROTE = new Date("2026-09-22T15:12:00.000Z");
const SCREENER = "ohmail/Screener";
const SPAM = "ohmail/Quarantine";
const NEWS = "ohmail/News";

function named(name: string, settings: Record<string, string> = {}): string {
  const u = new URL(PG_TEST_URL);
  u.searchParams.set("application_name", name);
  // Any other parameter is a setting of the session (the driver hands it over at startup).
  for (const [k, v] of Object.entries(settings)) u.searchParams.set(k, v);
  return u.toString();
}
/** A session that plans no index scan: it reads a small table in the heap's order, as a seq scan does. */
const HEAP_ORDER = { enable_indexscan: "off", enable_bitmapscan: "off" };
const codeOf = (e: unknown): string | undefined =>
  (e as { code?: string } | null)?.code ?? (e as { cause?: { code?: string } } | null)?.cause?.code;

describe.skipIf(!AVAILABLE)("writers under a sender's key keep one lock order", () => {
  let base: OwnedDb;
  const clients: OwnedDb[] = [];
  const open = (name: string, settings?: Record<string, string>): OwnedDb => {
    const o = makeOwnedDb(named(name, settings));
    clients.push(o);
    return o;
  };

  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    base = open(`lo-base-${randomUUID().slice(0, 8)}`);
  }, 180_000);
  afterAll(async () => { for (const c of clients) await c.close().catch(() => {}); });

  async function untilWaiting(name: string, ms = 15_000): Promise<void> {
    const end = Date.now() + ms;
    for (;;) {
      const rows = await base.db.execute(sql`select count(*)::int as n from pg_stat_activity
        where application_name = ${name} and wait_event_type = 'Lock'`) as unknown as Array<{ n: number }>;
      if ((rows[0]?.n ?? 0) > 0) return;
      if (Date.now() > end) throw new Error(`${name} never waited on a lock`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  const capture = (): Logger & { lines: Array<{ event: string; fields: Record<string, unknown> }> } => {
    const lines: Array<{ event: string; fields: Record<string, unknown> }> = [];
    const put = (event: string, fields?: Record<string, unknown>) => { lines.push({ event, fields: fields ?? {} }); };
    return { lines, info: put, warn: put, error: put, debug: put } as never;
  };

  it("the auto-act pass and the account's erasure: the fence before the settings lock, both commit", async () => {
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    await base.db.insert(accounts).values({ id: accountId, name: `lo-act-${tag}` });
    const [mb] = await base.db.insert(mailboxes).values({
      accountId, provider: "imap", address: `lo-act-${tag}@example.test`, status: "connected",
    }).returning();
    await base.db.insert(accountSettings).values({ accountId, screenerAutoActAt: NOW, screeningScope: "all_time" });
    // Confirmed by the provider (`pass`), so the act writes the rule the erasure must take with it.
    const [m] = await base.db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: `lo-${tag}`, dedupKey: `lo:${tag}`, subject: "offer",
      fromAddress: `held-${tag}@spam.test`, authVerdict: "pass", nativeLocator: { folder: SCREENER, ref: "1:200" },
    }).returning();
    await base.db.insert(folderState).values({
      messageId: m!.id, accountId: m!.accountId, desiredFolder: SCREENER, observedFolder: SCREENER,
      lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    await base.db.insert(messageInstances).values({
      accountId, mailboxId: mb!.id, messageId: m!.id, folder: SCREENER, uidvalidity: 1n, uid: 200, isPrimary: true,
    });
    await base.db.insert(routingDecisions).values({
      accountId, messageId: m!.id, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
      destination: SPAM, confidence: 0.95, rationale: "", spam: true, status: SCREENER_SUGGESTION_STATUS, senderReason: "none",
    });

    // The pass asks its consent twice: once before the page, once per sender inside the sender's
    // transaction, after the locks it opens with. The second ask parks it there.
    let asked = 0;
    let parked!: () => void;
    const isParked = new Promise<void>((r) => { parked = r; });
    let resume!: () => void;
    const resumed = new Promise<void>((r) => { resume = r; });
    const consent: ScreenerActConsent = {
      async stillGiven() {
        asked += 1;
        if (asked === 2) { parked(); await resumed; }
        return true;
      },
    };
    const log = capture();
    const actName = `lo-act-${tag}`;
    const eraseName = `lo-erase-${tag}`;
    const act = screenerAutoActPass(dbFor(open(actName).db, accountId) as unknown as Tx, { accountId, consent, log, now: () => NOW });
    await isParked;
    const eraseCtx = {
      db: dbFor(open(eraseName).db, accountId), accountId, userId: null, now: () => NOW, requestId: `lo-erase-${tag}`,
    } as unknown as ServiceContext;
    const erase = deleteAccount(eraseCtx);
    await untilWaiting(eraseName);
    resume();
    const [actOut, eraseOut] = await Promise.allSettled([act, erase]);

    const failed = log.lines.filter((l) => l.event === "screener_auto_act_failed").map((l) => codeOf(l.fields.err) ?? String(l.fields.err));
    expect(failed, "the act failed").toEqual([]);
    expect(eraseOut.status === "rejected" ? codeOf(eraseOut.reason) ?? String(eraseOut.reason) : "ok", "the erasure failed").toBe("ok");
    expect(actOut.status).toBe("fulfilled");
    const [acct] = await base.db.select({ erasedAt: accounts.erasedAt }).from(accounts).where(eq(accounts.id, accountId));
    expect(acct!.erasedAt).not.toBeNull();
    expect(await base.db.select().from(rules).where(eq(rules.accountId, accountId)), "the act's rule outlived the erasure").toEqual([]);
  }, 60_000);

  it("an account erased before the pass reaches a sender is one account-level line, not a failure per sender", async () => {
    // The erasure's stamp is all the pass's fence reads; the stamp stands in for a committed erasure
    // whose sweep had not reached this page yet. What is under test is how the pass reports it.
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    await base.db.insert(accounts).values({ id: accountId, name: `lo-gone-${tag}` });
    const [mb] = await base.db.insert(mailboxes).values({
      accountId, provider: "imap", address: `lo-gone-${tag}@example.test`, status: "connected",
    }).returning();
    await base.db.insert(accountSettings).values({ accountId, screenerAutoActAt: NOW, screeningScope: "all_time" });
    for (const i of [1, 2]) {
      const [m] = await base.db.insert(messages).values({
        accountId, mailboxId: mb!.id, bodyHash: `gone-${tag}-${i}`, dedupKey: `gone:${tag}:${i}`, subject: "offer",
        fromAddress: `held${i}-${tag}@spam.test`, authVerdict: "pass", nativeLocator: { folder: SCREENER, ref: `1:${300 + i}` },
      }).returning();
      await base.db.insert(folderState).values({
        messageId: m!.id, accountId: m!.accountId, desiredFolder: SCREENER, observedFolder: SCREENER, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
      });
      await base.db.insert(messageInstances).values({
        accountId, mailboxId: mb!.id, messageId: m!.id, folder: SCREENER, uidvalidity: 1n, uid: 300 + i, isPrimary: true,
      });
      await base.db.insert(routingDecisions).values({
        accountId, messageId: m!.id, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
        destination: SPAM, confidence: 0.95, rationale: "", spam: true, status: SCREENER_SUGGESTION_STATUS, senderReason: "none",
      });
    }
    await base.db.update(accounts).set({ erasedAt: NOW }).where(eq(accounts.id, accountId));
    const log = capture();
    const out = await screenerAutoActPass(dbFor(base.db, accountId) as unknown as Tx, {
      accountId, log, now: () => NOW, consent: { stillGiven: async () => true },
    });
    const events = log.lines.map((l) => l.event).filter((e) => e.startsWith("screener_auto_act"));
    expect(events).toEqual(["screener_auto_act_account_erased"]);
    expect(out).toMatchObject({ examined: 2, filed: 0, failed: 0 });
  }, 60_000);

  /**
   * A sender with a genuine letter (`pass`, backdated by its Date) and a newer one its provider did
   * not confirm, advised to Spam: the act files the unconfirmed letter alone and writes no rule, on
   * the decision's own order (the fence, `account_settings`, the rule-key lock, the mailbox row
   * FOR SHARE, `folder_state`, the counter). A person's admission of the same sender is the other side.
   * Unlike the pairs above, these two never deadlocked at a base: the door is new, and they hold that
   * it queues behind and ahead of the press in that order, and reads the press's rule once it waited.
   */
  async function unconfirmedWorld(prefix: string) {
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    await base.db.insert(accounts).values({ id: accountId, name: `${prefix}-${tag}` });
    const [mb] = await base.db.insert(mailboxes).values({
      accountId, provider: "imap", address: `${prefix}-${tag}@example.test`, status: "connected",
    }).returning();
    await base.db.insert(accountSettings).values({ accountId, screenerAutoActAt: NOW, screeningScope: "all_time" });
    await base.db.insert(accountSyncState).values({ accountId, nextSeq: 0n }).onConflictDoNothing();
    const sender = `held-${tag}@spam.test`;
    const letter = async (ref: number, authVerdict: string, date: Date): Promise<string> => {
      const [m] = await base.db.insert(messages).values({
        accountId, mailboxId: mb!.id, bodyHash: `${prefix}-${tag}-${ref}`, dedupKey: `${prefix}:${tag}:${ref}`,
        subject: "offer", fromAddress: sender, authVerdict, senderCheck: "none", date,
        nativeLocator: { folder: SCREENER, ref: `1:${ref}` },
      }).returning();
      await base.db.insert(folderState).values({
        messageId: m!.id, accountId: m!.accountId, desiredFolder: SCREENER, observedFolder: SCREENER,
        lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
      });
      await base.db.insert(messageInstances).values({
        accountId, mailboxId: mb!.id, messageId: m!.id, folder: SCREENER, uidvalidity: 1n, uid: ref, isPrimary: true,
      });
      return m!.id;
    };
    const genuine = await letter(400, "pass", new Date(Date.UTC(2020, 0, 1)));
    const forged = await letter(401, "unavailable", NOW);
    await base.db.update(messages).set({
      fromName: "PostFinance Billing",
      subject: "Final reminder: Your payment method expired",
      senderCheck: "impersonation",
      senderCheckBrand: "PostFinance",
    }).where(eq(messages.id, forged));
    await base.db.insert(routingDecisions).values({
      accountId, messageId: forged, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
      destination: SPAM, confidence: 0.95, rationale: "", spam: true, status: SCREENER_SUGGESTION_STATUS, senderReason: "impersonation",
    });
    const desiredOf = async (id: string): Promise<string> =>
      (await base.db.select({ d: folderState.desiredFolder }).from(folderState).where(eq(folderState.messageId, id)))[0]!.d;
    const senderRules = () => base.db.select({ destination: rules.destination, personDecidedAt: rules.personDecidedAt })
      .from(rules).where(and(eq(rules.accountId, accountId), eq(rules.match, sender)));
    /** The person's admission, as the press runs it: the settings row stamped, then the rule-key lock. */
    const admit = (name: string) => {
      // The person's decision, on the account's handle as the Screener's door binds it.
      const decideDb = dbFor(open(name).db, accountId);
      return decideDb.transaction(async (raw) => applyScreenerDecision(carryDialect(decideDb, raw as object) as unknown as Tx, {
        accountId, scope: "sender", address: sender, appliedFolder: "INBOX", decision: "yes",
        triggeringActionId: `screener:${name}`, now: NOW, overExisting: "converge", decidedBy: "person",
      }));
    };
    return { accountId, tag, genuine, forged, desiredOf, senderRules, admit };
  }

  it("the act's filing of an unconfirmed letter and a person's admission of the sender, the act first: both commit", async () => {
    const w = await unconfirmedWorld("lo-unc");
    // The act parks at its per-sender consent ask, holding the fence and the settings row.
    let asked = 0;
    let parked!: () => void;
    const isParked = new Promise<void>((r) => { parked = r; });
    let resume!: () => void;
    const resumed = new Promise<void>((r) => { resume = r; });
    const consent: ScreenerActConsent = {
      async stillGiven() {
        asked += 1;
        if (asked === 2) { parked(); await resumed; }
        return true;
      },
    };
    const log = capture();
    const actName = `lo-unc-act-${w.tag}`;
    const admitName = `lo-unc-admit-${w.tag}`;
    const act = screenerAutoActPass(dbFor(open(actName).db, w.accountId) as unknown as Tx, { accountId: w.accountId, consent, log, now: () => NOW });
    await isParked;
    const admit = w.admit(admitName);
    await untilWaiting(admitName);
    resume();
    const settled = await Promise.allSettled([act, admit]);
    const codes = settled.map((x) => (x.status === "rejected" ? codeOf(x.reason) ?? String(x.reason) : "ok"));
    expect(codes, "a writer failed").toEqual(["ok", "ok"]);
    const failed = log.lines.filter((l) => l.event === "screener_auto_act_failed").map((l) => codeOf(l.fields.err) ?? String(l.fields.err));
    expect(failed, "the act failed").toEqual([]);
    expect(settled[0].status === "fulfilled" ? settled[0].value : null).toMatchObject({ filed: 0, kept: 1, unconfirmedDenies: 1 });
    expect(await w.desiredOf(w.forged)).toBe(SPAM);
    expect(await w.desiredOf(w.genuine)).toBe("INBOX");
    expect(await w.senderRules()).toEqual([{ destination: "INBOX", personDecidedAt: NOW }]);
  }, 60_000);

  it("a person's admission of the sender and the act's filing of an unconfirmed letter, the press first: both commit, the act files nothing", async () => {
    const w = await unconfirmedWorld("lo-unc2");
    // The gate holds the change-log counter: the admission parks at its first delta, holding the
    // settings row and the rule-key lock; the act then waits at the settings row.
    const gate = open(`lo-unc2-gate-${w.tag}`);
    let held!: () => void;
    const holding = new Promise<void>((r) => { held = r; });
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    const gated = gate.db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from account_sync_state where account_id = ${w.accountId} for update`);
      held();
      await released;
      throw new Error("gate rolled back");
    }).catch(() => undefined);
    await holding;
    const admitName = `lo-unc2-admit-${w.tag}`;
    const actName = `lo-unc2-act-${w.tag}`;
    const admit = w.admit(admitName);
    await untilWaiting(admitName);
    const log = capture();
    const act = screenerAutoActPass(dbFor(open(actName).db, w.accountId) as unknown as Tx, {
      accountId: w.accountId, consent: { stillGiven: async () => true }, log, now: () => NOW,
    });
    await untilWaiting(actName);
    release();
    await gated;
    const settled = await Promise.allSettled([admit, act]);
    const codes = settled.map((x) => (x.status === "rejected" ? codeOf(x.reason) ?? String(x.reason) : "ok"));
    expect(codes, "a writer failed").toEqual(["ok", "ok"]);
    expect(await w.desiredOf(w.forged)).toBe("INBOX");
    expect(await w.desiredOf(w.genuine)).toBe("INBOX");
    expect(await w.senderRules()).toEqual([{ destination: "INBOX", personDecidedAt: NOW }]);
    expect(settled[1].status === "fulfilled" ? settled[1].value : null, "the act filed over the person's rule")
      .toMatchObject({ filed: 0, kept: 1, failed: 0, unconfirmedDenies: 0 });
  }, 60_000);

  it.each([false, true])("the correspondent retro locks contacts in address order (existing first: %s)", async (existing) => {
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    const domain = "contacts.test";
    const first = `a@${domain}`;
    const last = `z@${domain}`;
    const sender = `writer@${domain}`;
    await base.db.insert(accounts).values({ id: accountId, name: "contact order" });
    const [mailbox] = await base.db.insert(mailboxes).values({
      accountId, provider: "imap", address: sender, createdAt: CONNECT,
    }).returning({ id: mailboxes.id });
    const mailboxId = mailbox!.id;
    await base.db.insert(mailboxFolders).values({
      accountId, mailboxId, folder: "Sent", uidvalidity: 1n, uidnext: 2n,
    });
    const [message] = await base.db.insert(messages).values({
      accountId, mailboxId, fromAddress: sender, subject: "a note", date: WROTE,
      bodyHash: randomUUID(), dedupKey: randomUUID(),
      toAddresses: [last, first].map((address) => ({ address, name: null })),
    }).returning({ id: messages.id });
    await base.db.insert(messageInstances).values({
      accountId, mailboxId, messageId: message!.id, folder: "Sent", uidvalidity: 1n, uid: 1, isPrimary: true,
    });
    if (existing) await base.db.insert(contacts).values({ accountId, address: first, source: "inferred" });

    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const gate = open(`hold-contact-${tag}`).db.transaction(async (tx) => {
      if (existing) {
        await tx.select({ id: contacts.id }).from(contacts)
          .where(and(eq(contacts.accountId, accountId), eq(contacts.address, first))).for("no key update");
      } else {
        await tx.insert(contacts).values({ accountId, address: first });
      }
      ready.resolve();
      await release.promise;
    });
    const writerName = `retro-contacts-${tag}`;
    const writer = dbFor(open(writerName).db, accountId) as unknown as Tx;
    let probe: string | undefined;
    const run = ready.promise.then(() => screenerCorrespondentRetroPass(writer, { accountId, now: () => NOW }))
      .then((result) => result.learned, (err: unknown) => codeOf(err) ?? "failed");
    try {
      await untilWaiting(writerName, 4_000);
      probe = await base.db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '250ms'`);
        await tx.insert(contacts).values({ accountId, address: last });
        await tx.delete(contacts).where(and(eq(contacts.accountId, accountId), eq(contacts.address, last)));
        return "free";
      }).catch((err: unknown) => codeOf(err) ?? "failed");
    } finally {
      release.resolve();
      await gate;
    }
    expect(probe).toBe("free");
    expect(await run).toBe(1);
    const stored = await base.db.select({ address: contacts.address, source: contacts.source }).from(contacts)
      .where(and(eq(contacts.accountId, accountId), eq(contacts.address, last)));
    expect(stored.map(({ source }) => source)).toEqual(["person"]);
  });

  it("the correspondent retro's release and a Screener decision on one sender: both commit", async () => {
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    const me = `me-${tag}@own.invalid`;
    const replier = `replier-${tag}@corr.invalid`;
    await base.db.insert(accounts).values({ id: accountId, name: `lo-corr-${tag}` });
    const [mb] = await base.db.insert(mailboxes).values({
      accountId, provider: "imap", address: me, status: "connected", createdAt: CONNECT,
    }).returning();
    await base.db.insert(mailboxFolders).values({ mailboxId: mb!.id, accountId: mb!.accountId, folder: "Sent", uidvalidity: 7n, uidnext: 100n });
    await base.db.insert(accountSettings).values({ accountId, screeningScope: "all_time" });
    // The account wrote to a list after it connected; the replier answers that copy. Nothing
    // teaches `contacts` the replier: the release checks and moves their citing message, row by row.
    const [s] = await base.db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: "h", dedupKey: `sent:${tag}`, subject: "the north elevation",
      fromAddress: me, messageIdHeader: `s-${tag}@own.invalid`, date: WROTE, arrivedAt: WROTE,
      toAddresses: [{ name: null, address: `list-${tag}@corr.invalid` }], ccAddresses: [],
      nativeLocator: { folder: "Sent", ref: "7:1" },
    }).returning();
    await base.db.insert(messageInstances).values({
      accountId, mailboxId: mb!.id, messageId: s!.id, folder: "Sent", uidvalidity: 7n, uid: 1, isPrimary: true,
    });
    await base.db.insert(folderState).values({
      messageId: s!.id, accountId: s!.accountId, desiredFolder: "Sent", observedFolder: "Sent", lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    await base.db.insert(messageBodies).values({ messageId: s!.id, accountId: s!.accountId, text: "Thursday?", headers: {} });
    const [h] = await base.db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: "h", dedupKey: `held:${tag}`, subject: "Re: the north elevation",
      fromAddress: replier, date: WROTE, nativeLocator: { folder: SCREENER, ref: "9:2" },
    }).returning();
    await base.db.insert(folderState).values({
      messageId: h!.id, accountId: h!.accountId, desiredFolder: SCREENER, observedFolder: SCREENER, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    await base.db.insert(messageBodies).values({ messageId: h!.id, accountId: h!.accountId, text: "Thursday works.", headers: { "in-reply-to": [`<s-${tag}@own.invalid>`] } });

    // The gate holds the held row (and its message) the release locks first.
    const gate = open(`lo-gate-${tag}`);
    let held!: () => void;
    const holding = new Promise<void>((r) => { held = r; });
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    const gated = gate.db.transaction(async (tx) => {
      await tx.execute(sql`select fs.message_id from folder_state fs join messages m on m.id = fs.message_id
        where m.id = ${h!.id} for update`);
      held();
      await released;
      throw new Error("gate rolled back");
    }).catch(() => undefined);
    await holding;

    const retroName = `lo-retro-${tag}`;
    const decideName = `lo-decide-${tag}`;
    const retro = screenerCorrespondentRetroPass(dbFor(open(retroName).db, accountId) as unknown as Tx, { accountId, now: () => NOW });
    await untilWaiting(retroName);
    const decideDb = dbFor(open(decideName).db, accountId);
    const decide = decideDb.transaction(async (raw) => applyScreenerDecision(
      carryDialect(decideDb, raw as object) as unknown as Tx, {
        accountId, scope: "sender", address: replier, appliedFolder: "INBOX", decision: "yes",
        triggeringActionId: `screener:lo-${tag}`, now: NOW, overExisting: "converge", decidedBy: "person",
      }));
    await untilWaiting(decideName);
    release();
    await gated;
    const settled = await Promise.allSettled([retro, decide]);
    const codes = settled.map((x) => (x.status === "rejected" ? codeOf(x.reason) ?? String(x.reason) : "ok"));
    expect(codes, "a writer failed").toEqual(["ok", "ok"]);

    const [fs] = await base.db.select({ desired: folderState.desiredFolder }).from(folderState).where(eq(folderState.messageId, h!.id));
    expect(fs!.desired).toBe("INBOX");
    const ruleRows = await base.db.select({ destination: rules.destination }).from(rules)
      .where(and(eq(rules.accountId, accountId), eq(rules.match, replier)));
    expect(ruleRows).toEqual([{ destination: "INBOX" }]);
  }, 60_000);

  /* THE SCREENING RESET beside a decision that stamps no settings row (the reader drain's, the
     held-mail release's): the reset is parked first on the change-log counter, the decision then
     holds the sender's rule row and wants that counter. The stamped decision is the control: it
     meets the reset at the settings row and queues there. */
  for (const stampBaseline of [false, true]) {
    it(`the screening reset and a decision${stampBaseline ? " that stamps the settings row" : ""}: both commit`, async () => {
      const accountId = randomUUID();
      const tag = accountId.slice(0, 8);
      await base.db.insert(accounts).values({ id: accountId, name: `lo-reset-${tag}` });
      await base.db.insert(mailboxes).values({ accountId, provider: "imap", address: `lo-reset-${tag}@example.invalid`, status: "connected" });
      await base.db.insert(accountSettings).values({ accountId, screeningScope: "all_time" });
      await base.db.insert(accountSyncState).values({ accountId, nextSeq: 0n }).onConflictDoNothing();
      const sender = `s-${tag}@example.invalid`;
      await base.db.insert(rules).values({
        accountId, kind: "sender", match: sender, destination: "ohmail/Screened", priority: 0, enabled: false, provenance: "promoted",
      });
      const gate = open(`lo-rgate-${tag}`);
      let held!: () => void;
      const holding = new Promise<void>((r) => { held = r; });
      let release!: () => void;
      const released = new Promise<void>((r) => { release = r; });
      const gated = gate.db.transaction(async (tx) => {
        await tx.execute(sql`select 1 from account_sync_state where account_id = ${accountId} for update`);
        held();
        await released;
        throw new Error("gate rolled back");
      }).catch(() => undefined);
      await holding;
      const resetName = `lo-reset-${tag}`;
      const decideName = `lo-rdec-${tag}`;
      const reset = resetScreeningState({
        db: dbFor(open(resetName).db, accountId), accountId, userId: null, now: () => NOW, requestId: `lo-reset-${tag}`,
      } as unknown as ServiceContext);
      await untilWaiting(resetName);
      const decideDb = dbFor(open(decideName).db, accountId);
      const decide = decideDb.transaction(async (raw) => applyScreenerDecision(
        carryDialect(decideDb, raw as object) as unknown as Tx, {
          accountId, scope: "sender", address: sender, appliedFolder: "INBOX", decision: "yes", stampBaseline,
          triggeringActionId: `screener:lo-reset-${tag}`, now: NOW, overExisting: "converge", decidedBy: "person",
        }));
      await untilWaiting(decideName);
      release();
      await gated;
      const settled = await Promise.allSettled([reset, decide]);
      const codes = settled.map((x) => (x.status === "rejected" ? codeOf(x.reason) ?? String(x.reason) : "ok"));
      expect(codes, "a writer failed").toEqual(["ok", "ok"]);
    }, 60_000);
  }

  /* ── A PRESS AND A HOSTED WRITE GROUP ON THE SENDER'S MAILBOX ──────────────────────────────
     A hosted write group opens on its mailbox row FOR UPDATE (`makeSyncWriteFence`) and appends its
     delta after it; a filing rotation runs them seconds after a press rings the doorbell. A press
     that took the counter (its rule's delta) before it asked that row was the group's deadlock
     partner (40P01), and with the group first the press lost: a 500 on `POST /screener/:id`. The
     held release, which re-arms its rule groups (a delta) before it decides the named senders, met the
     group the same way. Both doors are the services' own, as the routes call them. */
  async function pressedMailbox(prefix: string, opts: { twin?: boolean } = {}) {
    // The pools this case opens close with it (`done`), as the belt's cases close theirs.
    const mark = clients.length;
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    await base.db.insert(accounts).values({ id: accountId, name: `${prefix}-${tag}` });
    const box = (id?: string): typeof mailboxes.$inferInsert => ({
      ...(id === undefined ? {} : { id }), accountId, provider: "imap", address: `${prefix}-${id ?? "one"}-${tag}@example.test`,
      status: "connected", organizerRole: "organizer", organizeConsentedAt: CONNECT,
    });
    // A twin is a second mailbox whose id sorts first, stored after the letters' one.
    const pair = opts.twin ? await highStoredFirst(box, tag) : null;
    const [mb] = pair ? [{ id: pair.high }] : await base.db.insert(mailboxes).values(box()).returning();
    await base.db.insert(accountSettings).values({ accountId, screeningScope: "all_time" });
    await base.db.insert(accountSyncState).values({ accountId, nextSeq: 0n }).onConflictDoNothing();
    const sender = `new-${tag}@first.test`;
    // A contact nobody wrote a rule for: the held release offers the sender's line.
    await base.db.insert(contacts).values({ accountId, address: sender });
    const letter = async (ref: number, from: string, folder: string, senderCheck: string | null): Promise<string> => {
      const [m] = await base.db.insert(messages).values({
        accountId, mailboxId: mb!.id, bodyHash: `${prefix}-${tag}-${ref}`, dedupKey: `${prefix}:${tag}:${ref}`,
        subject: "hello", fromAddress: from, senderCheck, nativeLocator: { folder, ref: `1:${ref}` },
      }).returning();
      await base.db.insert(folderState).values({
        messageId: m!.id, accountId: m!.accountId, desiredFolder: folder, observedFolder: folder, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
      });
      return m!.id;
    };
    // Not yet checked: the press and the release check it before they move it.
    const held = await letter(500, sender, SCREENER, null);
    // What the group's delta is about: the previous press's letter, being filed.
    const filed = await letter(501, `earlier-${tag}@first.test`, "INBOX", "none");
    // A rule group with a letter held behind it: the release re-arms its walk (a delta) before it
    // decides the sender.
    const ruled = `ruled-${tag}@first.test`;
    const [group1] = await base.db.insert(rules).values({
      accountId, kind: "sender", match: ruled, destination: NEWS, priority: 0, enabled: true,
      retroRequestedAt: CONNECT, retroDoneAt: CONNECT,
    }).returning({ id: rules.id });
    await letter(502, ruled, SCREENER, "none");
    const leader: LeaderFence = { shardIndex: 600_000 + Math.floor(Math.random() * 100_000), instanceId: `lo-fence-${tag}` };
    await base.db.insert(workerHeartbeats).values({ shardIndex: leader.shardIndex, instanceId: leader.instanceId, leader: true });
    const ctxOn = (name: string, settings?: Record<string, string>) =>
      ({ db: dbFor(open(name, settings).db, accountId), accountId, userId: null, now: () => NOW, requestId: name }) as unknown as ServiceContext;
    const doors = {
      press: (name: string) => new ScreenerService({}).decide(ctxOn(name), held, { decision: "yes" }),
      release: (name: string) => releaseHeld(ctxOn(name), { ruleIds: [group1!.id], senders: [sender] }),
    };
    // The statements that lock both of a twin's rows at once, each planned in the heap's order.
    const both = pair === null ? [] : [pair.high, pair.low];
    const several = {
      stamp: (name: string) => stampMailboxSyncNow(open(name, HEAP_ORDER).db, both),
      pull: (name: string) => pullSvc.requestPull(ctxOn(name, HEAP_ORDER)),
    };
    let verdict: unknown = null;
    const group = (name: string, inside: () => Promise<void> = async () => {}) =>
      makeSyncWriteFence(dbFor(open(name).db, accountId) as never, mb!.id, leader).transaction(async (repo) => {
        await inside();
        return repo.recordChange({ accountId, entityType: "message", entityId: filed, op: "update" });
      }).then((v) => { verdict = v; });
    const state = async () => ({
      verdict,
      held: (await base.db.select({ d: folderState.desiredFolder }).from(folderState).where(eq(folderState.messageId, held)))[0]?.d,
      groupDeltas: (await base.db.select({ seq: changeLog.seq }).from(changeLog)
        .where(and(eq(changeLog.accountId, accountId), eq(changeLog.entityId, filed)))).length,
      rule: (await base.db.select({ destination: rules.destination }).from(rules)
        .where(and(eq(rules.accountId, accountId), eq(rules.match, sender)))).map((r) => r.destination),
      rearmed: (await base.db.select({ done: rules.retroDoneAt }).from(rules).where(eq(rules.id, group1!.id)))[0]?.done === null,
      // How many of the account's mailboxes carry the pass-end stamp, and a pull's doorbell.
      ...await base.db.select({ stamped: mailboxes.lastSyncAt, pulled: mailboxes.syncRequestedAt }).from(mailboxes)
        .where(eq(mailboxes.accountId, accountId))
        .then((rows) => ({ stamped: rows.filter((r) => r.stamped !== null).length, pulled: rows.filter((r) => r.pulled !== null).length })),
    });
    const done = async () => {
      await base.db.delete(workerHeartbeats).where(eq(workerHeartbeats.shardIndex, leader.shardIndex));
      for (const c of clients.splice(mark)) await c.close().catch(() => {});
    };
    return { accountId, tag, doors, several, group, state, done };
  }
  /**
   * Two mailboxes of one account, the HIGH id stored first: a seq scan reads it first, id order the
   * low one. One insert puts both on one page in that order; a pair a page break stored the other way
   * round is replaced.
   */
  async function highStoredFirst(box: (id: string) => typeof mailboxes.$inferInsert, tag: string) {
    for (let n = 0; n < 5; n++) {
      const tail = `${tag}${String(n).padStart(4, "0")}`;
      const pair = { high: `ffffffff-ffff-4fff-bfff-${tail}`, low: `00000000-0000-4000-8000-${tail}` };
      await base.db.insert(mailboxes).values([box(pair.high), box(pair.low)]);
      const read = await base.db.execute(sql`select id from mailboxes where id in (${pair.high}, ${pair.low}) order by ctid`) as unknown as Array<{ id: string }>;
      if (read[0]?.id === pair.high) return pair;
      await base.db.delete(mailboxes).where(sql`${mailboxes.id} in (${pair.high}, ${pair.low})`);
    }
    throw new Error("the heap never stored the high id first");
  }
  const pullSvc = new MailboxService({ signatureChecks: false });
  const answered = (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: unknown) => codeOf(e) ?? String(e));
  const pressedAndGrouped = { verdict: { fenced: false }, held: "INBOX", groupDeltas: 1, rule: ["INBOX"] };

  for (const [door, named] of [["press", "a Screener press on its held sender"], ["release", "a held release naming its sender"]] as const) {
    it(`a hosted write group holding the mailbox row and ${named}, the group first: both commit`, async () => {
      const w = await pressedMailbox(`lo-fg-${door}`);
      try {
        let parked!: () => void;
        const isParked = new Promise<void>((r) => { parked = r; });
        let resume!: () => void;
        const resumed = new Promise<void>((r) => { resume = r; });
        const group = answered(w.group(`lo-fg-group-${w.tag}`, async () => { parked(); await resumed; }));
        await isParked;
        const doorName = `lo-fg-${door}-${w.tag}`;
        const pressed = answered(w.doors[door](doorName));
        await untilWaiting(doorName);
        resume();
        expect(await Promise.all([pressed, group]), "a writer failed").toEqual(["ok", "ok"]);
        expect(await w.state()).toMatchObject({ ...pressedAndGrouped, rearmed: door === "release" });
      } finally {
        await w.done();
      }
    }, 60_000);

    it(`${named} and a hosted write group on the mailbox, the ${door} first: both commit`, async () => {
      const w = await pressedMailbox(`lo-fp-${door}`);
      try {
        // The gate holds the counter: the door parks at its first delta, then the group starts.
        const codes = await race(holdCounter(w.accountId),
          [`lo-fp-${door}-${w.tag}`, () => w.doors[door](`lo-fp-${door}-${w.tag}`)],
          [`lo-fp-group-${w.tag}`, () => w.group(`lo-fp-group-${w.tag}`)]);
        expect(codes, "a writer failed").toEqual(["ok", "ok"]);
        expect(await w.state()).toMatchObject({ ...pressedAndGrouped, rearmed: door === "release" });
      } finally {
        await w.done();
      }
    }, 60_000);
  }

  /* ONE STATEMENT ON SEVERAL OF THE ACCOUNT'S MAILBOX ROWS beside the press, which takes them in id
     order. The worker's pass-end stamp and a person's pull lock several rows at once, and a plan that
     reads the small table in the heap's order took them in that order: a group holding the high row
     (stored first), the stamp or the pull waiting on it, the press holding the low row and waiting
     too; the group's commit handed the high row to the statement, which then asked the low one the
     press held (40P01). Their sessions plan no index scan here, so no index can order them by luck. */
  for (const [door, named] of [["stamp", "the worker's pass-end stamp"], ["pull", "a person's pull"]] as const) {
    it(`a write group on the high mailbox row, ${named} on both rows and a press under them: all commit`, async () => {
      const w = await pressedMailbox(`lo-sv-${door}`, { twin: true });
      try {
        let parked!: () => void;
        const isParked = new Promise<void>((r) => { parked = r; });
        let resume!: () => void;
        const resumed = new Promise<void>((r) => { resume = r; });
        const group = answered(w.group(`lo-sv-group-${w.tag}`, async () => { parked(); await resumed; }));
        await isParked;
        const statement = answered(w.several[door](`lo-sv-${door}-${w.tag}`));
        await untilWaiting(`lo-sv-${door}-${w.tag}`);
        const pressed = answered(w.doors.press(`lo-sv-press-${w.tag}`));
        await untilWaiting(`lo-sv-press-${w.tag}`);
        resume();
        expect(await Promise.all([group, statement, pressed]), "a writer failed").toEqual(["ok", "ok", "ok"]);
        expect(await w.state()).toMatchObject({ ...pressedAndGrouped, [door === "stamp" ? "stamped" : "pulled"]: 2 });
      } finally {
        await w.done();
      }
    }, 60_000);
  }

  /* A PRESS THAT TRAVELS, on an account with one mailbox organized here and one held by another
     install: a rule's create, pause or removal, or the dormancy window, writes here (its delta takes
     the counter) and asks the holder (a request row behind the held mailbox's row FOR SHARE). A write
     group on the held mailbox, holding its row and taking the counter after it, met the press
     crosswise (40P01) once the press asked the row after its delta. */
  async function travellingPress(prefix: string) {
    const mark = clients.length;
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    await base.db.insert(accounts).values({ id: accountId, name: `${prefix}-${tag}` });
    await base.db.insert(accountSettings).values({ accountId, screeningScope: "all_time" });
    await base.db.insert(accountSyncState).values({ accountId, nextSeq: 0n }).onConflictDoNothing();
    await base.db.insert(mailboxes).values({
      accountId, provider: "imap", address: `${prefix}-here-${tag}@example.test`, status: "connected",
      organizerRole: "organizer", organizeConsentedAt: CONNECT,
    });
    const [held] = await base.db.insert(mailboxes).values({
      accountId, provider: "imap", address: `${prefix}-held-${tag}@example.test`, status: "connected",
      organizerRole: "reader", organizerState: "held", organizedByCapabilities: "requests,rules,profile",
      organizedByKind: "local", organizedByName: "laptop",
    }).returning();
    const [rule] = await base.db.insert(rules).values({
      accountId, kind: "sender", match: `ann-${tag}@shop.example`, destination: NEWS, priority: 0, enabled: true,
      provenance: "manual", updatedAt: WROTE,
    }).returning({ id: rules.id });
    const [m] = await base.db.insert(messages).values({
      accountId, mailboxId: held!.id, bodyHash: `${prefix}-${tag}`, dedupKey: `${prefix}:${tag}`, subject: "hello",
      fromAddress: `earlier-${tag}@first.test`, nativeLocator: { folder: "INBOX", ref: "1:600" },
    }).returning();
    const leader: LeaderFence = { shardIndex: 600_000 + Math.floor(Math.random() * 100_000), instanceId: `lo-tr-${tag}` };
    await base.db.insert(workerHeartbeats).values({ shardIndex: leader.shardIndex, instanceId: leader.instanceId, leader: true });
    const ctxOn = (name: string) =>
      ({ db: dbFor(open(name).db, accountId), accountId, userId: null, now: () => NOW, requestId: name }) as unknown as ServiceContext;
    const doors = {
      "rule's create": (name: string) => new RulesService().create(ctxOn(name), { kind: "sender", match: `bob-${tag}@shop.example`, destination: NEWS }),
      "rule's pause": (name: string) => new RulesService().update(ctxOn(name), rule!.id, { enabled: false } as never),
      "rule's removal": (name: string) => new RulesService().remove(ctxOn(name), rule!.id),
      "dormancy window": (name: string) => setDormancyDays(ctxOn(name), 30),
    };
    const group = (name: string, inside: () => Promise<void>) =>
      makeSyncWriteFence(dbFor(open(name).db, accountId) as never, held!.id, leader).transaction(async (repo) => {
        await inside();
        return repo.recordChange({ accountId, entityType: "message", entityId: m!.id, op: "update" });
      });
    const state = async () => ({
      asked: (await base.db.select({ id: organizerRequests.id }).from(organizerRequests)
        .where(and(eq(organizerRequests.accountId, accountId), eq(organizerRequests.mailboxId, held!.id)))).length,
      groupDeltas: (await base.db.select({ seq: changeLog.seq }).from(changeLog)
        .where(and(eq(changeLog.accountId, accountId), eq(changeLog.entityId, m!.id)))).length,
    });
    const done = async () => {
      await base.db.delete(workerHeartbeats).where(eq(workerHeartbeats.shardIndex, leader.shardIndex));
      for (const c of clients.splice(mark)) await c.close().catch(() => {});
    };
    return { tag, doors, group, state, done };
  }

  for (const door of ["rule's create", "rule's pause", "rule's removal", "dormancy window"] as const) {
    it(`a write group on the held mailbox and a ${door} that travels to it: both commit`, async () => {
      const w = await travellingPress("lo-tr");
      try {
        let parked!: () => void;
        const isParked = new Promise<void>((r) => { parked = r; });
        let resume!: () => void;
        const resumed = new Promise<void>((r) => { resume = r; });
        const group = answered(w.group(`lo-tr-group-${w.tag}`, async () => { parked(); await resumed; }));
        await isParked;
        const doorName = `lo-tr-door-${w.tag}`;
        const pressed = answered(w.doors[door](doorName));
        await untilWaiting(doorName);
        resume();
        expect(await Promise.all([group, pressed]), "a writer failed").toEqual(["ok", "ok"]);
        expect(await w.state(), "the holder was not asked, or the group's delta is missing").toEqual({ asked: 1, groupDeltas: 1 });
      } finally {
        await w.done();
      }
    }, 60_000);
  }

  /* A PERSON'S PAUSE OF A LEARNED RULE beside a move that overrides its route. The move takes the
     change-log counter and then the graduation's row, as an approval and the decision do, so the
     pause ends the graduation after its own delta. The gate parks the move between the two (its
     signal insert); the pause then waits on the counter holding nothing the move wants. */
  it("a person's pause of a learned rule and a move that overrides its route: both commit", async () => {
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    const sender = `n-${tag}@example.invalid`;
    const patternKey = `sender:${sender}→${NEWS}`;
    await base.db.insert(accounts).values({ id: accountId, name: `lo-pause-${tag}` });
    const [mb] = await base.db.insert(mailboxes).values({
      accountId, provider: "imap", address: `lo-pause-${tag}@example.invalid`, status: "connected",
      organizerRole: "organizer", organizeConsentedAt: CONNECT,
    }).returning();
    await base.db.insert(accountSyncState).values({ accountId, nextSeq: 0n }).onConflictDoNothing();
    await base.db.insert(graduations).values({
      accountId, patternKey, action: "route", positives: 3, negatives: 0, graduated: true, graduatedAt: CONNECT,
    });
    const [rule] = await base.db.insert(rules).values({
      accountId, kind: "sender", match: sender, destination: NEWS, priority: 0, enabled: true, provenance: "promoted",
    }).returning({ id: rules.id });
    const [m] = await base.db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: `p-${tag}`, dedupKey: `p:${tag}`, subject: "the weekly digest",
      fromAddress: sender, nativeLocator: { folder: NEWS, ref: "4:1" },
    }).returning();
    await base.db.insert(folderState).values({
      messageId: m!.id, accountId: m!.accountId, desiredFolder: NEWS, observedFolder: NEWS, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    const gate = open(`lo-pgate-${tag}`);
    let held!: () => void;
    const holding = new Promise<void>((r) => { held = r; });
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    const gated = gate.db.transaction(async (tx) => {
      await tx.execute(sql`lock table learning_signals in share mode`);
      held();
      await released;
      throw new Error("gate rolled back");
    }).catch(() => undefined);
    await holding;
    const ctxOn = (name: string): ServiceContext =>
      ({ db: dbFor(open(name).db, accountId), accountId, userId: null, now: () => NOW, requestId: name }) as unknown as ServiceContext;
    const moveName = `lo-move-${tag}`;
    const pauseName = `lo-pause-${tag}`;
    const move = new MessageService().move(ctxOn(moveName), m!.id, { folder: "INBOX" });
    await untilWaiting(moveName);
    const pause = new RulesService().update(ctxOn(pauseName), rule!.id, { enabled: false } as never);
    await untilWaiting(pauseName);
    release();
    await gated;
    const settled = await Promise.allSettled([move, pause]);
    const codes = settled.map((x) => (x.status === "rejected" ? codeOf(x.reason) ?? String(x.reason) : "ok"));
    expect(codes, "a writer failed").toEqual(["ok", "ok"]);

    const [g] = await base.db.select().from(graduations)
      .where(and(eq(graduations.accountId, accountId), eq(graduations.patternKey, patternKey)));
    expect({ graduated: g!.graduated, positives: g!.positives, negatives: g!.negatives }).toEqual({ graduated: false, positives: 0, negatives: 0 });
    const [r] = await base.db.select().from(rules).where(eq(rules.id, rule!.id));
    expect({ enabled: r!.enabled, stamped: r!.personDecidedAt !== null }).toEqual({ enabled: false, stamped: true });
  }, 60_000);

  /* ── A LEARNED ROUTE'S WRITERS, PAIRWISE, EACH ORDER ─────────────────────────────────────
     A route graduated to News with its promoted rule on and one message it filed. A race parks
     the first writer at a named statement, starts the second until it waits too, then lets both
     go. The two demotion pairs read 40P01 before the override's switch-off left the move. */
  async function learnedRoute(opts: { priorOverride: boolean; positives: number; negatives: number }) {
    const accountId = randomUUID();
    const tag = accountId.slice(0, 8);
    const sender = `n-${tag}@example.invalid`;
    const patternKey = `sender:${sender}→${NEWS}`;
    await base.db.insert(accounts).values({ id: accountId, name: `lo-learned-${tag}` });
    const [mb] = await base.db.insert(mailboxes).values({
      accountId, provider: "imap", address: `lo-l-${tag}@example.invalid`, status: "connected",
      organizerRole: "organizer", organizeConsentedAt: CONNECT,
    }).returning();
    await base.db.insert(accountSettings).values({ accountId, screeningScope: "all_time" });
    await base.db.insert(accountSyncState).values({ accountId, nextSeq: 0n }).onConflictDoNothing();
    await base.db.insert(graduations).values({
      accountId, patternKey, action: "route", positives: opts.positives, negatives: opts.negatives, graduated: true, graduatedAt: CONNECT,
    });
    const [rule] = await base.db.insert(rules).values({
      accountId, kind: "sender", match: sender, destination: NEWS, priority: 0, enabled: true, provenance: "promoted",
    }).returning({ id: rules.id });
    if (opts.priorOverride) {
      await base.db.insert(learningSignals).values({
        accountId, triggeringActionId: `move:prior-${tag}:1`, kind: "external_move", senderAddress: sender,
        senderDomain: null, destination: NEWS, label: "negative",
      });
    }
    const [m] = await base.db.insert(messages).values({
      accountId, mailboxId: mb!.id, bodyHash: `l-${tag}`, dedupKey: `l:${tag}`, subject: "the weekly digest",
      fromAddress: sender, nativeLocator: { folder: NEWS, ref: "4:1" },
    }).returning();
    await base.db.insert(folderState).values({
      messageId: m!.id, accountId: m!.accountId, desiredFolder: NEWS, observedFolder: NEWS, lastSetBy: "us", reconcileStatus: "reconciled", conflict: false,
    });
    const ctxOn = (name: string): ServiceContext =>
      ({ db: dbFor(open(name).db, accountId), accountId, userId: null, now: () => NOW, requestId: name }) as unknown as ServiceContext;
    const state = async () => {
      const [g] = await base.db.select().from(graduations)
        .where(and(eq(graduations.accountId, accountId), eq(graduations.patternKey, patternKey)));
      const [r] = await base.db.select().from(rules).where(eq(rules.id, rule!.id));
      return {
        graduated: g!.graduated, enabled: r!.enabled, stamped: r!.personDecidedAt !== null, demotions: r!.demotions,
      };
    };
    return { accountId, tag, sender, patternKey, ruleId: rule!.id, messageId: m!.id, mailboxId: mb!.id, ctxOn, state };
  }

  type Side = readonly [name: string, run: () => Promise<unknown>];
  /** The gate holds `statement`; `a` starts and waits, `b` starts and waits, both are released. */
  async function race(statement: SQL, a: Side, b: Side): Promise<string[]> {
    const gate = open(`lo-gate-${randomUUID().slice(0, 8)}`);
    let held!: () => void;
    const holding = new Promise<void>((r) => { held = r; });
    let release!: () => void;
    const released = new Promise<void>((r) => { release = r; });
    const gated = gate.db.transaction(async (tx) => {
      await tx.execute(statement);
      held();
      await released;
      throw new Error("gate rolled back");
    }).catch(() => undefined);
    await holding;
    const settle = (p: Promise<unknown>): Promise<string> =>
      p.then(() => "ok", (e: unknown) => codeOf(e) ?? String(e));
    const first = settle(a[1]());
    await untilWaiting(a[0]);
    const second = settle(b[1]());
    await untilWaiting(b[0]);
    release();
    await gated;
    return Promise.all([first, second]);
  }
  const holdSignals = sql`lock table learning_signals in share mode`;
  const holdCounter = (accountId: string): SQL => sql`select 1 from account_sync_state where account_id = ${accountId} for update`;

  for (const first of ["move", "pause"] as const) {
    it(`a move whose override demotes the route and a person's pause of its rule, the ${first} first: both commit`, async () => {
      const w = await learnedRoute({ priorOverride: true, positives: 3, negatives: 0 });
      const move: Side = [`lo-mv-${w.tag}`, () => new MessageService().move(w.ctxOn(`lo-mv-${w.tag}`), w.messageId, { folder: "INBOX" })];
      const pause: Side = [`lo-pz-${w.tag}`, () => new RulesService().update(w.ctxOn(`lo-pz-${w.tag}`), w.ruleId, { enabled: false } as never)];
      const codes = first === "move" ? await race(holdSignals, move, pause) : await race(holdCounter(w.accountId), pause, move);
      expect(codes, "a writer failed").toEqual(["ok", "ok"]);
      expect(await w.state()).toMatchObject({ graduated: false, enabled: false, stamped: true });
    }, 60_000);
  }

  for (const first of ["move", "demotion"] as const) {
    it(`a move that overrides the route and its lifetime demotion, the ${first} first: both commit`, async () => {
      const w = await learnedRoute({ priorOverride: false, positives: 3, negatives: 5 });
      const move: Side = [`lo-mv-${w.tag}`, () => new MessageService().move(w.ctxOn(`lo-mv-${w.tag}`), w.messageId, { folder: "INBOX" })];
      const demote: Side = [`lo-dm-${w.tag}`, () => new LearningService().promoteOrDemote(w.ctxOn(`lo-dm-${w.tag}`), w.patternKey)];
      const codes = first === "move" ? await race(holdSignals, move, demote) : await race(holdCounter(w.accountId), demote, move);
      expect(codes, "a writer failed").toEqual(["ok", "ok"]);
      expect(await w.state()).toMatchObject({ graduated: false, enabled: false, stamped: false, demotions: 1 });
    }, 60_000);
  }

  /** A pending routing card for the route's message, as the pipeline enqueues one. */
  async function cardFor(w: { accountId: string; messageId: string }, folder: string): Promise<string> {
    const [rd] = await base.db.insert(routingDecisions).values({
      accountId: w.accountId, messageId: w.messageId, inputProvenance: "ai", destination: folder, confidence: 0.6, status: "pending_approval",
    }).returning();
    const [a] = await base.db.insert(approvals).values({
      accountId: w.accountId, kind: "routing", messageId: w.messageId, routingDecisionId: rd!.id, action: "move",
      summary: `Route to ${folder}`, payload: { folder }, confidence: 0.6, status: "pending",
    }).returning({ id: approvals.id });
    return a!.id;
  }
  /** Put the route's message where `folder` says, desired and observed. */
  async function placed(messageId: string, folder: string): Promise<void> {
    await base.db.update(folderState).set({ desiredFolder: folder, observedFolder: folder }).where(eq(folderState.messageId, messageId));
  }

  for (const first of ["approval", "pause"] as const) {
    for (const decision of ["approve", "reject"] as const) {
      it(`an approval (${decision}) and a person's pause of the learned rule, the ${first} first: both commit`, async () => {
        const w = await learnedRoute({ priorOverride: false, positives: 3, negatives: 0 });
        await placed(w.messageId, "INBOX");
        const card = await cardFor(w, NEWS);
        const approval: Side = [`lo-ap-${w.tag}`, () => new ApprovalService({}).decide(w.ctxOn(`lo-ap-${w.tag}`), card, { decision })];
        const pause: Side = [`lo-pz-${w.tag}`, () => new RulesService().update(w.ctxOn(`lo-pz-${w.tag}`), w.ruleId, { enabled: false } as never)];
        const codes = first === "approval" ? await race(holdSignals, approval, pause) : await race(holdCounter(w.accountId), pause, approval);
        expect(codes, "a writer failed").toEqual(["ok", "ok"]);
        expect(await w.state(), "the person's pause did not stand").toMatchObject({ enabled: false, stamped: true });
      }, 60_000);
    }
  }

  for (const first of ["approval", "decision"] as const) {
    it(`an approval and a Screener decision on one held message, the ${first} first: both commit`, async () => {
      const w = await learnedRoute({ priorOverride: false, positives: 0, negatives: 0 });
      await base.db.delete(rules).where(eq(rules.id, w.ruleId));
      await placed(w.messageId, SCREENER);
      const card = await cardFor(w, NEWS);
      const ddb = dbFor(open(`lo-dc-${w.tag}`).db, w.accountId);
      const approval: Side = [`lo-ap-${w.tag}`, () => new ApprovalService({}).decide(w.ctxOn(`lo-ap-${w.tag}`), card, { decision: "approve" })];
      const decide: Side = [`lo-dc-${w.tag}`, () => ddb.transaction(async (raw) => applyScreenerDecision(carryDialect(ddb, raw as object) as unknown as Tx, {
        accountId: w.accountId, scope: "sender", address: w.sender, appliedFolder: "INBOX", decision: "yes", stampBaseline: false,
        triggeringActionId: `screener:lo-${w.tag}`, now: NOW, overExisting: "converge", decidedBy: "person",
      }))];
      const codes = first === "approval" ? await race(holdSignals, approval, decide) : await race(holdCounter(w.accountId), decide, approval);
      expect(codes, "a writer failed").toEqual(["ok", "ok"]);
    }, 60_000);
  }

  for (const first of ["approval", "move"] as const) {
    it(`an approval and an in-app move of one message, the ${first} first: both commit`, async () => {
      const w = await learnedRoute({ priorOverride: false, positives: 0, negatives: 0 });
      await placed(w.messageId, "INBOX");
      const card = await cardFor(w, NEWS);
      const approval: Side = [`lo-ap-${w.tag}`, () => new ApprovalService({}).decide(w.ctxOn(`lo-ap-${w.tag}`), card, { decision: "approve" })];
      const move: Side = [`lo-mv-${w.tag}`, () => new MessageService().move(w.ctxOn(`lo-mv-${w.tag}`), w.messageId, { folder: "ohmail/Receipts" })];
      const codes = first === "approval" ? await race(holdCounter(w.accountId), approval, move) : await race(holdCounter(w.accountId), move, approval);
      expect(codes, "a writer failed").toEqual(["ok", "ok"]);
    }, 60_000);
  }

  /* AN APPROVAL AND A PATCH THAT MARKS READ AND FILES ONE MESSAGE: each writes the message's
     `folder_state` row before the change-log counter. Parked at the counter, the first holds the row
     and the second queues behind it, holding nothing the first wants. */
  for (const first of ["patch", "approval"] as const) {
    it(`an approval and a patch that reads and files one message, the ${first} first: both commit`, async () => {
      const w = await learnedRoute({ priorOverride: false, positives: 0, negatives: 0 });
      await placed(w.messageId, "INBOX");
      const card = await cardFor(w, NEWS);
      const approval: Side = [`lo-ap-${w.tag}`, () => new ApprovalService({}).decide(w.ctxOn(`lo-ap-${w.tag}`), card, { decision: "approve" })];
      const patch: Side = [`lo-pt-${w.tag}`, () => new MessageService().patch(w.ctxOn(`lo-pt-${w.tag}`), w.messageId, { unread: false, folder: "ohmail/Receipts" })];
      const codes = first === "patch" ? await race(holdCounter(w.accountId), patch, approval) : await race(holdCounter(w.accountId), approval, patch);
      expect(codes, "a writer failed").toEqual(["ok", "ok"]);
    }, 60_000);
  }

  for (const first of ["pause", "decision"] as const) {
    it(`a person's pause of a learned rule and a Screener decision on its sender, the ${first} first: both commit`, async () => {
      const w = await learnedRoute({ priorOverride: false, positives: 3, negatives: 0 });
      const ddb = dbFor(open(`lo-dc-${w.tag}`).db, w.accountId);
      const decide: Side = [`lo-dc-${w.tag}`, () => ddb.transaction(async (raw) => applyScreenerDecision(carryDialect(ddb, raw as object) as unknown as Tx, {
        accountId: w.accountId, scope: "sender", address: w.sender, appliedFolder: NEWS, decision: "yes", stampBaseline: false,
        triggeringActionId: `screener:lo-${w.tag}`, now: NOW, overExisting: "converge", decidedBy: "person",
      }))];
      const pause: Side = [`lo-pz-${w.tag}`, () => new RulesService().update(w.ctxOn(`lo-pz-${w.tag}`), w.ruleId, { enabled: false } as never)];
      const codes = first === "pause" ? await race(holdCounter(w.accountId), pause, decide) : await race(holdCounter(w.accountId), decide, pause);
      expect(codes, "a writer failed").toEqual(["ok", "ok"]);
      expect((await w.state()).stamped, "neither left the person's stamp").toBe(true);
    }, 60_000);
  }

  /* ── THE INGEST'S OVERRIDE, THROUGH THE REAL WORKER COMMIT ───────────────────────────────
     The fake reports the route's message moved to INBOX in another client; `runSyncCycle`
     adopts it, records the override and, after its commit, runs the switch-off it owes. */
  async function ingestCycle(w: Awaited<ReturnType<typeof learnedRoute>>, fleet: FakeAdapterFleet, name: string) {
    const adapter = fleet.factory(
      { host: "h", port: 143, secure: false, auth: { user: "u", pass: "p" } },
      { accountId: w.accountId, mailboxId: w.mailboxId, onConnectionError: () => {} },
    );
    return runSyncCycle({
      writeAuthority: FIXTURE_LEASE, repo: makeDrizzleRepo(dbFor(open(name).db, w.accountId) as never), adapter,
      accountId: w.accountId, mailboxId: w.mailboxId, storageCap: UNMETERED_STORAGE_CAP, role: "organizer",
      trustedAuthservIds: new Set<string>(),
    });
  }
  /** The route's message, delivered into the route's folder by a first cycle. */
  async function deliveredByTheRoute(w: Awaited<ReturnType<typeof learnedRoute>>) {
    await base.db.delete(folderState).where(eq(folderState.messageId, w.messageId));
    await base.db.delete(messages).where(eq(messages.id, w.messageId));
    const fleet = new FakeAdapterFleet();
    const m = { from: w.sender, subject: "the weekly digest", messageId: `lo-in-${w.tag}@example.invalid` };
    fleet.behave(w.mailboxId, { deliver: [{ ...m, folder: NEWS }] });
    await ingestCycle(w, fleet, `lo-c1-${w.tag}`);
    fleet.behave(w.mailboxId, { deliver: [], externalMoves: [{ ...m, toFolder: "INBOX", uid: 77 }] });
    return fleet;
  }

  it("the ingest's override switches the learned rule off after its commit (the worker's door is real)", async () => {
    const w = await learnedRoute({ priorOverride: true, positives: 3, negatives: 0 });
    const fleet = await deliveredByTheRoute(w);
    await ingestCycle(w, fleet, `lo-c2-${w.tag}`);
    expect(await w.state(), "the rule is still on after the worker's commit").toMatchObject({ graduated: false, enabled: false, demotions: 1 });
    const deltas = await base.db.select({ id: changeLog.entityId }).from(changeLog)
      .where(and(eq(changeLog.accountId, w.accountId), eq(changeLog.entityType, "rule"), eq(changeLog.op, "update")));
    expect(deltas.map((d) => d.id), "the switch-off is announced").toEqual([w.ruleId]);
  }, 60_000);

  it("a switch-off that fails after the ingest's commit is logged by name, and the ingest stands", async () => {
    const w = await learnedRoute({ priorOverride: true, positives: 3, negatives: 0 });
    const fleet = await deliveredByTheRoute(w);
    const log = capture();
    const real = makeDrizzleRepo(dbFor(open(`lo-c2f-${w.tag}`).db, w.accountId) as never);
    const failing = Object.assign(Object.create(real) as object, {
      demoteRoute: async () => { throw new Error("the door is down"); },
    }) as unknown as typeof real;
    const adapter = fleet.factory(
      { host: "h", port: 143, secure: false, auth: { user: "u", pass: "p" } },
      { accountId: w.accountId, mailboxId: w.mailboxId, onConnectionError: () => {} },
    );
    await runSyncCycle({
      writeAuthority: FIXTURE_LEASE, repo: failing, adapter, log,
      accountId: w.accountId, mailboxId: w.mailboxId, storageCap: UNMETERED_STORAGE_CAP, role: "organizer",
      trustedAuthservIds: new Set<string>(),
    });
    expect(log.lines.map((l) => l.event), "the failed switch-off was not named").toContain("sync_route_demotion_failed");
    const [fs] = await base.db.select({ desired: folderState.desiredFolder }).from(folderState)
      .innerJoin(messages, eq(messages.id, folderState.messageId))
      .where(and(eq(messages.accountId, w.accountId), eq(messages.fromAddress, w.sender)));
    expect(fs, "the person's move was not adopted").toEqual({ desired: "INBOX" });
    expect(await w.state(), "the switch-off ran although the door failed").toMatchObject({ enabled: true });
  }, 60_000);

  for (const first of ["ingest", "pause"] as const) {
    it(`the ingest's override and a person's pause of the learned rule, the ${first} first: both commit`, async () => {
      const w = await learnedRoute({ priorOverride: true, positives: 3, negatives: 0 });
      const fleet = await deliveredByTheRoute(w);
      const ingest: Side = [`lo-c2-${w.tag}`, () => ingestCycle(w, fleet, `lo-c2-${w.tag}`)];
      const pause: Side = [`lo-pz-${w.tag}`, () => new RulesService().update(w.ctxOn(`lo-pz-${w.tag}`), w.ruleId, { enabled: false } as never)];
      const codes = first === "ingest" ? await race(holdSignals, ingest, pause) : await race(holdCounter(w.accountId), pause, ingest);
      expect(codes, "a writer failed").toEqual(["ok", "ok"]);
      expect(await w.state(), "the person's pause did not stand").toMatchObject({ graduated: false, enabled: false, stamped: true });
    }, 60_000);
  }

  /* ── A MAILBOX LEAVING ASKS THE BELT: THE RULE-KEY LOCK BEFORE THE MAILBOX ROW ─────────────
     A reader with two held mailboxes, A and B, and Ann's rule. The leaving doors (removal, the
     disabling PATCH) take the account fence, the rule-key lock, then the mailbox row, and ask the
     belt for the presses the leaving mailbox's legs held back. With the rule-key lock after the
     mailbox row, the press and the removal deadlocked (40P01). */
  describe("a mailbox leaving asks the belt", () => {
    // Each case opens several pools; they close with it, not at the file's end.
    afterEach(async () => {
      const done = clients.filter((c) => c !== base);
      clients.splice(0, clients.length, base);
      for (const c of done) await c.close().catch(() => {});
    });
    const mbxSvc = new MailboxService({ keyProvider: StaticKeyProvider.fromSecret(Buffer.alloc(32, 7), 1), allowance: async () => {} });

    function sharedMeta() {
      const store = new Map<number, string>();
      let next = 1;
      const list = async (): Promise<MetaRecordsList> => {
        const records: RawMetaMessage[] = [...store.entries()].map(([ref, raw]) => ({ ref, raw }));
        return { records, count: records.length, bytes: records.reduce((n, r) => n + r.raw.length, 0) };
      };
      return {
        reader: { listMetaRecords: list, async append(raw: string) { store.set(next++, raw); } } as RequestReaderIo,
        organizer: {
          listMetaRecords: list, uidValidity: () => 7_000,
          async ack(raw: string) { store.set(next++, raw); },
          async remove(refs: readonly unknown[]) { for (const r of refs) if (typeof r === "number") store.delete(r); },
        } as RequestOrganizerIo,
      };
    }

    async function leaveWorld(prefix: string) {
      const accountId = randomUUID();
      const tag = accountId.slice(0, 8);
      await base.db.insert(accounts).values({ id: accountId, name: `${prefix}-${tag}` });
      await base.db.insert(accountSyncState).values({ accountId, nextSeq: 0n }).onConflictDoNothing();
      const held: Array<{ id: string; address: string; key: NonNullable<ReturnType<typeof deriveRequestKey>>; meta: ReturnType<typeof sharedMeta> }> = [];
      for (const n of ["a", "b"]) {
        const address = `${prefix}-${n}-${tag}@example.test`;
        const [mb] = await base.db.insert(mailboxes).values({
          accountId, provider: "imap", address, status: "connected", organizerRole: "reader", organizerState: "held",
          organizedByCapabilities: "requests,rules", organizedByKind: "local", organizedByName: `laptop-${n}`,
        }).returning();
        held.push({ id: mb!.id, address, key: deriveRequestKey({ auth: { user: address, pass: tag }, address })!, meta: sharedMeta() });
      }
      const [rule] = await base.db.insert(rules).values({
        accountId, kind: "sender", match: `ann-${tag}@shop.example`, destination: NEWS, priority: 0, enabled: true,
        provenance: "manual", updatedAt: WROTE,
      }).returning({ id: rules.id });
      // Each party on the account's handle over its own pool, as the door and the worker bind theirs.
      const ctxOn = (db: unknown, name: string): ServiceContext =>
        ({ db: dbFor(db as ServicesDb, accountId), accountId, userId: null, now: () => new Date(), requestId: name }) as unknown as ServiceContext;
      const readerCycle = (db: unknown, i: number) => driveOutstandingRequests(dbFor(db as ServicesDb, accountId) as never, {
        mailboxId: held[i]!.id, accountId, installId: "reader-install",
        adapter: { requestReaderIo: () => held[i]!.meta.reader } as unknown as MailboxAdapter, requestKey: held[i]!.key,
      }, { installId: "reader-install", kind: "local" }, new Date(), () => undefined);
      const ruleRows = async () => base.db.select({ id: rules.id }).from(rules).where(eq(rules.accountId, accountId));
      const deletes = async () => (await base.db.select().from(changeLog)
        .where(and(eq(changeLog.accountId, accountId), eq(changeLog.entityType, "rule"), eq(changeLog.op, "delete")))).length;
      const legStates = async () => (await base.db.select({ m: organizerRequests.mailboxId, s: organizerRequests.state })
        .from(organizerRequests).where(eq(organizerRequests.accountId, accountId)))
        .map((r) => `${r.m === held[0]!.id ? "A" : "B"}:${r.s}`).sort();
      return { accountId, tag, held, ruleId: rule!.id, ctxOn, readerCycle, ruleRows, deletes, legStates };
    }
    type LeaveWorld = Awaited<ReturnType<typeof leaveWorld>>;

    /** A connection whose first rule-key lock statement parks its transaction right after it is taken. */
    function parkedAtTheRuleKey(name: string) {
      const o = open(name);
      let parked!: () => void;
      const isParked = new Promise<void>((r) => { parked = r; });
      let resume!: () => void;
      const resumed = new Promise<void>((r) => { resume = r; });
      const db = o.db as unknown as { transaction: (cb: (tx: unknown) => Promise<unknown>, cfg?: unknown) => Promise<unknown> };
      // On the pool's own handle, and run on the caller: an account's handle bound over the pool opens
      // its transactions through this, under its own binding.
      const real = db.transaction;
      let done = false;
      db.transaction = function (this: unknown, cb, cfg) { return real.call(this, async (tx) => {
        const t = tx as { execute: (q: SQL) => Promise<unknown> };
        const exec = t.execute.bind(t);
        t.execute = async (q: SQL) => {
          const out = await exec(q);
          const chunks = (q as unknown as { queryChunks?: unknown[] }).queryChunks ?? [];
          const text = chunks.map((c) => (c && typeof c === "object" && "value" in c ? String((c as { value: unknown }).value) : "")).join("");
          if (!done && text.includes("pg_advisory_xact_lock") && chunks.includes(ACCOUNT_RULE_KEY_LOCK_CLASS)) {
            done = true;
            parked();
            await resumed;
          }
          return out;
        };
        return cb(tx);
      }, cfg); };
      return { db: o.db, isParked, resume };
    }

    type Run = (db: unknown) => Promise<unknown>;
    /** `first` parks after its rule-key lock, `second` starts until it waits, then both go. */
    async function parkedRace(first: [string, Run], second: [string, Run]): Promise<string[]> {
      const settle = (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: unknown) => codeOf(e) ?? String(e));
      const p = parkedAtTheRuleKey(first[0]);
      const a = settle(first[1](p.db));
      if (!(await Promise.race([p.isParked.then(() => true), a.then(() => false)]))) return [await a, "took no rule-key lock"];
      const b = settle(second[1](open(second[0]).db));
      await untilWaiting(second[0]);
      p.resume();
      return Promise.all([a, b]);
    }

    const press = (w: LeaveWorld): Run => (db) => new RulesService().remove(w.ctxOn(db, "press"), w.ruleId);
    const removal = (w: LeaveWorld, i: number): Run => (db) => mbxSvc.delete(w.ctxOn(db, "removal"), w.held[i]!.id);
    const disabling = (w: LeaveWorld, i: number): Run => (db) => mbxSvc.update(w.ctxOn(db, "disable"), w.held[i]!.id, { status: "disabled" });

    for (const [door, leave] of [["removal", removal], ["disabling PATCH", disabling]] as const) {
      for (const first of ["press", "leave"] as const) {
        it(`a rule press and the ${door} of one of its holders, the ${first} first: both commit`, async () => {
          const w = await leaveWorld("lo-lv");
          const p: [string, Run] = [`lo-lv-press-${w.tag}`, press(w)];
          const l: [string, Run] = [`lo-lv-leave-${w.tag}`, leave(w, 1)];
          const codes = first === "press" ? await parkedRace(p, l) : await parkedRace(l, p);
          expect(codes, "a writer failed").toEqual(["ok", "ok"]);
          // The press reached A; B left before or after it. A has not answered: the row stays.
          expect(await w.ruleRows()).toHaveLength(1);
        }, 60_000);
      }
    }

    for (const first of ["ack", "removal"] as const) {
      it(`the reader's ack of A and the removal of B (the last unanswered leg), the ${first} first: both commit, one delete`, async () => {
        const w = await leaveWorld("lo-ak");
        await new RulesService().remove(w.ctxOn(base.db, "press"), w.ruleId);
        await w.readerCycle(base.db, 0);
        await w.readerCycle(base.db, 1);
        expect(await w.legStates()).toEqual(["A:sent", "B:sent"]);
        // Holder A applies the removal and acknowledges it.
        const laptop = await makeTestDb();
        await laptop.insert(mailboxes).values({ id: w.held[0]!.id, accountId: w.accountId, provider: "imap", address: w.held[0]!.address });
        await laptop.insert(rules).values({ accountId: w.accountId, kind: "sender", match: `ann-${w.tag}@shop.example`, destination: NEWS, priority: 0, enabled: true, provenance: "manual" });
        await applyMetaRequests(dbFor(laptop as unknown as ServicesDb, w.accountId), {
          mailboxId: w.held[0]!.id, accountId: w.accountId, installId: "laptop-a",
          adapter: { requestOrganizerIo: () => w.held[0]!.meta.organizer } as unknown as MailboxAdapter, requestKey: w.held[0]!.key,
        }, new Date(), () => undefined);
        const ackName = `lo-ak-ack-${w.tag}`;
        const removeName = `lo-ak-rm-${w.tag}`;
        // The ack parks after its rule-key lock, holding A's request row; the removal parks on B's row.
        const codes = first === "ack"
          ? await parkedRace([ackName, (db) => w.readerCycle(db, 0)], [removeName, removal(w, 1)])
          : await race(sql`select 1 from mailboxes where id = ${w.held[1]!.id} for update`,
            [removeName, () => removal(w, 1)(open(removeName).db)], [ackName, () => w.readerCycle(open(ackName).db, 0)]);
        expect(codes, "a writer failed").toEqual(["ok", "ok"]);
        expect(await w.ruleRows(), "the press stalled").toEqual([]);
        expect(await w.deletes()).toBe(1);
      }, 60_000);
    }

    for (const first of [0, 1]) {
      it(`two holders removed at once, each the other's last leg, ${first === 0 ? "A" : "B"} first: both commit and the row goes once`, async () => {
        const w = await leaveWorld("lo-two");
        await new RulesService().remove(w.ctxOn(base.db, "press"), w.ruleId);
        const codes = await parkedRace([`lo-two-1-${w.tag}`, removal(w, first)], [`lo-two-2-${w.tag}`, removal(w, 1 - first)]);
        expect(codes, "a writer failed").toEqual(["ok", "ok"]);
        expect(await w.ruleRows()).toEqual([]);
        expect(await w.deletes()).toBe(1);
      }, 60_000);
    }

    it("the account row held FOR SHARE blocks neither a disabling PATCH nor a rename, and does block a re-enable", async () => {
      const w = await leaveWorld("lo-sh");
      const gate = open(`lo-sh-gate-${w.tag}`);
      let held!: () => void;
      const holding = new Promise<void>((r) => { held = r; });
      let release!: () => void;
      const released = new Promise<void>((r) => { release = r; });
      const gated = gate.db.transaction(async (tx) => {
        await tx.execute(sql`select 1 from accounts where id = ${w.accountId} for share`);
        held();
        await released;
        throw new Error("gate rolled back");
      }).catch(() => undefined);
      await holding;
      const timeout = new Promise<string>((r) => setTimeout(() => r("blocked"), 10_000));
      const disable = disabling(w, 1)(open(`lo-sh-off-${w.tag}`).db).then(() => "ok", (e: unknown) => codeOf(e) ?? String(e));
      expect(await Promise.race([disable, timeout]), "the disabling PATCH waited on the shared account row").toBe("ok");
      const rename = mbxSvc.update(w.ctxOn(open(`lo-sh-rn-${w.tag}`).db, "rename"), w.held[0]!.id, { displayName: "Work" })
        .then(() => "ok", (e: unknown) => codeOf(e) ?? String(e));
      const later = new Promise<string>((r) => setTimeout(() => r("blocked"), 10_000));
      expect(await Promise.race([rename, later]), "the rename waited on the shared account row").toBe("ok");
      // Only a PATCH that may re-enable reaches the allowance gate, and takes the row exclusively.
      const enableName = `lo-sh-on-${w.tag}`;
      const enable = mbxSvc.update(w.ctxOn(open(enableName).db, "enable"), w.held[1]!.id, { status: "connected" })
        .then(() => "ok", (e: unknown) => codeOf(e) ?? String(e));
      await untilWaiting(enableName);
      release();
      await gated;
      expect(await enable).toBe("ok");
    }, 60_000);
  });
});
