import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { asc, eq, or } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import { mailboxes, workflows, workflowRuns, type Tx } from "@trafficflow/db";
import type { DraftPort } from "@trafficflow/core";
import {
  workflowDrainPass, WORKFLOW_DRAIN_MAX_PER_PASS, STALE_CLAIM_MS,
} from "../src/workflow-cron.js";

/**
 * ═══ THE DRAIN TAKES A BATCH, NOT WHATEVER HAS ACCUMULATED ═════════════════════════════════
 *
 * Both of this pass's reads selected every matching row — `pending` with no `LIMIT` and no order,
 * and the reaper's `running` the same. `workflow_runs` is state a caller adds to one enqueue at a
 * time and nothing prunes, so one account's backlog became the length of the list the shared pass
 * then ran to completion. That is the actual way one account pins a pass every other account's
 * runs wait behind, and no ceiling anywhere saw it.
 *
 * The three properties that make a batch ceiling honest rather than a truncation: it is applied at
 * the READ, the deferred rows keep their status, and the ORDER is stable so the next pass takes
 * the NEXT batch — an unordered `LIMIT` hands back the same rows for ever while the oldest never
 * move. Each is a case below.
 */

const NOW = new Date("2026-09-13T12:00:00Z");
const MOCK: DraftPort = {
  async draft() { return { subject: "Re:", body: "b", rationale: "r" }; },
};

type Db = Awaited<ReturnType<typeof makeTestDb>>;

async function account(db: Db): Promise<string> {
  const accountId = randomUUID();
  await db.insert(mailboxes).values({ accountId, provider: "imap", address: "g@tf.example" });
  return accountId;
}

/**
 * `n` pending runs of a step that touches nothing, enqueued one millisecond apart so `created_at`
 * orders them — which is what the batch's fairness rests on.
 */
async function enqueue(db: Db, accountId: string, n: number): Promise<string[]> {
  const [wf] = await db.insert(workflows).values({
    accountId, name: "wf", enabled: true,
    steps: [{ tool: "add_kb_entry", args: { title: "t", content: "c" } }],
    trigger: { kind: "manual" },
  }).returning();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const [run] = await db.insert(workflowRuns).values({
      accountId, workflowId: wf!.id, status: "pending", trigger: { kind: "manual" },
      createdAt: new Date(NOW.getTime() - (n - i) * 1_000),
    }).returning();
    ids.push(run!.id);
  }
  return ids;
}

