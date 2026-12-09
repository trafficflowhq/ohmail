import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { accountSettings, contacts, mailboxFolders, messageInstances, messages, rules } from "@trafficflow/db";
import { runMigrations } from "@trafficflow/db/admin";
import { realPgAvailable } from "@trafficflow/db/testing";
import { UNMETERED_STORAGE_CAP } from "@trafficflow/core";
import { ImapAdapter, parseRef, type ImapCursor, type MailboxAdapter } from "@trafficflow/core/adapters/imap";
import { buildSeedReview, dbFor, type ServiceContext } from "@trafficflow/services";
import { runSyncCycle } from "@ohmail/organizer/sync";
import { makeHarness, rawClient, DB_URL } from "../../../packages/organizer/test/_workerenv.js";
import { rigAppendDate } from "../../../test/support/rig-append-date.js";
import { INGEST_RUN_BOUNDS } from "../src/config.js";
import { ingestRunRepository } from "../src/ingest-run.js";
import { FIXTURE_LEASE } from "../../../packages/organizer/test/_door.js";

/**
 * THE WHOLE SENT FOLDER — GreenMail and real Postgres.
 *
 * Sent used to be read only down to its newest
 * 2 000 letters, behind a UID watermark that also kept every older letter out for good. Three
 * claims, each across the adapter, the ingest and the cursor rows the next cycle reads back:
 *
 *  1. A NEW mailbox whose Sent folder holds more than 2 000 letters imports every one of them.
 *  2. An EXISTING mailbox imported under the old bound — newest letters stored, cursor at the top
 *     (or its sweep at the lowest stored letter) — reads its older letters, and stores none twice.
 *  3. Live mail keeps arriving while that backfill is still going.
 *  4. On a mailbox whose sent-mail review was answered, the people those older letters were written
 *     to land as accepted (contacts), silently: the review is not offered again for them. Anyone a
 *     rule already decides, or the answered review already showed, keeps that decision.
 */

const AVAILABLE = await realPgAvailable(DB_URL);

type Harness = Awaited<ReturnType<typeof makeHarness>>;

function eml(o: { from: string; to: string; subject: string; messageId: string; extra?: readonly string[]; date?: Date }): string {
  return [
    `Date: ${(o.date ?? new Date(Date.UTC(2024, 0, 1))).toUTCString()}`,
    ...(o.extra ?? []),
    `Message-ID: <${o.messageId}>`, `From: ${o.from}`, `To: ${o.to}`, `Subject: ${o.subject}`,
    "Content-Type: text/plain; charset=utf-8", "", "body text",
  ].join("\r\n");
}

/**
 * Append old sent letters in chronological order. Fixed dates keep them before the mailbox was
 * connected and avoid GreenMail's noon-hour parsing issue. `to` names each recipient.
 */
async function seedSent(
  h: Harness, mids: readonly string[], to: (i: number) => string = () => "anna@x.example",
  shape: (i: number) => { from?: string; extra?: readonly string[] } = () => ({}),
): Promise<void> {
  const c = await rawClient(h.cfg);
  try {
    const list = await c.list();
    if (!list.some((f) => f.path === "Sent")) await c.mailboxCreate("Sent");
    for (const [i, mid] of mids.entries()) {
      const how = shape(i);
      const at = rigAppendDate(0, Date.UTC(2024, 0, 1 + Math.floor(i / 60), 6, i % 60));
      await c.append("Sent", eml({ from: how.from ?? h.cfg.auth.user, to: to(i), subject: mid, messageId: mid, extra: how.extra ?? [], date: at }), ["\\Seen"], at);
    }
  } finally {
    await c.logout();
  }
}

async function appendTo(h: Harness, folder: string, mid: string, from: string): Promise<void> {
  const c = await rawClient(h.cfg);
  try {
    await c.append(folder, eml({ from, to: folder === "Sent" ? "anna@x.example" : h.cfg.auth.user, subject: mid, messageId: mid }));
  } finally {
    await c.logout();
  }
}

/** Every stored Message-ID of this mailbox, with how many rows carry it. */
async function storedIds(h: Harness): Promise<Map<string, number>> {
  const rows = await h.db.select({ mid: messages.messageIdHeader }).from(messages)
    .where(eq(messages.mailboxId, h.mailboxId));
  const out = new Map<string, number>();
  for (const r of rows) if (r.mid) out.set(r.mid, (out.get(r.mid) ?? 0) + 1);
  return out;
}

