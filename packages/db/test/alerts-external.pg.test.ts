import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { brandDialect } from "../src/dialect/index.js";
import { runMigrations } from "../src/admin.js";
import { PG_TEST_URL, realPgAvailable } from "../src/testing.js";
import { schema, accounts, mailboxes, alertState, alertPassRuns, workerHeartbeats } from "../src/schema.js";
import {
  runAlertPass, writeHeartbeat, refreshHeartbeat, claimHeartbeat, clearHeartbeat, markHeartbeatStopping, alertDriverStatuses, listOpenAlerts,
  type Alert, type AlertSink,
} from "../src/alerts.js";
import { readOrganizerStanding } from "../src/organizer-cycle.js";

/**
 * THE EXTERNAL DEAD-MAN'S SWITCH — the pass driven by something that is not the worker.
 *
 * ## The outage this file is the regression test for
 *
 * On 2026-08-01 the sync worker died and stayed dead for over two hours and nothing told
 * anyone. The `worker_down` alert existed, was correct, and could not fire: `runAlertPass`
 * ran inside the worker process, and a dead process reports nothing. The only evidence of a
 * total outage was an absence — no heartbeat updates, no logs — and it was found by a human
 * noticing a mailbox said "Not synced yet".
 *
 * So the pass now runs somewhere else as well, and this file proves the three properties
 * that has to have. It is a `.pg.test.ts` and not a PGlite one because two of them are
 * concurrency claims about what Postgres does when two sessions write one row, and PGlite
 * has one session by construction — it cannot express the bug, let alone catch it.
 *
 *  1. **It fires on a dead worker and clears on a live one.** Staleness of the heartbeat ROW
 *     is the signal, and the row survives the process that wrote it.
 *  2. **Two drivers page ONCE.** The worker's own pass and the external one overlap by
 *     design — the external one exists precisely to keep running when the worker does not,
 *     which means it runs alongside it whenever the worker is fine. `alert_state`'s
 *     notify-once semantics were enforced by the assumption of a single writer; the claim
 *     is what makes them true with two.
 *  3. **The worker must not resolve what only the external pass can see.** The worker
 *     evaluates with `shards: []`, so `worker_down` is never in its firing set — and
 *     "not firing" must not be read as "fixed".
 *
 * Shard 77 throughout, so nothing here collides with `alerts.pg.test.ts` (shard 99) or with
 * the shipped shard 0 that other files assert on.
 */

const AVAILABLE = await realPgAvailable();
const NOW = new Date("2026-08-01T12:00:00.000Z");
const MIN = 60_000;
const SHARD = 77;
const KEY = `worker_down:${SHARD}`;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const plus = (ms: number): Date => new Date(NOW.getTime() + ms);

interface Spy extends AlertSink {
  /** Every batch this sink was handed, flattened to alert keys. */
  readonly keys: string[];
}

function spy(name: string, accept = true): Spy {
  const keys: string[] = [];
  return {
    name,
    keys,
    async notify(alerts: readonly Alert[]) {
      for (const a of alerts) keys.push(a.key);
      return accept;
    },
  };
}