describe("the workflow drain is bounded at the read", () => {
  it("takes at most the batch and leaves the rest PENDING, not failed and not dropped", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    const over = 5;
    await enqueue(db, accountId, WORKFLOW_DRAIN_MAX_PER_PASS + over);

    const res = await workflowDrainPass(db as unknown as Tx, { drafter: MOCK, accountId }, NOW);

    expect(res.drained).toBe(WORKFLOW_DRAIN_MAX_PER_PASS);
    const left = await db.select({ id: workflowRuns.id })
      .from(workflowRuns).where(eq(workflowRuns.status, "pending"));
    expect(left).toHaveLength(over);
  });

  /**
   * ── THE FAIRNESS CASE ─────────────────────────────────────────────────────────────────────
   *
   * A `LIMIT` with no `ORDER BY` is not a batch, it is a sample: PostgreSQL may answer with any
   * rows it likes and nothing stops it answering with the same ones next pass while the oldest
   * enqueue is never reached. So the batch is the OLDEST, and what is left is the newest.
   */
  it("takes the OLDEST enqueues, so the deferred rows are the next pass's batch", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    const over = 3;
    const ids = await enqueue(db, accountId, WORKFLOW_DRAIN_MAX_PER_PASS + over);

    await workflowDrainPass(db as unknown as Tx, { drafter: MOCK, accountId }, NOW);

    const left = await db.select({ id: workflowRuns.id })
      .from(workflowRuns).where(eq(workflowRuns.status, "pending"))
      .orderBy(asc(workflowRuns.createdAt));
    expect(left.map((r) => r.id)).toEqual(ids.slice(-over));
  });

  /** The second pass finishes them — the ceiling defers work, it does not lose it. */
  it("the next pass drains what the first one deferred", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    const over = 4;
    await enqueue(db, accountId, WORKFLOW_DRAIN_MAX_PER_PASS + over);

    await workflowDrainPass(db as unknown as Tx, { drafter: MOCK, accountId }, NOW);
    const second = await workflowDrainPass(db as unknown as Tx, { drafter: MOCK, accountId }, NOW);

    expect(second.drained).toBe(over);
    expect(await db.select({ id: workflowRuns.id })
      .from(workflowRuns).where(eq(workflowRuns.status, "pending"))).toHaveLength(0);
  });

  /**
   * ── THE CLOCK ─────────────────────────────────────────────────────────────────────────────
   *
   * A count bounds the LIST and not the WORK: a run executes steps and a step can call a model, so
   * the pass also stops CLAIMING once the poll that scheduled it has elapsed. Driven at zero,
   * which is the deployment that polls faster than its drain runs: nothing may be claimed, and
   * nothing may be broken either — every row is still `pending` for the next pass.
   */
  it("claims nothing once the pass deadline has passed, and leaves every row pending", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    await enqueue(db, accountId, 3);

    const res = await workflowDrainPass(
      db as unknown as Tx, { drafter: MOCK, accountId, passDeadlineMs: 0 }, NOW,
    );

    expect(res.drained).toBe(0);
    expect(await db.select({ id: workflowRuns.id })
      .from(workflowRuns).where(eq(workflowRuns.status, "pending"))).toHaveLength(3);
  });

  /**
   * THE POSITIVE CONTROL. An ordinary backlog — one under the ceiling, with the pass's own
   * deadline — drains completely, so every refusal above is a ceiling firing and not the pass
   * having stopped working.
   */
  it("drains an ordinary backlog whole", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    await enqueue(db, accountId, 7);

    const res = await workflowDrainPass(db as unknown as Tx, { drafter: MOCK, accountId }, NOW);

    expect(res.drained).toBe(7);
    expect(await db.select({ id: workflowRuns.id })
      .from(workflowRuns).where(eq(workflowRuns.status, "pending"))).toHaveLength(0);
  });

  /**
   * The reaper's read carries the same ceiling. A dead worker's `running` rows accumulate exactly
   * as `pending` ones do; requeueing is cheap but not free, and an unbounded requeue feeds an
   * unbounded drain one statement later.
   */
  it("requeues at most the batch of stale claims in one pass", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    const over = 2;
    const ids = await enqueue(db, accountId, WORKFLOW_DRAIN_MAX_PER_PASS + over);
    const stranded = new Date(NOW.getTime() - STALE_CLAIM_MS - 60_000);
    for (const id of ids) {
      await db.update(workflowRuns).set({ status: "running", claimedAt: stranded })
        .where(eq(workflowRuns.id, id));
    }

    // The deadline stops the drain half, so this measures the REAPER alone.
    const res = await workflowDrainPass(
      db as unknown as Tx, { drafter: MOCK, accountId, passDeadlineMs: 0 }, NOW,
    );

    expect(res.reaped).toBe(WORKFLOW_DRAIN_MAX_PER_PASS);
    expect(await db.select({ id: workflowRuns.id })
      .from(workflowRuns).where(eq(workflowRuns.status, "running"))).toHaveLength(over);
  });
});

/**
 * ═══ ONE BOUNDED READ INSTEAD OF TWO EMPTY READS ═════════════════════════════════════════
 *
 * An account with no workflow runs still paid two separate selects on `workflow_runs` per worker
 * turn — one looking for an abandoned claim, one looking for a pending run — each with its own
 * account binding. The two kinds of candidate now travel in ONE statement, each half keeping its
 * own order and its own ceiling. The counting proxy below watches the pass's own reads: counting
 * stops at the first write, because everything after it belongs to the claim and the run,
 * not to the candidate read.
 */
type QueryableClient = {
  query: (sql: string, params?: unknown[], options?: unknown) => Promise<unknown>;
};

function countingReads(db: Db) {
  const client = (db as unknown as { _: { session: { client: QueryableClient } } })._.session.client;
  const originalQuery = client.query;
  let reads = 0;
  let sealed = false;
  client.query = (sql: string, params?: unknown[], options?: unknown): Promise<unknown> => {
    // Only the pass's OWN reads are counted; the first write ends them, because everything after
    // it belongs to the claim and the run. The leading `(` is the union's own paren.
    if (!sealed && /^\s*\(?\s*select\b/i.test(sql)) reads += 1;
    if (/^\s*(insert|update|delete|begin)\b/i.test(sql)) sealed = true;
    return originalQuery.call(client, sql, params, options);
  };
  const seal = () => { sealed = true; };
  const proxy: Db = new Proxy(db, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== "function") return value;
      const method = value as (...args: unknown[]) => unknown;
      // The claim runs inside `db.transaction`, whose statements bypass the client counter.
      if (prop === "transaction" || prop === "update" || prop === "insert" || prop === "delete") {
        return (...args: unknown[]) => {
          seal();
          return method.apply(target, args);
        };
      }
      return method.bind(target);
    },
  });
  return {
    proxy,
    reads: () => {
      client.query = originalQuery;
      return reads;
    },
  };
}

