import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { accountSettings, accounts, folderState, mailboxes, mailboxCredentials, routingDecisions, SCREENER_SUGGESTION_PROVENANCE, stampMailboxErasure, type Tx } from "@trafficflow/db";
import { makeDb, markScreenerSuggestOwed, screenerSuggestOwed } from "@trafficflow/db/cloud";
import { StaticKeyProvider, createLogger, type Logger } from "@trafficflow/core";
import { BRANDS } from "@trafficflow/core/mail";
import { startWorker, type RunningWorker } from "../src/index.js";
import type { WorkerConfig } from "../src/config.js";
import { workerDatabase } from "./_worker-db.js";
import { prepareIsolatedDb, truncateAll, ISOLATED_DB_RESET_BUDGET_MS } from "./_isolateddb.js";
import { FakeAdapterFleet } from "../../../packages/organizer/test/_fakeadapter.js";
import { ORGANIZER_CONSENT } from "../../../packages/organizer/test/_workerdb.js";
import { threadJoinHealPass } from "@ohmail/organizer/thread-join-heal";

vi.mock("@trafficflow/db/cloud", async (load) => {
  const actual = await load<typeof import("@trafficflow/db/cloud")>();
  const { fakeSpendPort } = await import("../../../packages/organizer/test/_spendport.js");
  const access = async () => ({ ok: true, limits: {
    mailboxes: null, storageBytes: null, canAddMailbox: true, aiEnabled: true,
  }});
  return { ...actual, makeEntitlementsClient: () => ({
    ...fakeSpendPort(), access, accessOrFault: access,
  }) };
});

vi.mock("@ohmail/organizer/thread-join-heal", async (load) => {
  const real = await load<typeof import("@ohmail/organizer/thread-join-heal")>();
  return { ...real, threadJoinHealPass: vi.fn(real.threadJoinHealPass) };
});

/**
 * THE CYCLE TAIL YIELDS TO NEW MAIL, AND ONLY TO NEW MAIL. The per-account passes run as their own
 * queue entry behind each rotation; a slice is PARKED through `tailSliceHook` and every claim is an
 * ORDER in the fleet's trace, never a duration. First, a wake is served before the next slice; second, a
 * resumed walk goes on at its cursor (the owed serve does not run twice); third, a poll cycle does not
 * preempt, and the turn budget yields to whatever is queued.
 */

const KP = StaticKeyProvider.fromSecret(Buffer.alloc(32, 23));
let DB = "";
type Db = ReturnType<typeof makeDb>;
/** A company of the list, whichever it is, as the name of a stranger's address. */
const POSER = `${BRANDS.find((b) => b.gate?.length === 1 && b.gate[0] === b.name.toLowerCase())!.name} AG <${
  ["kundenservice", "gartenbau.example"].join("@")}>`;

async function seedMailbox(db: Db, accountId = randomUUID()): Promise<{ accountId: string; mailboxId: string }> {
  const [row] = await db.insert(mailboxes)
    .values({ accountId, provider: "imap", address: `${randomUUID()}@trafficflow.test` }).returning();
  const enc = await KP.encrypt("pw");
  await db.insert(mailboxCredentials).values({
    mailboxId: row!.id, accountId: row!.accountId, transport: "imap", secretEnc: enc.ciphertext, keyVersion: enc.keyVersion,
    meta: { host: "fake.invalid", port: 1143, secure: false, user: "u" },
  });
  return { accountId, mailboxId: row!.id };
}

async function waitFor(cond: () => boolean | Promise<boolean>, ms: number, label: string): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`timed out after ${ms}ms waiting for ${label}`);
}

/** Every tail slice, with the fleet trace's length when it started — its position in the trace. */
interface Slice { section: string; index: number; pos: number; round: number }

/** A slice matching `when` parks until released; every slice is recorded, parked or not. */
function tailProbe(fleet: FakeAdapterFleet, roundOf: () => number) {
  const slices: Slice[] = [];
  let when: ((s: Slice) => boolean) | null = null;
  let release: (() => void) | null = null;
  let parked = false;
  let sleepMs = 0;
  const hook = async (section: string, index: number): Promise<void> => {
    const s = { section, index, pos: fleet.trace.length, round: roundOf() };
    slices.push(s);
    if (sleepMs > 0) await new Promise((r) => setTimeout(r, sleepMs));
    if (when?.(s)) {
      when = null;
      parked = true;
      await new Promise<void>((r) => { release = () => { parked = false; r(); }; });
    }
  };
  return {
    slices, hook,
    parkAt(pred: (s: Slice) => boolean): void { when = pred; },
    get parked(): boolean { return parked; },
    release(): void { release?.(); release = null; },
    sleepEach(ms: number): void { sleepMs = ms; },
  };
}