/** Sent instances by UID: a UID recorded twice is a duplicate the backfill made. */
async function sentInstanceUids(h: Harness): Promise<number[]> {
  const rows = await h.db.select({ uid: messageInstances.uid }).from(messageInstances)
    .where(and(eq(messageInstances.mailboxId, h.mailboxId), eq(messageInstances.folder, "Sent")));
  return rows.map((r) => Number(r.uid)).sort((a, b) => a - b);
}

async function contactSet(h: Harness): Promise<Set<string>> {
  const rows = await h.db.select({ address: contacts.address }).from(contacts).where(eq(contacts.accountId, h.accountId));
  return new Set(rows.map((r) => r.address));
}

function ctxFor(h: Harness): ServiceContext {
  return { db: dbFor(h.db, h.accountId), accountId: h.accountId, userId: null, now: () => new Date(), requestId: "r" };
}

async function adapterWith(h: Harness, maxBatchMessages?: number): Promise<ImapAdapter> {
  const a = new ImapAdapter(h.cfg, maxBatchMessages === undefined ? {} : { maxBatchMessages });
  await a.connect();
  return a;
}

/**
 * The worker's own deps: letters are stored in RUNS (`INGEST_RUN_BOUNDS`, over the repository the
 * worker gives runs to), as production stores them — not one transaction per letter.
 */
function depsOf(h: Harness, adapter: MailboxAdapter, calls?: string[]) {
  return {
    repo: calls === undefined ? ingestRunRepository(h.repo) : recording(ingestRunRepository(h.repo), calls), adapter, accountId: h.accountId, mailboxId: h.mailboxId,
    storageCap: UNMETERED_STORAGE_CAP, writeAuthority: FIXTURE_LEASE, ingestRuns: INGEST_RUN_BOUNDS,
  };
}

/**
 * The adapter as the old bound left the mailbox: this cycle's Sent creates BELOW `cut` are never
 * handed over, while the cursor advances to the top of the folder — newest letters stored, the
 * watermark above them, the older letters never read.
 */