describe("the stale-claim and pending reads are one bounded read", () => {
  it("an account with no runs needs one bounded read", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    const { proxy, reads } = countingReads(db);

    const res = await workflowDrainPass(proxy as unknown as Tx, { drafter: MOCK, accountId }, NOW);

    expect(res).toEqual({ drained: 0, reaped: 0 });
    expect(reads()).toBe(1);
  });

  /**
   * The pending half of the combined read must be the drained one: with the stale side empty
   * there is no second read, and the run claimed is the row the first statement already returned.
   */
  it("a pending run is drained on the first pass", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    const [runId] = await enqueue(db, accountId, 1);
    const { proxy, reads } = countingReads(db);

    const res = await workflowDrainPass(proxy as unknown as Tx, { drafter: MOCK, accountId }, NOW);

    expect(res.drained).toBe(1);
    expect(reads()).toBe(1);
    const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, runId!));
    expect(run!.status).toBe("succeeded");
  });

  /**
   * The requeued row must be eligible for the pending scan IN THAT SAME PASS: the combined read
   * ran before the requeue, so the pass reads pending again after requeueing — and the stranded
   * run finishes here, not on a later one.
   */
  it("a stale running claim is requeued and drained on the same pass", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    const [runId] = await enqueue(db, accountId, 1);
    await db.update(workflowRuns)
      .set({ status: "running", claimedAt: new Date(NOW.getTime() - STALE_CLAIM_MS - 60_000) })
      .where(eq(workflowRuns.id, runId!));

    const res = await workflowDrainPass(db as unknown as Tx, { drafter: MOCK, accountId }, NOW);

    expect(res).toEqual({ drained: 1, reaped: 1 });
    const [run] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, runId!));
    expect(run!.status).toBe("succeeded");
  });

  /**
   * The combined read must not widen what the pass touches: a claim inside the threshold is a
   * live worker's, and `failed` is terminal. Neither is requeued, claimed or written.
   */
  it("a fresh claim and a terminal failure are untouched", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    const [freshId, failedId] = await enqueue(db, accountId, 2);
    const fresh = new Date(NOW.getTime() - 60_000);
    await db.update(workflowRuns).set({ status: "running", claimedAt: fresh })
      .where(eq(workflowRuns.id, freshId!));
    await db.update(workflowRuns).set({ status: "failed" })
      .where(eq(workflowRuns.id, failedId!));

    const res = await workflowDrainPass(db as unknown as Tx, { drafter: MOCK, accountId }, NOW);

    expect(res).toEqual({ drained: 0, reaped: 0 });
    const [freshRun, failedRun] = await db.select().from(workflowRuns)
      .where(or(eq(workflowRuns.id, freshId!), eq(workflowRuns.id, failedId!)));
    expect(freshRun!.status).toBe("running");
    expect(freshRun!.claimedAt?.toISOString()).toBe(fresh.toISOString());
    expect(failedRun!.status).toBe("failed");
  });

  /**
   * THE TWO CEILINGS ARE INDEPENDENT. A stale batch in the statement does not shrink the pending
   * batch: the pass still drains a full batch of pending runs, the requeued claim (oldest of all)
   * is drained first, and what remains pending is the NEWEST, not a row the stale half pushed out.
   */
  it("the oldest pending batch is independent of the stale batch", async () => {
    const db = await makeTestDb();
    const accountId = await account(db);
    const over = 3;
    const pendingIds = await enqueue(db, accountId, WORKFLOW_DRAIN_MAX_PER_PASS + over);
    const [wf] = await db.insert(workflows).values({
      accountId, name: "wf", enabled: true,
      steps: [{ tool: "add_kb_entry", args: { title: "t", content: "c" } }],
      trigger: { kind: "manual" },
    }).returning();
    // Enqueued BEFORE every pending row, claimed long before the threshold.
    const strandedAt = new Date(NOW.getTime() - (WORKFLOW_DRAIN_MAX_PER_PASS + over + 2) * 1_000);
    const [strandedRun] = await db.insert(workflowRuns).values({
      accountId, workflowId: wf!.id, status: "running", trigger: { kind: "manual" },
      claimedAt: new Date(strandedAt.getTime() - STALE_CLAIM_MS - 60_000), createdAt: strandedAt,
    }).returning();

    const res = await workflowDrainPass(db as unknown as Tx, { drafter: MOCK, accountId }, NOW);

    expect(res.reaped).toBe(1);
    expect(res.drained).toBe(WORKFLOW_DRAIN_MAX_PER_PASS);
    const [stranded] = await db.select().from(workflowRuns).where(eq(workflowRuns.id, strandedRun!.id));
    expect(stranded!.status).toBe("succeeded");
    const left = await db.select({ id: workflowRuns.id })
      .from(workflowRuns).where(eq(workflowRuns.status, "pending"))
      .orderBy(asc(workflowRuns.createdAt));
    expect(left.map((r) => r.id)).toEqual(pendingIds.slice(-(over + 1)));
  });
});