function capturingLogger(): { log: Logger; phases: Array<Record<string, unknown>>; healClosed: Array<Record<string, unknown>> } {
  const phases: Array<Record<string, unknown>> = [];
  const healClosed: Array<Record<string, unknown>> = [];
  const log = createLogger({
    service: "worker", level: "info",
    sink: (line) => {
      const o = JSON.parse(line) as Record<string, unknown>;
      if (o.event === "cycle_phases") phases.push(o);
      if (o.event === "thread_join_heal_walk_closed") healClosed.push(o);
    },
  });
  return { log, phases, healClosed };
}

function cfgFor(
  fleet: FakeAdapterFleet, probe: ReturnType<typeof tailProbe>, log: Logger, over: Partial<WorkerConfig> = {},
): WorkerConfig {
  return {
    databaseUrl: DB, keyProvider: KP, sentDomain: "trafficflow.test", adapterFactory: fleet.factory,
    pollIntervalMs: 600_000, rosterIntervalMs: 600_000, lockHeartbeatMs: 60_000,
    alertIntervalMs: 600_000, mailboxRetryMs: 60_000, maxSyncFailures: 50, logger: log,
    tailTurn: { minTurnMs: 1, turnBudgetMs: 600_000 }, tailSliceHook: probe.hook,
    ...over,
  };
}

/** The first `sync_start` of `mailboxId` at or after trace position `from`, or Infinity. */
function syncStartFrom(fleet: FakeAdapterFleet, mailboxId: string, from: number): number {
  return fleet.indicesOf(mailboxId, "sync_start").find((i) => i >= from) ?? Infinity;
}