describe.skipIf(!AVAILABLE)("the external dead-man's switch, on real Postgres", () => {
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let sql: ReturnType<typeof postgres>;

  /** A leader pulse for shard 77, stamped at `at`. */
  const beat = async (at: Date): Promise<void> => {
    await writeHeartbeat(db, {
      shardIndex: SHARD, instanceId: "wkr-deadman", shards: 1, mailboxes: 2, expected: 2,
      accounts: 1, quarantined: 0, degraded: false, lastCycleAt: at, startedAt: ago(60 * MIN),
    }, at);
  };

  const rowFor = async (key: string): Promise<typeof alertState.$inferSelect | undefined> => {
    const [row] = await db.select().from(alertState).where(eq(alertState.alertKey, key));
    return row;
  };

  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    // `max: 4` — the concurrency tests need two passes genuinely in flight at once. With one
    // connection they would serialise in the driver and the test would pass without ever
    // exercising the row lock that is the thing under test.
    sql = postgres(PG_TEST_URL, { max: 4, onnotice: () => {} });
    db = brandDialect(drizzle(sql, { schema }), "pg");
  }, 60_000);

  beforeEach(async () => {
    await db.delete(alertState);
    await db.delete(alertPassRuns);
  });

  it("resolves sync lag when automatic sign-in retries end and reopens for a new sync fault", async () => {
    const [account] = await db.insert(accounts).values({ name: "Sync lag" }).returning();
    const accountId = account!.id;
    const day = 24 * 60 * MIN;
    const key = "sync_lag:critical";
    const pass = (now: Date) => runAlertPass(db, {
      now, shards: [], environment: "production", sinks: [spy("push")],
      parkedAccounts: async (ids) => new Set(ids.filter((id) => id !== accountId)),
    });
    try {
      await db.insert(mailboxes).values({
        accountId, address: accountId, provider: "imap", status: "error",
        errorCode: "auth", failedAt: ago(day), lastSyncAt: ago(2 * day),
      });
      expect((await pass(ago(1))).notified.map((a) => a.key)).toContain(key);
      const expired = await pass(NOW);
      expect(expired.resolved).toContain(key);
      expect((await rowFor(key))?.resolvedAt).toEqual(NOW);
      expect((await pass(plus(MIN))).firing.some((a) => a.kind === "sync_lag")).toBe(false);

      await db.update(mailboxes).set({ errorCode: "connect" }).where(eq(mailboxes.accountId, accountId));
      expect((await pass(plus(2 * MIN))).firing.map((a) => a.key)).toContain(key);
      await db.update(mailboxes).set({ errorCode: "auth", failedAt: null }).where(eq(mailboxes.accountId, accountId));
      expect((await pass(plus(3 * MIN))).firing.map((a) => a.key)).toContain(key);
      await db.update(mailboxes).set({
        status: "connected", errorCode: null, lastSyncAt: plus(4 * MIN),
      }).where(eq(mailboxes.accountId, accountId));
      expect((await pass(plus(4 * MIN))).resolved).toContain(key);
    } finally {
      await db.delete(mailboxes).where(eq(mailboxes.accountId, accountId));
      await db.delete(accounts).where(eq(accounts.id, accountId));
    }
  });

  describe("production mail confirmation", () => {
    const who = { shardIndex: SHARD, instanceId: "wkr-deadman" };
    function inbox() {
      const mail = { ...spy("inbox"), channel: "mail" as const, notifyDigest: async () => true };
      const push = spy("push");
      const pass = (now: Date, shards = [SHARD]) => runAlertPass(db, {
        environment: "production", now, shards, sinks: [mail, push],
      });
      return { mail, push, pass };
    }

    it("reports a fresh surrender as a handover, then detects a missing replacement", async () => {
      await beat(NOW);
      await clearHeartbeat(db, who, NOW);
      const { pass } = inbox();
      const fresh = (await pass(plus(27_000))).firing.find((a) => a.key === KEY);
      expect(fresh).toMatchObject({ cls: "signal", severity: "warning" });
      expect(fresh!.detail).not.toMatch(/threshold|No mailbox/);
      expect((await pass(plus(121_000))).firing.find((a) => a.key === KEY)).toMatchObject({
        cls: "incident", severity: "critical",
      });
      await beat(plus(122_000));
      expect((await pass(plus(123_000))).resolved).toContain(KEY);
    });

    it("preserves the signal flap floor while a later incident starts a fresh confirmation", async () => {
      await beat(NOW);
      await clearHeartbeat(db, who, NOW);
      const { pass, mail } = inbox();
      await pass(plus(1_000));
      await beat(plus(MIN));
      await pass(plus(MIN));
      await clearHeartbeat(db, who, plus(9 * MIN));
      await pass(plus(10 * MIN));
      expect((await rowFor(KEY))?.openedAt).toEqual(plus(1_000));
      await pass(plus(12 * MIN));
      expect(mail.keys).not.toContain(KEY);
      await pass(plus(22 * MIN));
      expect(mail.keys).toContain(KEY);
    });

    it("keeps the drain visible and mutes only that shard until the safety limit", async () => {
      await beat(NOW);
      await markHeartbeatStopping(db, who, NOW);
      await clearHeartbeat(db, who, NOW);
      const { pass, mail, push } = inbox();
      const shards = [SHARD, SHARD + 1];
      await pass(plus(3 * MIN), shards);
      await pass(plus(14 * MIN), shards);
      expect(push.keys).toContain(KEY);
      expect(mail.keys).not.toContain(KEY);
      expect(mail.keys).toContain(`worker_down:${SHARD + 1}`);
      await pass(plus(31 * MIN));
      expect((await rowFor(KEY))?.resolvedAt).toBeNull();
      expect((await rowFor("mail:worker_down"))?.notifiedAt).toEqual(plus(14 * MIN));
    });

    it("escalates an abandoned drain even without a replacement", async () => {
      await beat(NOW);
      await markHeartbeatStopping(db, who, NOW);
      await clearHeartbeat(db, who, NOW);
      const { pass, mail } = inbox();
      await pass(plus(3 * MIN));
      await pass(plus(14 * MIN));
      expect(mail.keys).not.toContain(KEY);
      await pass(plus(31 * MIN));
      expect(mail.keys).toContain(KEY);
    });

    it("pushes once immediately and sends one confirmed mail across overlapping passes", async () => {
      await beat(ago(3 * MIN));
      const { pass, mail, push } = inbox();
      await pass(NOW);
      expect(push.keys).toContain(KEY);
      await pass(plus(10 * MIN - 1));
      expect(mail.keys).not.toContain(KEY);
      await Promise.all([pass(plus(10 * MIN)), pass(plus(10 * MIN))]);
      expect(mail.keys.filter((k) => k === KEY)).toHaveLength(1);
      expect(push.keys.filter((k) => k === KEY)).toHaveLength(1);
    });

    it("restarts after ten clear minutes but keeps confirmation across a short recovery", async () => {
      await beat(ago(3 * MIN));
      const { pass, mail } = inbox();
      await pass(NOW);
      await beat(plus(8 * MIN));
      expect((await pass(plus(9 * MIN))).resolved).toContain(KEY);
      await beat(plus(16 * MIN));
      await pass(plus(18 * MIN));
      await pass(plus(19 * MIN));
      expect((await rowFor(KEY))?.openedAt).toEqual(plus(19 * MIN));
      await beat(plus(27 * MIN));
      expect((await pass(plus(27 * MIN))).resolved).toContain(KEY);
      await pass(plus(29 * MIN));
      expect(mail.keys).not.toContain(KEY);
      await pass(plus(30 * MIN));
      expect(mail.keys.filter((k) => k === KEY)).toHaveLength(1);
    });

    it("mails once over ninety minutes when a worker is down seven minutes out of ten", async () => {
      const { pass, mail } = inbox();
      let down = 0;
      for (let minute = 0; minute < 90; minute++) {
        const now = plus(minute * MIN);
        if (minute % 10 === 0) await beat(now);
        const result = await pass(now);
        if (result.firing.some((a) => a.key === KEY)) down++;
        if (minute < 13) expect(mail.keys).not.toContain(KEY);
      }
      expect(down).toBe(63);
      expect(mail.keys.filter((k) => k === KEY)).toHaveLength(1);
    });

    it("keeps warnings in the digest even when the monitoring source stays dark", async () => {
      await beat(NOW);
      const { mail } = inbox();
      const run = (now: Date) => runAlertPass(db, {
        environment: "production", now, shards: [], sinks: [mail],
        signalSource: { provider: "fixture", project: "sample", since: ago(120 * MIN) },
      });
      const first = await run(NOW);
      expect(first.digest?.lines.some((line) => line.kind === "signal_source_dark")).toBe(true);
      await run(plus(15 * MIN));
      expect(mail.keys.some((k) => k.startsWith("signal_source_dark:"))).toBe(false);
    });
  });

  it("a live heartbeat is quiet, a STALE one pages, and a restored one resolves", async () => {
    await beat(NOW);
    const quiet = await runAlertPass(db, { now: NOW, shards: [SHARD], sinks: [spy("quiet")] });
    expect(quiet.firing.map((a) => a.key)).not.toContain(KEY);

    // The worker dies. Nothing announces it — the row simply stops advancing, which is
    // exactly what a `Crashed` Railway service looks like from the database.
    const dead = spy("pager");
    const outage = await runAlertPass(db, {
      now: plus(10 * MIN), shards: [SHARD], sinks: [dead], source: "api",
    });

    expect(outage.firing.map((a) => a.key)).toContain(KEY);
    expect(outage.notified.map((a) => a.key)).toContain(KEY);
    expect(dead.keys, "the alert has to reach a sink, not merely be computed").toContain(KEY);
    expect(outage.delivered).toContain("pager");

    const opened = await rowFor(KEY);
    expect(opened!.notifiedAt).not.toBeNull();
    expect(opened!.notifyCount).toBe(1);
    // The "Account isolation is absolute, and it binds staff too" invariant — heartbeat and alert metadata only. An operator page carries an age and a
    // rule name and can never carry an address, a subject or a body.
    expect(opened!.detail).toContain("No mailbox is syncing");
    expect(opened!.detail).toContain("wkr-deadman");

    // A standby takes over and starts beating again.
    await beat(plus(10 * MIN));
    const recovered = await runAlertPass(db, {
      now: plus(10 * MIN + 1000), shards: [SHARD], sinks: [spy("after")],
    });
    expect(recovered.resolved).toContain(KEY);
    // ── THE CLAIM THIS ASSERTION CARRIED HAS BEEN SUPERSEDED, DELIBERATELY ─────────────
    //
    // It read "alert_state is what is wrong NOW, never a graveyard", and that sentence was the
    // argument for resolving by DELETE. The argument lost to a defect it could not see: an
    // INSERT cannot be fenced against a row that is not there, so an older pass paused before
    // its observation write arrived at an empty table and recreated — and paged — an incident a
    // newer pass had just resolved. The row now survives its own resolution so the fence has
    // something to stand on, and the graveyard is bounded by count.
    //
    // The property is unchanged where it matters and is now asserted where it is true: nothing
    // is OPEN. That is what every reader means by this table, and `selectOpenAlerts` is the only
    // way any of them reads it.
    const after = await rowFor(KEY);
    expect(after, "the row survives, as evidence for the fence").toBeTruthy();
    expect(after!.resolvedAt, "marked resolved, not open").not.toBeNull();
    // SCOPED TO THIS KEY, because this suite shares one Postgres with every other pg file and
    // other rules are legitimately open in it. Asserting the whole table is empty would be a
    // claim about other tests' fixtures, which is how a green here would start depending on
    // execution order.
    expect((await listOpenAlerts(db)).map((a) => a.alertKey), "and this key is not open")
      .not.toContain(KEY);
  });

  /**
   * WHAT A SIGNED-IN APP IS TOLD, FROM THE SAME ROW AND THE SAME TWO CLOCKS AS THE PAGER. On 12
   * November 2026 the worker was gone for 26 hours; this alert fired and every app still read
   * "Connected · Synced". True in both directions: behind when the pulse or the passes stop, and back
   * only once a pass has finished again.
   */
  it("the apps' signal: behind when the pulse or the passes stop, since the last finished pass, and back when one finishes", async () => {
    const HOUR = 60 * MIN;
    const iso = (d: Date): string => d.toISOString();
    const pulse = { shardIndex: SHARD, shards: 1, mailboxes: 2, expected: 2, accounts: 1, quarantined: 0, degraded: false, aiCircuitOpenSince: null };
    // The read is the newest across shards: nothing else may stand beside this shard's row.
    await db.delete(workerHeartbeats);
    expect(await readOrganizerStanding(db, NOW)).toEqual({ lastCycleAt: null, behind: true, since: null, stoppedAt: null });

    // A leader's first start: no pass yet, measured from its start, so it is given its first passes.
    await writeHeartbeat(db, { ...pulse, instanceId: "wkr-first", lastCycleAt: null, startedAt: ago(MIN) }, NOW);
    expect(await readOrganizerStanding(db, NOW)).toEqual({ lastCycleAt: null, behind: false, since: null, stoppedAt: null });
    // …then a pass finishes, and passes keep finishing.
    const lastPass = plus(MIN);
    await writeHeartbeat(db, { ...pulse, instanceId: "wkr-first", lastCycleAt: lastPass, startedAt: ago(MIN) }, lastPass);
    expect(await readOrganizerStanding(db, plus(2 * MIN))).toEqual({ lastCycleAt: iso(lastPass), behind: false, since: iso(lastPass), stoppedAt: null });

    // The pulse stops (the worker is gone, or waits for its database): two minutes of grace, then behind.
    expect((await readOrganizerStanding(db, plus(3 * MIN))).behind).toBe(false);
    expect(await readOrganizerStanding(db, plus(3 * MIN + 1))).toEqual({ lastCycleAt: iso(lastPass), behind: true, since: iso(lastPass), stoppedAt: null });

    // A long pass in flight is not a stall: the pulse is fresh and the last pass finished 16 minutes
    // ago (a pass gives every mailbox a turn, and a backlog makes it long while new mail still lands).
    await refreshHeartbeat(db, { ...pulse, instanceId: "wkr-first", lastCycleAt: lastPass }, plus(17 * MIN));
    expect(await readOrganizerStanding(db, plus(17 * MIN))).toEqual({ lastCycleAt: iso(lastPass), behind: false, since: iso(lastPass), stoppedAt: null });
    // Alive and doing no work: the pulse is fresh and no pass has finished for half an hour, the
    // age at which the pager calls a mailbox lagging.
    await refreshHeartbeat(db, { ...pulse, instanceId: "wkr-first", lastCycleAt: lastPass }, plus(31 * MIN));
    expect((await readOrganizerStanding(db, plus(31 * MIN))).behind).toBe(false);
    await refreshHeartbeat(db, { ...pulse, instanceId: "wkr-first", lastCycleAt: lastPass }, plus(31 * MIN + 1));
    expect(await readOrganizerStanding(db, plus(31 * MIN + 1))).toEqual({ lastCycleAt: iso(lastPass), behind: true, since: iso(lastPass), stoppedAt: null });

    // The worker returns 26 hours later. Its first pulses know no pass of their own; the row keeps the
    // last one that finished, so "nothing fetched since" stays true while it catches up.
    const back = plus(26 * HOUR);
    await writeHeartbeat(db, { ...pulse, instanceId: "wkr-back", lastCycleAt: null, startedAt: back }, back);
    await refreshHeartbeat(db, { ...pulse, instanceId: "wkr-back", lastCycleAt: null }, new Date(back.getTime() + 10_000));
    expect(await readOrganizerStanding(db, new Date(back.getTime() + 10_000)))
      .toEqual({ lastCycleAt: iso(lastPass), behind: true, since: iso(lastPass), stoppedAt: null });

    // …and back: its first finished pass.
    const firstPass = new Date(back.getTime() + MIN);
    await writeHeartbeat(db, { ...pulse, instanceId: "wkr-back", lastCycleAt: firstPass, startedAt: back }, firstPass);
    expect(await readOrganizerStanding(db, firstPass)).toEqual({ lastCycleAt: iso(firstPass), behind: false, since: iso(firstPass), stoppedAt: null });
  });

  /**
   * A STOP ON PURPOSE IS KEPT, AND CLEARED BY THE NEXT CLAIM. A release first marks the worker as
   * stopping while it still holds its leader fence, then hands its shard back (`clearHeartbeat`:
   * `leader = false`, a fresh pulse); a crash writes nothing. The reader says which of the two the
   * newest row is, from that one row, so a planned stop can be told to a person as an update and a
   * crash never is.
   */
  it("a surrender is read as a stop on purpose, a crash is not, and the next claim clears it", async () => {
    const pulse = { shardIndex: SHARD, shards: 1, mailboxes: 2, expected: 2, accounts: 1, quarantined: 0, degraded: false, aiCircuitOpenSince: null };
    const iso = (at: Date): string => at.toISOString();
    await db.delete(workerHeartbeats);
    const lastPass = plus(MIN);
    await writeHeartbeat(db, { ...pulse, instanceId: "wkr-old", lastCycleAt: lastPass, startedAt: ago(MIN) }, lastPass);
    expect((await readOrganizerStanding(db, plus(2 * MIN))).stoppedAt).toBeNull();

    // The drain starts: the marker is kept on the row while the leader fence remains open.
    const stop = plus(5 * MIN);
    await markHeartbeatStopping(db, { shardIndex: SHARD, instanceId: "wkr-old" }, stop);
    expect(await readOrganizerStanding(db, plus(6 * MIN)))
      .toEqual({ lastCycleAt: iso(lastPass), behind: false, since: iso(lastPass), stoppedAt: iso(stop) });
    const [draining] = await db.select({ leader: workerHeartbeats.leader }).from(workerHeartbeats);
    expect(draining?.leader).toBe(true);

    // The release finishes: the surrender's own instant is kept on the row, and stays while nobody claims.
    await clearHeartbeat(db, { shardIndex: SHARD, instanceId: "wkr-old" }, stop);
    expect(await readOrganizerStanding(db, plus(6 * MIN)))
      .toEqual({ lastCycleAt: iso(lastPass), behind: false, since: iso(lastPass), stoppedAt: iso(stop) });
    expect(await readOrganizerStanding(db, plus(40 * MIN)))
      .toEqual({ lastCycleAt: iso(lastPass), behind: true, since: iso(lastPass), stoppedAt: iso(stop) });

    // A shard handed back long ago does not outvote one that runs: the newest row alone is read.
    await writeHeartbeat(db, { ...pulse, shardIndex: SHARD + 1, instanceId: "wkr-other", lastCycleAt: plus(41 * MIN), startedAt: plus(41 * MIN) }, plus(41 * MIN));
    expect((await readOrganizerStanding(db, plus(41 * MIN))).stoppedAt).toBeNull();
    await db.delete(workerHeartbeats).where(eq(workerHeartbeats.shardIndex, SHARD + 1));

    // The new worker claims the shard: cleared at once, though it is still behind until its first pass.
    const back = plus(45 * MIN);
    await writeHeartbeat(db, { ...pulse, instanceId: "wkr-new", lastCycleAt: null, startedAt: back }, back);
    expect(await readOrganizerStanding(db, back))
      .toEqual({ lastCycleAt: iso(lastPass), behind: true, since: iso(lastPass), stoppedAt: null });

    // It dies without a word: the row still says leader, so this is no stop on purpose.
    expect(await readOrganizerStanding(db, new Date(back.getTime() + 20 * MIN)))
      .toEqual({ lastCycleAt: iso(lastPass), behind: true, since: iso(lastPass), stoppedAt: null });
  });

  /**
   * WHO MAY WRITE THE SHARD'S ROW. The row is what the write fence reads, so it has to follow the lock:
   * it is claimed once, by the session that holds the shard's lock, and from then on only renewed by
   * the instance it names. A renewal that could claim let a leader whose lock was long gone take the
   * row back from its lawful successor.
   */
  const pulseOf = (instanceId: string) => ({
    shardIndex: SHARD, instanceId, shards: 1, mailboxes: 2, expected: 2, accounts: 1, quarantined: 0,
    degraded: false, aiCircuitOpenSince: null, lastCycleAt: null, startedAt: ago(MIN),
  });
  const shardRow = async (): Promise<typeof workerHeartbeats.$inferSelect | undefined> =>
    (await db.select().from(workerHeartbeats).where(eq(workerHeartbeats.shardIndex, SHARD)))[0];

  it("keeps the original degradation open while graceful replacement is still pending", async () => {
    const key = `worker_degraded:${SHARD}`;
    const first = { ...pulseOf("wkr-first"), mailboxes: 1, quarantined: 1, degraded: true };
    const since = ago(11 * MIN);
    const pass = (now: Date, shards: readonly number[] = [SHARD]) =>
      runAlertPass(db, { now, shards, sinks: [spy("pager")] });

    await db.delete(workerHeartbeats).where(eq(workerHeartbeats.shardIndex, SHARD));
    await writeHeartbeat(db, first, since);
    await refreshHeartbeat(db, first, NOW);
    expect((await pass(NOW)).notified.map((alert) => alert.key)).toContain(key);
    const openedAt = (await rowFor(key))?.openedAt;
    expect(openedAt).toEqual(NOW);

    const stoppedAt = plus(1_000);
    await markHeartbeatStopping(db, first, stoppedAt);
    await clearHeartbeat(db, first, stoppedAt);

    for (const seconds of [119, 121]) {
      const pending = await pass(plus(1_000 + seconds * 1_000));
      expect(pending.resolved).not.toContain(key);
      expect(pending.firing.map((alert) => alert.key)).toContain(key);
      expect(await rowFor(key)).toMatchObject({ openedAt, resolvedAt: null });
      expect(pending.firing.map((alert) => alert.key)).toContain(KEY);
    }

    // A pass which does not watch this shard must also leave the incident open past its expiry.
    const unwatched = await pass(plus(35 * MIN), []);
    expect(unwatched.closedUnconfirmed).not.toContain(key);
    expect(await rowFor(key)).toMatchObject({ openedAt, resolvedAt: null });

    const back = plus(36 * MIN);
    const successor = { ...first, instanceId: "wkr-next", startedAt: back };
    await writeHeartbeat(db, successor, back);
    expect(await shardRow()).toMatchObject({ degraded: true, degradedSince: since, stoppingAt: null });
    expect((await pass(back)).firing.map((alert) => alert.key)).toContain(key);
    expect(await rowFor(key)).toMatchObject({ openedAt, resolvedAt: null });

    const recoveredAt = plus(37 * MIN);
    await refreshHeartbeat(db, { ...successor, degraded: false, mailboxes: 2, quarantined: 0 }, recoveredAt);
    expect((await pass(recoveredAt)).resolved).toContain(key);
    expect(await rowFor(key)).toMatchObject({ openedAt, resolvedAt: recoveredAt });
  });

  it("a renewal moves only the row that names its own instance, and says whether it did", async () => {
    await db.delete(workerHeartbeats).where(eq(workerHeartbeats.shardIndex, SHARD));
    await writeHeartbeat(db, pulseOf("wkr-first"), NOW);
    expect(await refreshHeartbeat(db, pulseOf("wkr-first"), plus(1_000))).toBe(true);

    // A successor claims the shard. The first one's renewal finds another holder: it writes
    // nothing and says so, which is how that instance learns it no longer leads.
    await writeHeartbeat(db, pulseOf("wkr-next"), plus(2_000));
    expect(await refreshHeartbeat(db, { ...pulseOf("wkr-first"), mailboxes: 9 }, plus(3_000))).toBe(false);
    expect(await shardRow()).toMatchObject({ instanceId: "wkr-next", leader: true, mailboxes: 2, beatAt: plus(2_000) });
    expect(await refreshHeartbeat(db, pulseOf("wkr-next"), plus(4_000))).toBe(true);

    // …and a row its own instance has surrendered is not renewed either.
    await clearHeartbeat(db, { shardIndex: SHARD, instanceId: "wkr-next" }, plus(5_000));
    expect(await refreshHeartbeat(db, pulseOf("wkr-next"), plus(6_000))).toBe(false);
    expect(await shardRow()).toMatchObject({ instanceId: "wkr-next", leader: false });
  });

  it("a claim lands only for the session that holds the shard's lock", async () => {
    await db.delete(workerHeartbeats).where(eq(workerHeartbeats.shardIndex, SHARD));
    const key = 7_700_000_000_077n;                    // a lock key no worker uses
    const MARK = 770_000_077;                          // …and the first key of a session's mark, likewise
    const holder = postgres(PG_TEST_URL, { max: 1, onnotice: () => {} });
    const other = postgres(PG_TEST_URL, { max: 1, onnotice: () => {} });
    try {
      const [held] = await holder<{ locked: boolean; marked: boolean; pid: number }[]>`
        SELECT pg_try_advisory_lock(${key.toString()}::bigint) AS locked, pg_try_advisory_lock(${MARK}, 1) AS marked,
          pg_backend_pid() AS pid`;
      const [bystander] = await other<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      expect(held).toMatchObject({ locked: true, marked: true });
      const mine = { pid: Number(held!.pid), key, mark: [MARK, 1] } as const;

      // A session that does not hold the lock claims nothing, whatever its process believes.
      expect(await claimHeartbeat(db, pulseOf("wkr-other"), { ...mine, pid: Number(bystander!.pid) }, NOW)).toBe(false);
      expect(await shardRow()).toBeUndefined();
      // The holder's claim lands…
      expect(await claimHeartbeat(db, pulseOf("wkr-holder"), mine, NOW)).toBe(true);
      expect(await shardRow()).toMatchObject({ instanceId: "wkr-holder", leader: true });

      // A session pooler hands a backend on to its next client, pid unchanged. That client takes the
      // lock on it under a mark of its own: a claim of the first session is not this one's to make.
      await holder`SELECT pg_advisory_unlock_all()`;
      await holder`SELECT pg_try_advisory_lock(${key.toString()}::bigint), pg_try_advisory_lock(${MARK}, 2)`;
      expect(await claimHeartbeat(db, pulseOf("wkr-handed-on"), mine, plus(500))).toBe(false);
      expect(await shardRow()).toMatchObject({ instanceId: "wkr-holder", beatAt: NOW });

      // Its session ends and a successor claims. A late claim by the old holder is refused and
      // changes nothing: the lock it names is no longer its own.
      await holder.end({ timeout: 5 });
      for (let i = 0; i < 100; i++) {
        const [left] = await other<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = ${Number(held!.pid)}`;
        if (left!.n === 0) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      await writeHeartbeat(db, pulseOf("wkr-next"), plus(1_000));
      expect(await claimHeartbeat(db, pulseOf("wkr-holder"), mine, plus(2_000))).toBe(false);
      expect(await shardRow()).toMatchObject({ instanceId: "wkr-next", leader: true, beatAt: plus(1_000) });
    } finally {
      await holder.end({ timeout: 5 });
      await other.end({ timeout: 5 });
    }
  });

  it("TWO DRIVERS, ONE PAGE — a pass cannot notify while another is still delivering", async () => {
    await beat(ago(10 * MIN));

    // The interleaving that produces a duplicate page in production, made deterministic:
    // the worker's pass has claimed and is inside its webhook POST when the external pass
    // starts. Under the old read-then-stamp bookkeeping the external pass read
    // `notified_at IS NULL` — the worker had not stamped yet — and paged the same fault a
    // second time, from a second host, with a different `source`.
    const firstKeys: string[] = [];
    let entered!: () => void;
    const inDelivery = new Promise<void>((r) => { entered = r; });
    let release!: (ok: boolean) => void;
    const gate = new Promise<boolean>((r) => { release = r; });
    const slowWebhook: AlertSink = {
      name: "slow-webhook",
      notify(alerts) {
        for (const a of alerts) firstKeys.push(a.key);
        entered();
        return gate;
      },
    };

    const blocked = runAlertPass(db, {
      now: NOW, shards: [SHARD], sinks: [slowWebhook], source: "worker",
    });
    await inDelivery;

    const external = spy("external-webhook");
    const second = await runAlertPass(db, {
      now: NOW, shards: [SHARD], sinks: [external], source: "api",
    });

    expect(second.firing.map((a) => a.key), "the fault is still true").toContain(KEY);
    expect(second.notified.map((a) => a.key)).not.toContain(KEY);
    expect(external.keys, "the second driver must not page a fault already being paged").toEqual([]);

    release(true);
    const first = await blocked;
    expect(first.notified.map((a) => a.key)).toContain(KEY);
    expect(firstKeys).toContain(KEY);

    const row = await rowFor(KEY);
    expect(row!.notifyCount, "exactly one page for one fault").toBe(1);
    expect(new Date(row!.notifiedAt!).getTime()).toBe(NOW.getTime());
  });

  it("two passes launched at the same instant claim through the ROW LOCK, not through luck", async () => {
    await beat(ago(10 * MIN));
    const a = spy("a");
    const b = spy("b");

    const [ra, rb] = await Promise.all([
      runAlertPass(db, { now: NOW, shards: [SHARD], sinks: [a], source: "worker" }),
      runAlertPass(db, { now: NOW, shards: [SHARD], sinks: [b], source: "api" }),
    ]);

    const notified = [...ra.notified, ...rb.notified].filter((x) => x.key === KEY);
    expect(notified, "one fault, one notification, whichever driver won").toHaveLength(1);
    expect([...a.keys, ...b.keys].filter((k) => k === KEY)).toHaveLength(1);
    expect((await rowFor(KEY))!.notifyCount).toBe(1);
  });

  it("A PASS KILLED MID-DELIVERY does not swallow the page — the claim is a LEASE", async () => {
    await beat(ago(10 * MIN));
    const TTL = 30_000;

    // The Vercel function hits `maxDuration`, or the worker is SIGKILLed, while `deliver` is
    // waiting on a webhook. Nothing confirms and nothing releases. If the claim were a plain
    // stamp, this alert would look notified for the full one-hour repeat interval having
    // reached nobody — the failure this entire slice exists to remove, reproduced inside it.
    let entered!: () => void;
    const inDelivery = new Promise<void>((r) => { entered = r; });
    let abandonRelease!: (ok: boolean) => void;
    const abandoned: AlertSink = {
      name: "killed",
      notify: () => {
        entered();
        return new Promise<boolean>((r) => { abandonRelease = r; });
      },
    };
    const killed = runAlertPass(db, {
      now: NOW, shards: [SHARD], sinks: [abandoned], claimTtlMs: TTL,
    });
    await inDelivery;

    // INSIDE the lease, a second driver still must not double-page.
    const during = spy("during");
    const inside = await runAlertPass(db, {
      now: plus(TTL - 1000), shards: [SHARD], sinks: [during], claimTtlMs: TTL,
    });
    expect(inside.notified.map((x) => x.key)).not.toContain(KEY);
    expect(during.keys).toEqual([]);

    // AFTER it, the page nobody received is retried.
    const retry = spy("retry");
    const after = await runAlertPass(db, {
      now: plus(TTL + 1000), shards: [SHARD], sinks: [retry], claimTtlMs: TTL,
    });
    expect(after.notified.map((x) => x.key)).toContain(KEY);
    expect(retry.keys, "a lease that expired must page again, not stay silent").toContain(KEY);
    const confirmed = await rowFor(KEY);
    expect(new Date(confirmed!.notifiedAt!).getTime()).toBe(plus(TTL + 1000).getTime());

    // Now let the killed pass finally come back with a delivery failure. Its release is
    // guarded by the lease value it wrote, which no longer exists, so it must not be able to
    // undo the notification a LATER pass confirmed.
    abandonRelease(false);
    await killed;
    const settled = await rowFor(KEY);
    expect(
      new Date(settled!.notifiedAt!).getTime(),
      "a late pass must only ever be able to undo its OWN claim",
    ).toBe(plus(TTL + 1000).getTime());
    expect(settled!.notifyCount).toBe(1);
  });

  it("the WORKER's pass must not RESOLVE the one rule it refuses to evaluate", async () => {
    await beat(ago(10 * MIN));
    const external = spy("external");
    const opened = await runAlertPass(db, {
      now: NOW, shards: [SHARD], sinks: [external], source: "api",
    });
    expect(opened.notified.map((a) => a.key)).toContain(KEY);

    // The worker's pass, verbatim from `apps/worker/src/index.ts`: `shards: []`, because a
    // process reporting that it is alive is not evidence of anything. `worker_down` is
    // therefore never in its firing set — and an unscoped resolve would read that as "fixed"
    // and DELETE the row the external observer just opened.
    const workerSink = spy("worker");
    const worker = await runAlertPass(db, {
      now: plus(MIN), shards: [], sinks: [workerSink], source: "worker",
    });
    expect(worker.resolved).not.toContain(KEY);

    const survived = await rowFor(KEY);
    expect(survived, "the worker deleting this row is what makes worker_down flap").toBeDefined();
    expect(
      new Date(survived!.openedAt).getTime(),
      "opened_at answers 'how long has this been broken' and must survive every other pass",
    ).toBe(NOW.getTime());

    // The payoff: because the row survived, the next external pass sees an alert that has
    // already been paged. Without the scoping it would re-open with `notified_at` NULL and
    // page again — every two minutes, for as long as the worker stays dead.
    const again = spy("again");
    const third = await runAlertPass(db, {
      now: plus(2 * MIN), shards: [SHARD], sinks: [again], source: "api",
    });
    expect(third.firing.map((a) => a.key)).toContain(KEY);
    expect(third.notified.map((a) => a.key)).not.toContain(KEY);
    // Scoped for the same reason as above: `again.keys` can legitimately carry another rule's
    // key from a fixture this file did not seed. The property is about THIS key.
    expect(again.keys, "a dead worker is one page per repeat interval, not one per pass")
      .not.toContain(KEY);
    expect((await rowFor(KEY))!.notifyCount).toBe(1);
  });

  /**
   * `alert_pass_runs` (cloud 0030) — the upsert PGlite cannot prove.
   *
   * The write is `.insert(alertPassRuns).values(...).onConflictDoUpdate({ target: driver, ... })`,
   * and the one property worth a real Postgres session is that `ON CONFLICT DO UPDATE` really is
   * an UPDATE and not a second row: PGlite has one connection by construction and cannot show two
   * concurrent inserts racing the same constraint, which is exactly the shape of two drivers'
   * passes landing at once.
   */
  it("two drivers' passes land in TWO rows, keyed by their own name — no cross-talk", async () => {
    await beat(ago(10 * MIN));
    const [worker, api] = await Promise.all([
      runAlertPass(db, { now: NOW, shards: [SHARD], sinks: [spy("w")], driver: "worker" }),
      runAlertPass(db, { now: NOW, shards: [SHARD], sinks: [spy("a")], driver: "api" }),
    ]);
    void worker; void api;

    const rows = await db.select().from(alertPassRuns);
    expect(rows.map((r) => r.driver).sort()).toEqual(["api", "worker"]);
    // Each row is its OWN write, not a shared one clobbered by the other's values — the PK is
    // the driver word, so a bug here would show as one row, not two.
    for (const r of rows) expect(new Date(r.ranAt).getTime()).toBe(NOW.getTime());

    const statuses = await alertDriverStatuses(db);
    expect(statuses.map((s) => s.driver)).toEqual(["worker", "api"]);
    expect(statuses.every((s) => s.ranAt !== null)).toBe(true);
  });

  it("a SECOND pass from the SAME driver UPSERTS its row — one row per driver, ever", async () => {
    await beat(ago(10 * MIN));
    await runAlertPass(db, { now: NOW, shards: [SHARD], sinks: [spy("first")], driver: "worker" });
    // A later pass, different counts, same driver: this must UPDATE the one row, not insert a
    // second one under the same primary key (which real Postgres would refuse outright if the
    // code ever regressed to a bare `.insert` without `onConflictDoUpdate`).
    await runAlertPass(db, {
      now: plus(MIN), shards: [SHARD], sinks: [spy("second"), spy("third")], driver: "worker",
    });

    const rows = await db.select().from(alertPassRuns).where(eq(alertPassRuns.driver, "worker"));
    expect(rows, "one row per driver, by construction of the PK").toHaveLength(1);
    expect(new Date(rows[0]!.ranAt).getTime(), "the row reflects the LATEST pass").toBe(
      plus(MIN).getTime(),
    );
  });
});