function oldBound(inner: MailboxAdapter, cut: number): MailboxAdapter {
  return new Proxy(inner, {
    get(t, prop, recv) {
      if (prop === "changesSince") {
        return async (c: ImapCursor, ...rest: unknown[]) => {
          const batch = await (t as unknown as { changesSince: (...a: unknown[]) => ReturnType<MailboxAdapter["changesSince"]> })
            .changesSince(c, ...rest);
          return {
            ...batch,
            creates: batch.creates.filter((ch) => ch.locator.folder !== "Sent" || parseRef(ch.locator.ref).uid >= cut),
          };
        };
      }
      const v = Reflect.get(t, prop, recv);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
}

/**
 * The run repository, recording which of the two writes each transaction makes, in order — the
 * account's change-log counter (`persistNewRun`'s last statement) must be the last lock a run takes.
 */
function recording<T extends object>(repo: T, calls: string[]): T {
  let txs = 0;
  const watch = (inner: object, tx: number): object => new Proxy(inner, {
    get(obj, prop, recv) {
      const v = Reflect.get(obj, prop, recv) as unknown;
      if (typeof v !== "function") return v;
      if (prop === "persistNewRun" || prop === "learnHistoricCorrespondents") {
        return (...a: unknown[]) => { calls.push(`${tx}:${String(prop)}`); return (v as (...x: unknown[]) => unknown).apply(obj, a); };
      }
      return (v as (...x: unknown[]) => unknown).bind(obj);
    },
  });
  return new Proxy(repo, {
    get(obj, prop, recv) {
      const v = Reflect.get(obj, prop, recv) as unknown;
      if (prop === "transaction" && typeof v === "function") {
        return <R>(fn: (r: object) => Promise<R>) => (v as (f: (r: object) => Promise<R>) => Promise<R>).call(obj, (inner) => fn(watch(inner, ++txs)));
      }
      return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(obj) : v;
    },
  });
}

async function drain(h: Harness, adapter: MailboxAdapter, maxCycles: number): Promise<number> {
  for (let i = 1; i <= maxCycles; i++) {
    const out = await runSyncCycle(depsOf(h, adapter));
    if (!out.hasBacklog) return i;
  }
  return maxCycles;
}

describe.skipIf(!AVAILABLE)("the whole Sent folder (GreenMail + real Postgres)", () => {
  beforeAll(async () => { await runMigrations(DB_URL); });
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => { for (const c of closers.splice(0)) await c(); });

  it("a new mailbox with more than 2 000 sent letters imports every one of them", async () => {
    const h = await makeHarness();
    closers.push(() => h.adapter.close());
    const tag = randomUUID().slice(0, 8);
    const mids = Array.from({ length: 2_050 }, (_, i) => `full-${tag}-${i}@trafficflow.test`);
    await seedSent(h, mids);
    const adapter = await adapterWith(h);
    closers.push(() => adapter.close());

    await drain(h, adapter, 60);

    const stored = await storedIds(h);
    const missing = mids.filter((m) => !stored.has(m));
    // Under the old bound this reads 50: the oldest letters were never read.
    expect(missing.length, `oldest missing: ${missing.slice(0, 3).join(", ")}`).toBe(0);
    expect(mids.filter((m) => (stored.get(m) ?? 0) > 1)).toEqual([]);
    const uids = await sentInstanceUids(h);
    expect(uids.length).toBe(mids.length);
    expect(new Set(uids).size).toBe(uids.length);
  }, 600_000);

  it("a mailbox imported under the old bound backfills its older sent letters, none twice, while live mail arrives", async () => {
    const h = await makeHarness();
    closers.push(() => h.adapter.close());
    const tag = randomUUID().slice(0, 8);
    const older = Array.from({ length: 20 }, (_, i) => `older-${tag}-${i}@trafficflow.test`);
    const newest = Array.from({ length: 10 }, (_, i) => `newest-${tag}-${i}@trafficflow.test`);
    // Who each letter was written to. `shown` is in an older letter AND a stored newest one, so the
    // answered review showed them; `ruled` has a rule that screens them out; the rest are new people.
    const shown = `shown-${tag}@people.example`;
    const ruled = `ruled-${tag}@people.example`;
    const domainRuled = `d-${tag}@ruled-${tag}.example`;
    const strangersFriend = `friend-${tag}@people.example`;
    const robot = `noreply-${tag}@people.example`;
    const autoTarget = `ooo-${tag}@people.example`;
    const person = (i: number) => `p${i}-${tag}@people.example`;
    // Older letters 2..6 are the cases the silent path must NOT accept; 7.. are ordinary people.
    const special: Record<number, string> = { 2: domainRuled, 3: strangersFriend, 4: robot, 5: autoTarget };
    const recipient = (i: number): string =>
      i === 0 || i === older.length ? shown : i === 1 ? ruled : special[i] ?? (i < older.length ? person(i) : `n${i}-${tag}@people.example`);
    await seedSent(h, [...older, ...newest], recipient, (i) =>
      i === 3 ? { from: `colleague-${tag}@people.example` }                 // in Sent, but not written by the account
        : i === 5 ? { extra: ["Auto-Submitted: auto-replied"] }          // a machine wrote it
          : {});
    const cut = older.length + 1;

    // The state the bound left: the newest ten stored, the Sent cursor at the top of the folder.
    const bounded = await adapterWith(h);
    closers.push(() => bounded.close());
    await drain(h, oldBound(bounded, cut), 10);
    const before = await storedIds(h);
    expect(newest.every((m) => before.get(m) === 1)).toBe(true);
    expect(older.some((m) => before.has(m))).toBe(false);
    const [sentRow] = await h.db.select().from(mailboxFolders)
      .where(and(eq(mailboxFolders.mailboxId, h.mailboxId), eq(mailboxFolders.folder, "Sent")));
    expect(Number(sentRow!.uidnext)).toBe(older.length + newest.length + 1);
    // The person answered the sent-mail review after that import, and screened `ruled` out by hand.
    await h.db.insert(accountSettings).values({ accountId: h.accountId, seedConfirmedAt: new Date() })
      .onConflictDoUpdate({ target: accountSettings.accountId, set: { seedConfirmedAt: new Date() } });
    await h.db.insert(rules).values({ accountId: h.accountId, kind: "sender", match: ruled, destination: "ohmail/Screened", priority: 0 });
    await h.db.insert(rules).values({ accountId: h.accountId, kind: "domain", match: `ruled-${tag}.example`, destination: "ohmail/Screened", priority: 0 });
    const contactsBefore = await contactSet(h);

    // A small pass budget, so the backfill takes several cycles and live mail lands in between.
    const adapter = await adapterWith(h, 4);
    closers.push(() => adapter.close());
    const first = await runSyncCycle(depsOf(h, adapter));
    expect(first.hasBacklog).toBe(true);
    const liveIn = `live-in-${tag}@x.example`;
    const liveSent = `live-sent-${tag}@trafficflow.test`;
    await appendTo(h, "INBOX", liveIn, "anna@x.example");
    await appendTo(h, "Sent", liveSent, h.cfg.auth.user);

    const second = await runSyncCycle(depsOf(h, adapter));
    const during = await storedIds(h);
    // The arrival does not wait behind the backfill.
    expect(during.get(liveIn)).toBe(1);
    expect(second.hasBacklog).toBe(true);
    expect(older.filter((m) => !during.has(m)).length).toBeGreaterThan(0);

    const calls: string[] = [];
    for (let i = 0; i < 40; i++) {
      const out = await runSyncCycle(depsOf(h, adapter, calls));
      if (!out.hasBacklog) break;
    }
    // CONTACTS BEFORE THE COUNTER, in every run that learns: the learn is never made after the run's
    // rows (whose last statement locks the account's change-log counter), the order every writer keeps.
    const runs = new Map<string, string[]>();
    for (const c of calls) {
      const [tx, what] = c.split(":") as [string, string];
      runs.set(tx, [...(runs.get(tx) ?? []), what]);
    }
    const learningRuns = [...runs.values()].filter((w) => w.includes("persistNewRun") && w.includes("learnHistoricCorrespondents"));
    expect(learningRuns.length, calls.join(",")).toBeGreaterThan(0);
    // Each learn is the run's FIRST write, immediately ahead of that run's rows.
    for (const w of learningRuns) {
      expect(w[0], w.join(",")).toBe("learnHistoricCorrespondents");
      for (const [i, what] of w.entries()) if (what === "learnHistoricCorrespondents") expect(w[i + 1], w.join(",")).toBe("persistNewRun");
    }

    const after = await storedIds(h);
    // Under the old bound every older letter stays missing: the watermark sat above them.
    expect(older.filter((m) => !after.has(m))).toEqual([]);
    expect([...older, ...newest, liveSent].filter((m) => after.get(m) !== 1)).toEqual([]);
    expect(after.get(liveIn)).toBe(1);
    const uids = await sentInstanceUids(h);
    expect(uids.length).toBe(older.length + newest.length + 1);
    expect(new Set(uids).size).toBe(uids.length);

    // THE PEOPLE OF THAT HISTORY ARE ACCEPTED, SILENTLY. Each new person the backfill revealed is a
    // contact now — what the gate reads as a known sender — and none of them is a question again.
    const learned = await contactSet(h);
    const people = Array.from({ length: older.length - 7 }, (_, k) => person(k + 7));
    expect(people.filter((p) => !learned.has(p))).toEqual([]);
    // Never more than the review would have offered, and only from letters the account wrote: a
    // domain-ruled person, the recipient of a colleague's letter filed in Sent, a robot address and
    // the recipient of a machine-written letter are none of them contacts.
    expect([domainRuled, strangersFriend, robot, autoTarget].filter((p) => learned.has(p))).toEqual([]);
    // An explicit decision stands: the screened-out person is no contact and keeps the one rule.
    expect(learned.has(ruled)).toBe(false);
    const ruleRows = await h.db.select().from(rules)
      .where(and(eq(rules.accountId, h.accountId), eq(rules.match, ruled)));
    expect(ruleRows.map((r) => [r.destination, r.enabled])).toEqual([["ohmail/Screened", true]]);
    // The answered review showed `shown` (a letter stored by then names them): ticked or not, that
    // answer is theirs, and the backfill does not overrule it.
    expect(learned.has(shown)).toBe(contactsBefore.has(shown));
    // No new question: the review offers nobody fresh to decide about.
    const review = await buildSeedReview(ctxFor(h));
    expect(review.candidates.filter((c) => c.fresh && !c.alreadyDecided).map((c) => c.address)).toEqual([]);
  }, 300_000);

  it("a bounded mailbox whose Sent sweep sat at its lowest stored letter backfills below it", async () => {
    const h = await makeHarness();
    closers.push(() => h.adapter.close());
    const tag = randomUUID().slice(0, 8);
    const older = Array.from({ length: 12 }, (_, i) => `older-${tag}-${i}@trafficflow.test`);
    const newest = Array.from({ length: 8 }, (_, i) => `newest-${tag}-${i}@trafficflow.test`);
    await seedSent(h, [...older, ...newest]);
    const cut = older.length + 1;

    const bounded = await adapterWith(h);
    closers.push(() => bounded.close());
    await drain(h, oldBound(bounded, cut), 10);
    // The windowed shape the bound left: the sweep's position at the lowest stored letter, and no
    // watermark yet (the old Sent sweep set one only at the top of the folder).
    await h.db.update(mailboxFolders).set({ scanNextUid: BigInt(cut), uidnext: 0n })
      .where(and(eq(mailboxFolders.mailboxId, h.mailboxId), eq(mailboxFolders.folder, "Sent")));

    // The worker's turns, as it schedules them: a history sweep opens on a due turn (and on the first
    // visit after a restart). The sweep in progress finishes at the top of the folder; the next one
    // starts at UID 1 now, where the old Sent sweep restarted at the oldest letter already stored.
    const adapter = await adapterWith(h);
    closers.push(() => adapter.close());
    for (let turn = 0; turn < 4; turn++) {
      await runSyncCycle({ ...depsOf(h, adapter), startHistorySweep: true });
    }

    const after = await storedIds(h);
    expect(older.filter((m) => !after.has(m))).toEqual([]);
    expect([...older, ...newest].filter((m) => after.get(m) !== 1)).toEqual([]);
    const uids = await sentInstanceUids(h);
    expect(uids.length).toBe(older.length + newest.length);
    expect(new Set(uids).size).toBe(uids.length);
  }, 300_000);

  it("whoever an answered review may have shown keeps that answer, across a later answer and newer letters", async () => {
    const h = await makeHarness();
    closers.push(() => h.adapter.close());
    const tag = randomUUID().slice(0, 8);
    // Six stored letters, oldest first, each to its own person, then a first answer.
    const stored = Array.from({ length: 6 }, (_, i) => `stored-${tag}-${i}@trafficflow.test`);
    const to = (i: number) => `s${i}-${tag}@people.example`;
    await seedSent(h, stored, to);
    const adapter = await adapterWith(h);
    closers.push(() => adapter.close());
    await drain(h, adapter, 10);
    const answer = async () => h.db.insert(accountSettings).values({ accountId: h.accountId, seedConfirmedAt: new Date() })
      .onConflictDoUpdate({ target: accountSettings.accountId, set: { seedConfirmedAt: new Date() } });
    await answer();
    // Newer own letters arrive, and the review is answered again: the oldest letter's person may
    // have been shown (and unticked) the first time, and an untick records nothing.
    const c = await rawClient(h.cfg);
    for (let i = 0; i < 4; i++) {
      await c.append("Sent", eml({ from: h.cfg.auth.user, to: `later${i}-${tag}@people.example`, subject: "later", messageId: `later-${tag}-${i}@trafficflow.test` }), ["\\Seen"]);
    }
    await c.logout();
    await drain(h, adapter, 10);
    await answer();

    // An older letter, read late, names that oldest person. A scope worked out again today (a scan of
    // three, say) would no longer reach them and would accept them against the untick.
    const learn = h.repo.learnHistoricCorrespondents.bind(h.repo) as unknown as (...a: unknown[]) => Promise<number>;
    const added = await learn(h.accountId, h.mailboxId, [{ author: h.cfg.auth.user, recipients: [to(0), `fresh-${tag}@people.example`] }], { scanLimit: 3 });
    const learned = await contactSet(h);
    expect(learned.has(to(0)), "named by an own letter stored by the answer: their answer stands").toBe(false);
    expect(learned.has(`fresh-${tag}@people.example`), "never named before: accepted").toBe(true);
    expect(added).toBe(1);
  }, 120_000);
});