describe("the cycle tail yields to new mail", () => {
  const managed = workerDatabase("worker_cycle");
  beforeAll(async () => { DB = await prepareIsolatedDb("trafficflow_worker_cycle_tail"); }, 120_000);
  beforeEach(async () => { await truncateAll(DB); }, ISOLATED_DB_RESET_BUDGET_MS);

  const closers: Array<() => Promise<void>> = [];
  const releases: Array<() => void> = [];
  afterEach(async () => {
    for (const r of releases.splice(0)) { try { r(); } catch { /* ignore */ } }
    for (const c of closers.splice(0)) { try { await c(); } catch { /* ignore */ } }
  }, ISOLATED_DB_RESET_BUDGET_MS);

  async function warm(
    db: Db, over: Partial<WorkerConfig> = {},
    beforeStart?: (firstAccount: string, probe: ReturnType<typeof tailProbe>, secondAccount: string) => Promise<void>,
  ): Promise<{ worker: RunningWorker; fleet: FakeAdapterFleet; probe: ReturnType<typeof tailProbe>;
      phases: Array<Record<string, unknown>>; healClosed: Array<Record<string, unknown>>;
      a: { accountId: string; mailboxId: string };
      b: { accountId: string; mailboxId: string } }> {
    const fleet = new FakeAdapterFleet();
    const { log, phases, healClosed } = capturingLogger();
    const probe = tailProbe(fleet, () => phases.length);
    releases.push(() => probe.release());
    const a = await seedMailbox(db);
    const b = await seedMailbox(db);
    await beforeStart?.(a.accountId, probe, b.accountId);
    const worker = await startWorker(cfgFor(fleet, probe, log, over));
    closers.push(() => worker.stop());
    await waitFor(() => worker.stats().mailboxes === 2, 20_000, "both mailboxes attached");
    if (beforeStart === undefined) {
      await waitFor(() => phases.length >= 1, 20_000, "the first tail walk to finish");
    }
    return { worker, fleet, probe, phases, healClosed, a, b };
  }

  // Parked inside a slice, B's doorbell rings: nothing visits B while the slice holds the queue
  // (the tail is a queue entry), and once released B is visited BEFORE the walk's next slice.
  it("serves a wake that rang during a tail slice before the walk's next slice", async () => {
    const db = makeDb(DB);
    const { fleet, probe, b } = await warm(db, {}, async (_accountId, first) => {
      first.parkAt((s) => s.section === "rule_retro" && s.index === 0);
    });
    await waitFor(() => probe.parked, 20_000, "a slice of the first walk to park");

    const rang = fleet.trace.length;
    fleet.signal.get(b.mailboxId)!();
    await new Promise((r) => setTimeout(r, 150));
    expect(syncStartFrom(fleet, b.mailboxId, rang), "B was visited while a tail slice held the queue")
      .toBe(Infinity);

    const parkedAt = probe.slices.length;
    probe.release();
    await waitFor(() => syncStartFrom(fleet, b.mailboxId, rang) < Infinity, 20_000, "B's visit");
    await waitFor(() => probe.slices.length > parkedAt, 20_000, "the walk's next slice");
    const next = probe.slices[parkedAt]!;
    expect(
      syncStartFrom(fleet, b.mailboxId, rang),
      `the walk ran ${next.section}[${next.index}] before the woken mailbox — trace ${fleet.describeTrace()}`,
    ).toBeLessThan(next.pos);
    expect(next, "the resumed walk did not go on at its cursor").toMatchObject({ section: "rule_retro", index: 1 });
  }, 120_000);

  it("runs a requested erasure before a pending sync on the next tail round", async () => {
    const db = makeDb(DB);
    const { fleet, probe, a, b } = await warm(db, {}, async (_accountId, first) => {
      first.parkAt(() => true);
    });
    await waitFor(() => probe.parked, 20_000, "the first tail slice");
    expect(probe.slices[0]).toMatchObject({ section: "mailbox_erasure", index: 0, round: 0 });
    await db.transaction(async (tx) => {
      await tx.update(mailboxes).set({ status: "disabled" }).where(eq(mailboxes.id, a.mailboxId));
      await stampMailboxErasure(tx as unknown as Tx, { ...a, now: new Date() });
    });

    const wake = fleet.trace.length;
    fleet.signal.get(b.mailboxId)!();
    expect(syncStartFrom(fleet, b.mailboxId, wake)).toBe(Infinity);
    probe.release();
    await waitFor(() => syncStartFrom(fleet, b.mailboxId, wake) < Infinity, 20_000, "the pending sync");
    const [erased] = await db.select({ done: mailboxes.erasureDoneAt }).from(mailboxes)
      .where(eq(mailboxes.id, a.mailboxId));
    expect(erased?.done).toBeInstanceOf(Date);
  }, 120_000);

  // A walk that yielded goes on where it stopped: A's owed serve ran in this walk, A is marked
  // owed again while the walk is parked, and the resumed walk finishes WITHOUT serving A a second
  // time. The next walk does serve it — the observable is live, not merely absent.
  it("resumes a walk at its cursor, so the owed serve does not run twice in one walk", async () => {
    const db = makeDb(DB);
    const owed = async (accountId: string): Promise<boolean> =>
      (await db.select().from(screenerSuggestOwed).where(eq(screenerSuggestOwed.accountId, accountId))).length > 0;
    // Startup attachments can kick a walk independently. Seed the mark and arm the park before they start.
    const { fleet, probe, phases, a, b } = await warm(db, {}, async (accountId, probe) => {
      await db.insert(accounts).values({ id: accountId, name: "a" }).onConflictDoNothing();
      await db.insert(accountSettings).values({ accountId, autoSuggestAt: new Date() })
        .onConflictDoUpdate({ target: accountSettings.accountId, set: { autoSuggestAt: new Date() } });
      await markScreenerSuggestOwed(db as unknown as Tx, accountId);
      expect(await owed(accountId), "the fixture could not mark the account owed").toBe(true);
      probe.parkAt((s) => s.section === "rule_retro" && s.index === 0);
    });
    await waitFor(() => probe.parked, 20_000, "the walk to park after the owed serve");
    expect(probe.slices.some((s) => s.section === "screener_suggest_owed"), "the owed serve did not run").toBe(true);
    expect(await owed(a.accountId), "the owed serve did not clear its mark").toBe(false);

    await new Promise((r) => setTimeout(r, 5));
    await markScreenerSuggestOwed(db as unknown as Tx, a.accountId);
    const walks = phases.length;
    fleet.signal.get(b.mailboxId)!();
    probe.release();
    await waitFor(() => phases.length > walks, 20_000, "the resumed walk to finish");
    expect(Number(phases[walks]!.turns), "the walk never yielded, so nothing resumed").toBeGreaterThan(1);
    expect(await owed(a.accountId), "the resumed walk served the owed account again — it restarted at the top").toBe(true);

    fleet.signal.get(a.mailboxId)!();
    await waitFor(async () => !(await owed(a.accountId)), 20_000, "the NEXT walk to serve and clear the mark");
  }, 120_000);

  it("visits a newly held sender before continuing the maintenance walk", async () => {
    const db = makeDb(DB);
    const { fleet, probe, a } = await warm(db, {}, async (accountId, first) => {
      await db.insert(accounts).values({ id: accountId, name: "a" }).onConflictDoNothing();
      await db.insert(accountSettings).values({ accountId, autoSuggestAt: new Date(), screeningScope: "all_time" });
      await db.update(mailboxes).set(ORGANIZER_CONSENT).where(eq(mailboxes.accountId, accountId));
      first.parkAt((s) => s.section === "rule_retro" && s.index === 0);
    });
    await waitFor(() => probe.parked, 20_000, "the maintenance slice to park");
    const parkedAt = probe.slices.length;
    probe.parkAt((s) => s.section === "rule_retro" && s.index === 1);
    fleet.behave(a.mailboxId, {
      deliver: [{
        from: ["stranger", "first-contact.test"].join("@"),
        subject: "A first letter", messageId: randomUUID(),
      }],
    });
    const wake = fleet.trace.length;
    fleet.signal.get(a.mailboxId)!();
    probe.release();
    await waitFor(() => probe.parked, 20_000, "maintenance to resume");
    expect(syncStartFrom(fleet, a.mailboxId, wake)).toBeLessThan(Infinity);
    const [held] = await db.select({ folder: folderState.desiredFolder }).from(folderState)
      .where(eq(folderState.accountId, a.accountId));
    expect(held?.folder).toBe("ohmail/Screener");
    expect(probe.slices.slice(parkedAt).map((s) => s.section)).toEqual([
      "screener_suggest_owed", "rule_retro",
    ]);
  }, 120_000);

  it("files a letter posing as a company in the visit that takes it in, before any tail slice", async () => {
    const db = makeDb(DB);
    const { fleet, probe, a } = await warm(db, {}, async (accountId, first) => {
      await db.insert(accounts).values({ id: accountId, name: "a" }).onConflictDoNothing();
      await db.insert(accountSettings).values({ accountId, screeningScope: "all_time" });
      await db.update(mailboxes).set(ORGANIZER_CONSENT).where(eq(mailboxes.accountId, accountId));
      first.parkAt((s) => s.section === "rule_retro" && s.index === 0);
    });
    await waitFor(() => probe.parked, 20_000, "the maintenance slice to park");
    // The walk is past the tail's own filing section: only the visit can file the letter before this slice.
    probe.parkAt((s) => s.section === "rule_retro" && s.index === 1);
    fleet.behave(a.mailboxId, { deliver: [{
      from: POSER, subject: "Letzte Erinnerung: Ihre Zahlungsmethode ist abgelaufen", messageId: randomUUID(),
    }] });
    fleet.signal.get(a.mailboxId)!();
    probe.release();
    await waitFor(() => probe.parked, 20_000, "maintenance to resume");
    const [filed] = await db.select({ folder: folderState.desiredFolder }).from(folderState)
      .where(eq(folderState.accountId, a.accountId));
    expect(filed?.folder).toBe("ohmail/Quarantine");
  }, 120_000);

  // No bill and no failed check: the letter waits until the model has answered, and not a slice longer.
  it("files a letter posing as a company as soon as a model has called it Spam", async () => {
    const db = makeDb(managed.seed);
    const screen = vi.fn(async () => ({
      destination: "ohmail/Quarantine" as const, confidence: 0.8, rationale: "A forged sender.", spam: true,
    }));
    const { fleet, probe, a } = await warm(db, {
      databaseUrl: managed.worker,
      entitlements: { url: "http://127.0.0.1:9", secret: "fixture-only".repeat(3) },
      classifier: { classify: screen, screen },
    }, async (accountId, tail) => {
      await db.insert(accounts).values({ id: accountId, name: "fixture" }).onConflictDoNothing();
      await db.insert(accountSettings).values({ accountId, autoSuggestAt: new Date(Date.now() - 60_000), screeningScope: "all_time" });
      await db.update(mailboxes).set(ORGANIZER_CONSENT).where(eq(mailboxes.accountId, accountId));
      tail.parkAt((slice) => slice.section === "rule_retro" && slice.index === 0);
    });
    // The managed ground is one database for the file: the next case starts on an empty one.
    closers.push(() => truncateAll(managed.seed));
    await waitFor(() => probe.parked, 20_000, "the maintenance slice to park");
    probe.parkAt((slice) => slice.section === "rule_retro" && slice.index === 1);
    fleet.behave(a.mailboxId, { deliver: [{
      from: POSER, subject: "Eine neue Version ist bereit, aktualisieren Sie heute", messageId: randomUUID(),
    }] });
    fleet.signal.get(a.mailboxId)!();
    probe.release();
    await waitFor(() => probe.parked, 20_000, "maintenance to resume");
    expect(screen).toHaveBeenCalledTimes(1);
    const [filed] = await db.select({ folder: folderState.desiredFolder }).from(folderState)
      .where(eq(folderState.accountId, a.accountId));
    expect(filed?.folder).toBe("ohmail/Quarantine");
  }, 120_000);

  it("visits another fresh hold when a wake interrupts the owed section itself", async () => {
    const db = makeDb(managed.seed);
    const screen = vi.fn(async () => ({
      destination: "ohmail/News" as const, confidence: 0.8, rationale: "A periodic bulletin.", spam: false,
    }));
    const { fleet, probe, a } = await warm(db, {
      databaseUrl: managed.worker,
      entitlements: { url: "http://127.0.0.1:9", secret: "fixture-only".repeat(3) },
      classifier: { classify: screen, screen },
    }, async (firstId, tail, secondId) => {
      for (const [index, accountId] of [firstId, secondId].entries()) {
        await db.insert(accounts).values({ id: accountId, name: "fixture" }).onConflictDoNothing();
        await db.insert(accountSettings).values({ accountId, autoSuggestAt: new Date(Date.now() - 60_000), screeningScope: "all_time" });
        await db.update(mailboxes).set(ORGANIZER_CONSENT).where(eq(mailboxes.accountId, accountId));
        await db.insert(screenerSuggestOwed).values({ accountId, owedAt: new Date(Date.now() - 10_000 + index * 1000) });
      }
      tail.parkAt((slice) => slice.section === "screener_suggest_owed" && slice.index === 0);
    });
    await waitFor(() => probe.parked, 20_000, "the first owed visit");
    const beforeWake = probe.slices.length;
    probe.parkAt((slice) => slice.section === "rule_retro" && slice.index === 0);
    fleet.behave(a.mailboxId, { deliver: [{
      from: ["second-hold", "first-contact.test"].join("@"),
      subject: "A freshly held letter", messageId: randomUUID(),
    }] });
    const wake = fleet.trace.length;
    fleet.signal.get(a.mailboxId)!();
    probe.release();
    await waitFor(() => probe.parked, 20_000, "maintenance to begin");
    const [held] = await db.select({ folder: folderState.desiredFolder }).from(folderState)
      .where(eq(folderState.accountId, a.accountId));
    expect(held?.folder).toBe("ohmail/Screener");
    const resumedOwed = probe.slices.slice(beforeWake).filter((slice) => slice.section === "screener_suggest_owed");
    expect(syncStartFrom(fleet, a.mailboxId, wake)).toBeLessThan(Infinity);
    const stored = await db.select({ messageId: routingDecisions.messageId }).from(routingDecisions)
      .where(and(eq(routingDecisions.accountId, a.accountId),
        eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE)));
    expect(stored).toHaveLength(1);
    expect(screen).toHaveBeenCalledTimes(1);
    expect(resumedOwed.map((slice) => slice.index)).toEqual([0, 1]);
    expect(await db.select().from(screenerSuggestOwed)).toHaveLength(0);
  }, 120_000);

  // A poll cycle queued behind a parked slice does not cut the walk: every remaining slice
  // runs before the next visit, and the walk finishes in one turn.
  it("does not yield to a poll cycle that carries no wake", async () => {
    const db = makeDb(DB);
    const { fleet, probe, phases, a, b } = await warm(db, { pollIntervalMs: 60 });
    probe.parkAt((s) => s.section === "rule_retro" && s.index === 0);
    await waitFor(() => probe.parked, 20_000, "a walk to park");
    await new Promise((r) => setTimeout(r, 200));
    const from = fleet.trace.length;
    const parkedAt = probe.slices.length;
    const walks = phases.length;
    probe.release();
    await waitFor(() => phases.length > walks, 20_000, "the parked walk to finish");
    const rest = probe.slices.slice(parkedAt).filter((s) => s.pos >= from);
    expect(rest.length, "the walk's resumed slice was not recorded").toBeGreaterThan(0);
    const firstVisit = Math.min(syncStartFrom(fleet, a.mailboxId, from), syncStartFrom(fleet, b.mailboxId, from));
    expect(rest[0]!.pos, `a poll cycle ran inside the walk — trace ${fleet.describeTrace()}`)
      .toBeLessThanOrEqual(firstVisit);
    expect(Number(phases[walks]!.turns), "the walk yielded with no wake").toBe(1);
  }, 120_000);

  // With no wake at all, a turn past its budget yields to what is queued: a poll cycle's visit
  // lands between two slices of one walk, and the walk takes more than one turn.
  it("yields to a queued poll cycle once a turn has run its budget", async () => {
    const db = makeDb(DB);
    const { fleet, probe, phases } = await warm(db, {
      pollIntervalMs: 60, tailTurn: { minTurnMs: 1, turnBudgetMs: 40 },
    });
    probe.sleepEach(25);
    const from = probe.slices.length;
    const starts = () => probe.slices.slice(from).filter((s) => s.section === "mailbox_erasure" && s.index === 0);
    await waitFor(() => starts().length >= 2, 30_000, "the start and end of a whole walk under the budget");
    const [start, end] = starts();
    expect(end!.round).toBe(start!.round + 1);
    const visits = fleet.trace.filter((e, i) => e.event === "sync_start" && i >= start!.pos && i < end!.pos);
    expect(visits.length, `no visit ran inside a walk past its budget — trace ${fleet.describeTrace()}`)
      .toBeGreaterThan(0);
    expect(Number(phases[start!.round]!.turns), "the walk never yielded to its budget").toBeGreaterThan(1);
  }, 120_000);

  // A heal its slice clock cut is owed: the next walk goes on at its cursor with what is left of
  // the group budget, and once it finishes the six-hour gate is shut again.
  it("resumes a heal its slice clock cut in the next walk, then shuts the gate", async () => {
    const heal = vi.mocked(threadJoinHealPass);
    heal.mockClear();
    heal.mockImplementationOnce(async (deps) => ({
      groupsScanned: 1, merged: 0, messagesMoved: 0, skipped: 0, failed: 0, refusedUncorroborated: 0,
      capped: false, cut: true, cursor: { accountId: deps.accountId!, subject: "Alpha" },
    }));
    const db = makeDb(DB);
    const { fleet, phases, healClosed, a } = await warm(db);
    const cutAccount = heal.mock.calls[0]![0].accountId!;

    let walks = phases.length;
    fleet.signal.get(a.mailboxId)!();
    await waitFor(() => heal.mock.calls.length >= 3, 20_000, "the cut heal to resume");
    const resumed = heal.mock.calls[2]![0];
    expect(resumed.accountId).toBe(cutAccount);
    expect(resumed.cursor).toEqual({ accountId: cutAccount, subject: "Alpha" });
    expect(resumed.maxGroups).toBe(199);
    expect(typeof resumed.until).toBe("function");
    expect(resumed.widespread).toBeInstanceOf(Map);
    expect(resumed.widespread, "the walk's memo was not handed to every slice").toBe(heal.mock.calls[0]![0].widespread);

    await waitFor(() => phases.length > walks, 20_000, "the resuming walk to finish");
    walks = phases.length;
    fleet.signal.get(a.mailboxId)!();
    await waitFor(() => phases.length > walks, 20_000, "one more walk");
    expect(heal.mock.calls, "a finished heal ran again inside its period").toHaveLength(3);
    const closed = healClosed.filter((o) => o.accountId === cutAccount);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ scanned: 1, slices: 2, more: false });
  }, 120_000);
});
