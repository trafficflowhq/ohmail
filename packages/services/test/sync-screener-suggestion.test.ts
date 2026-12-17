import { createRequire } from "node:module";
import { dialect } from "@trafficflow/db/dialect";
import * as suggestions from "../src/dto/screener-suggestion.js";
import * as materializers from "../src/dto/materialize.js";
import { PageByteBudget } from "../src/sync-page-byte-budget.js";
import type { SyncChange } from "@ohmail/wire";
import { describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { makeTestDb } from "@trafficflow/db/testing";
import {
  accountSettings, approvals, changeLog, contacts, folderState, mailboxes, messages, routingDecisions,
  storeScreenerSuggestion, SCREENER_SUGGESTION_PROVENANCE, expireRoutingApprovalsBatch, ROUTING_EXPIRY_BATCH,
} from "@trafficflow/db";
import { ScreenerService, SyncService, dbFor, type ServiceContext } from "../src/index.js";
import { bridgeTx } from "../src/context.js";
import { resetScreeningState } from "../src/consent-reset.js";

/**
 * THE NARROW SUGGESTION ENTITY ON `/sync`, watched at the wire: one change per purchase, the
 * entity carrying the VERDICT and never the stored `rationale`, tombstones for a re-buy's
 * replaced row and for a reset. MUTATION-WATCH (each run red, restored): `dto/materialize.ts`
 * add `rationale: r.rationale ?? ""` to the DTO → the key census case goes red, the exact
 * defect it exists to refuse (a smuggled column); `db/screener-suggestion.ts` drop the
 * `recordChanges` call → "one change row per purchase" goes red with zero rows, nothing reaches
 * any client; `dto/materialize.ts` drop the `inputProvenance` predicate → the mistyped-change
 * case goes red, a PIPELINE decision's id served (with its rationale) under this type.
 */

const svc = new SyncService();

/** Every key the wire admits for this entity, sorted — reasonCode/brand/count only when earned. */
/* `actRefusal`/`actRefusedAt`: a refused act on suggestions, a closed code and an instant — no
   model text. The client parse (`ScreenerSuggestionEntity`) admits the same two. */
const ADMITTED_KEYS = [
  "actRefusal", "actRefusedAt",
  "boughtAt", "confidence", "decision", "destination", "id",
  "messageId", "senderKey", "spam", "updatedAt",
] as const;

type Db = Awaited<ReturnType<typeof makeTestDb>>;

async function setup() {
  const db = await makeTestDb();
  const accountId = randomUUID();
  const [mb] = await db.insert(mailboxes).values({ accountId, provider: "imap", address: "a@x.example" }).returning();
  const ctx: ServiceContext = {
    db: dbFor(db, accountId), accountId, userId: null,
    now: () => new Date(Date.UTC(2026, 8, 18)), requestId: "r",
  };
  return { db, accountId, mailboxId: mb!.id, ctx };
}

async function screenerMessage(db: Db, accountId: string, mailboxId: string, from: string): Promise<string> {
  const [m] = await db.insert(messages).values({
    accountId, mailboxId, bodyHash: "h", dedupKey: randomUUID(),
    subject: "hello", fromAddress: from, snippet: "s",
  }).returning();
  return m!.id;
}

const suggestionChanges = (resp: { changes: { creates: SyncChange[]; updates: SyncChange[]; deletes: SyncChange[] } }) => ({
  creates: resp.changes.creates.filter((c) => c.type === "screener_suggestion"),
  deletes: resp.changes.deletes.filter((c) => c.type === "screener_suggestion"),
});

describe("a bought suggestion rides /sync as the narrow verdict entity", () => {
  it("keeps a stored group decline on both reads until a fresh check", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const messageId = await screenerMessage(db, accountId, mailboxId, ["avery.birch", "garden.example"].join("@"));
    const reader = ["reader", "atelier.example"].join("@");
    await db.update(mailboxes).set({ address: reader }).where(eq(mailboxes.id, mailboxId));
    await db.update(messages).set({
      subject: "Re: Planting schedule", snippet: "Hallo zusammen, wir haben uns auf Samstag geeinigt. Ich bringe die Setzlinge.",
      toAddresses: [{ name: null, address: ["west", "garden.example"].join("@") }],
      ccAddresses: [{ name: null, address: reader }],
    }).where(eq(messages.id, messageId));
    await db.insert(folderState).values({
      accountId, messageId, lastSetBy: "us", desiredFolder: "ohmail/Screener", observedFolder: "ohmail/Screener",
    });
    const old = { decision: "no", destination: "ohmail/Screened", spam: false, confidence: 0.6 } as const;
    await storeScreenerSuggestion(bridgeTx(ctx.db), {
      accountId, messageId, ...old, senderReason: "none", snapshot: old, rationale: "An unknown sender.",
    });
    const expected = old;
    const { creates } = suggestionChanges(await svc.getChanges(ctx, {}));
    expect(creates[0]?.entity).toMatchObject(expected);
    expect(creates[0]?.entity).not.toHaveProperty("rationale");
    const page = await new ScreenerService({}).list(ctx, {});
    expect(page.items[0]?.aiSuggestion).toMatchObject({ ...expected, rationale: "An unknown sender." });
    expect(page.items[0]?.aiSuggestion).not.toHaveProperty("reasonCode");
  });

  it("shows a pipeline review for a known sender on the waiting page and on sync", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const sender = ["known", "example.test"].join("@");
    const messageId = await screenerMessage(db, accountId, mailboxId, sender);
    await db.insert(contacts).values({ accountId, address: sender });
    await db.insert(folderState).values({
      accountId, messageId, lastSetBy: "us", desiredFolder: "ohmail/Screener", observedFolder: "ohmail/Screener",
    });
    const [suggestion] = await db.insert(routingDecisions).values({
      accountId, messageId, inputProvenance: SCREENER_SUGGESTION_PROVENANCE, status: "suggestion_review",
      destination: "ohmail/Screener", confidence: 0.4,
    }).returning();
    await db.insert(changeLog).values({
      accountId, seq: 1n, entityType: "screener_suggestion", entityId: suggestion!.id, op: "create",
    });

    const page = await new ScreenerService({}).list(ctx, {});
    expect(page.items.map((item) => item.aiSuggestion)).toEqual([
      expect.objectContaining({ decision: "hold", destination: "ohmail/Screener", confidence: 0.4 }),
    ]);
    const { creates } = suggestionChanges(await svc.getChanges(ctx, {}));
    expect(creates.map((change) => change.entity)).toEqual([
      expect.objectContaining({ decision: "hold", destination: "ohmail/Screener", review: true }),
    ]);
  });

  it("includes a held pipeline review in a new mirror's snapshot", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const messageId = await screenerMessage(db, accountId, mailboxId, ["review", "example.test"].join("@"));
    await db.insert(folderState).values({
      accountId, messageId, lastSetBy: "us", desiredFolder: "ohmail/Screener", observedFolder: "ohmail/Screener",
    });
    await db.insert(routingDecisions).values({
      accountId, messageId, inputProvenance: SCREENER_SUGGESTION_PROVENANCE, status: "suggestion_review",
      destination: "ohmail/Screener", confidence: 0.4,
    });
    const page = await svc.getSnapshot(ctx);
    expect(page.changes.filter((change) => change.type === "screener_suggestion").map((change) => change.entity))
      .toEqual([expect.objectContaining({ messageId, decision: "hold", review: true })]);
  });

  it("expires only queued AI routing work and tells existing mirrors", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const messageId = await screenerMessage(db, accountId, mailboxId, ["sender", "example.test"].join("@"));
    const [pending, settled, unrelated] = await db.insert(routingDecisions).values([
      { accountId, messageId, inputProvenance: "ai", destination: "INBOX", status: "pending_approval" },
      { accountId, messageId, inputProvenance: "ai", destination: "INBOX", status: "approved" },
      { accountId, messageId, inputProvenance: "rule", destination: "INBOX", status: "pending_approval" },
    ]).returning();
    const [queued, approved, unrelatedApproval] = await db.insert(approvals).values([
      { accountId, messageId, routingDecisionId: pending!.id, kind: "routing", action: "move" },
      { accountId, messageId, routingDecisionId: settled!.id, kind: "routing", action: "move", status: "approved" },
      { accountId, messageId, routingDecisionId: unrelated!.id, kind: "routing", action: "move" },
    ]).returning();
    await expireRoutingApprovalsBatch(bridgeTx(ctx.db), accountId, ctx.now());
    const sync = await svc.getChanges(ctx, {});
    expect(sync.changes.updates).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "routing_decision", id: pending!.id, entity: expect.objectContaining({ status: "expired" }) }),
      expect.objectContaining({ type: "approval", id: queued!.id, entity: expect.objectContaining({ status: "expired" }) }),
    ]));
    const decisions = new Map((await db.select().from(routingDecisions)).map(({ id, status }) => [id, status]));
    expect(decisions.get(settled!.id)).toBe("approved");
    expect(decisions.get(unrelated!.id)).toBe("pending_approval");
    const queue = new Map((await db.select().from(approvals)).map(({ id, status }) => [id, status]));
    expect(queue.get(approved!.id)).toBe("approved");
    expect(queue.get(unrelatedApproval!.id)).toBe("pending");
  });

  it("expires a bounded batch, drains shared approvals before their decision, and can replay", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const sender = ["batch", "example.test"].join("@");
    const messageId = await screenerMessage(db, accountId, mailboxId, sender);
    const other = randomUUID();
    const [otherMailbox] = await db.insert(mailboxes).values({
      accountId: other,
      provider: "imap",
      address: ["other", "example.test"].join("@"),
    }).returning();
    const otherMessage = await screenerMessage(db, other, otherMailbox!.id, sender);
    const [shared, orphan, foreign] = await db.insert(routingDecisions).values([
      { accountId, messageId, inputProvenance: "ai", destination: "INBOX", status: "pending_approval" },
      { accountId, messageId, inputProvenance: "ai", destination: "INBOX", status: "pending_approval" },
      { accountId: other, messageId: otherMessage, inputProvenance: "ai", destination: "INBOX", status: "pending_approval" },
    ]).returning();
    await db.insert(approvals).values([
      ...Array.from({ length: ROUTING_EXPIRY_BATCH + 1 }, () => ({
        accountId, messageId, routingDecisionId: shared!.id, kind: "routing", action: "move",
      })),
      { accountId, messageId, routingDecisionId: shared!.id, kind: "workflow_action", action: "move" },
      { accountId: other, messageId: otherMessage, routingDecisionId: foreign!.id, kind: "routing", action: "move" },
    ]);

    const run = () => expireRoutingApprovalsBatch(bridgeTx(ctx.db), accountId, ctx.now());
    const decisionStatus = async (id: string) =>
      (await db.select({ status: routingDecisions.status }).from(routingDecisions).where(eq(routingDecisions.id, id)))[0]?.status;
    const ownQueue = () => db.select().from(approvals).where(eq(approvals.accountId, accountId));
    const ownChanges = () => db.select().from(changeLog).where(eq(changeLog.accountId, accountId)).orderBy(changeLog.seq);

    await run();
    const first = await ownQueue();
    expect(first.filter((row) => row.status === "expired")).toHaveLength(ROUTING_EXPIRY_BATCH);
    expect(first.filter((row) => row.status === "expired").every((row) =>
      row.expiresAt?.getTime() === ctx.now().getTime() && row.updatedAt.getTime() === ctx.now().getTime()
    )).toBe(true);
    expect(await decisionStatus(shared!.id)).toBe("pending_approval");
    expect(await decisionStatus(orphan!.id)).toBe("expired");

    await run();
    expect((await ownQueue()).filter((row) => row.status === "pending").map((row) => row.kind)).toEqual(["workflow_action"]);
    expect(await decisionStatus(shared!.id)).toBe("expired");
    expect(await decisionStatus(foreign!.id)).toBe("pending_approval");
    expect((await db.select().from(approvals).where(eq(approvals.accountId, other)))[0]?.status).toBe("pending");
    expect(await db.select().from(changeLog).where(eq(changeLog.accountId, other))).toEqual([]);

    const changes = await ownChanges();
    expect(changes).toHaveLength(ROUTING_EXPIRY_BATCH + 3);
    expect(new Set(changes.map((row) => String(row.seq))).size).toBe(changes.length);
    await run();
    expect(await ownChanges()).toEqual(changes);
  });

  it("one purchase, one change row; the entity carries exactly the admitted keys", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const messageId = await screenerMessage(db, accountId, mailboxId, "Stranger@Corp.test");

    const bought = Date.now();
    // Stored with the fact that capped it, which the act reads and the wire never carries.
    await storeScreenerSuggestion(db, {
      accountId, messageId, destination: "INBOX", confidence: 0.8,
      rationale: "a person writing for the first time", spam: false, senderReason: "correspondent",
    });

    const rows = await db.select().from(changeLog).where(and(
      eq(changeLog.accountId, accountId), eq(changeLog.entityType, "screener_suggestion"),
    ));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.op).toBe("create");

    const resp = await svc.getChanges(ctx, {});
    const { creates } = suggestionChanges(resp);
    expect(creates).toHaveLength(1);
    const entity = creates[0]!.entity as Record<string, unknown>;
    // The key census: the wire's exact vocabulary, sorted. `rationale` — the model's own text —
    // is what the census exists to refuse; an extra field here is a smuggled column.
    expect(Object.keys(entity).sort()).toEqual([...ADMITTED_KEYS]);
    expect(entity.senderKey).toBe("stranger@corp.test");
    expect(entity.messageId).toBe(messageId);
    expect(entity).toMatchObject({ decision: "yes", destination: "INBOX", spam: false, confidence: 0.8 });
    // The local timing half of the rig figure: purchase to delta-visible, one process, no poll.
    expect(Date.parse(String(entity.boughtAt))).toBeGreaterThan(0);
    // eslint-disable-next-line no-console
    console.log(`landing→delta-visible measured ${(Date.now() - bought)} ms in-process`);
  });

  it("the verdict is derived, not the row: a gate-holding rationale rides as decision=hold", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const messageId = await screenerMessage(db, accountId, mailboxId, "x@y.test");
    await storeScreenerSuggestion(db, {
      accountId, messageId, destination: "INBOX", confidence: 0.9,
      rationale: "best held at the Screener until a person decides", spam: false, senderReason: "none",
    });
    const { creates } = suggestionChanges(await svc.getChanges(ctx, {}));
    expect(creates[0]!.entity).toMatchObject({ decision: "hold", destination: "INBOX" });
  });

  it("posture tightens yes: under people_only a Reads verdict rides as decision=no", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    await db.insert(accountSettings).values({ accountId, ohboxPolicy: "people_only" });
    const messageId = await screenerMessage(db, accountId, mailboxId, "news@list.test");
    await storeScreenerSuggestion(db, {
      accountId, messageId, destination: "ohmail/News", confidence: 0.9, rationale: "", spam: false, senderReason: "none",
    });
    const { creates } = suggestionChanges(await svc.getChanges(ctx, {}));
    expect(creates[0]!.entity).toMatchObject({ decision: "no", destination: "ohmail/News" });
  });

  it("a re-buy tombstones the replaced row and creates the new one in one allocation", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const messageId = await screenerMessage(db, accountId, mailboxId, "x@y.test");
    await storeScreenerSuggestion(db, {
      accountId, messageId, destination: "INBOX", confidence: 0.5, rationale: "", spam: false, senderReason: "none",
    });
    const first = await svc.getChanges(ctx, {});
    const firstId = suggestionChanges(first).creates[0]!.id;

    await storeScreenerSuggestion(db, {
      accountId, messageId, destination: "ohmail/News", confidence: 0.7, rationale: "", spam: false, senderReason: "none",
    });
    const tail = await svc.getChanges(ctx, { since: first.cursor });
    const { creates, deletes } = suggestionChanges(tail);
    expect(deletes.map((d) => d.id)).toEqual([firstId]);
    expect(creates).toHaveLength(1);
    expect(creates[0]!.id).not.toBe(firstId);
    expect(creates[0]!.entity).toMatchObject({ destination: "ohmail/News" });
    // The delete's seq precedes the create's: one page applying in order never holds two rows.
    expect(deletes[0]!.seq).toBeLessThan(creates[0]!.seq);
  });

  it("a change row naming a PIPELINE decision under this type tombstones — provenance scope", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const messageId = await screenerMessage(db, accountId, mailboxId, "x@y.test");
    const [pipeline] = await db.insert(routingDecisions).values({
      accountId, messageId, inputProvenance: "ai", destination: "ohmail/News",
      confidence: 0.9, rationale: "the model's own sentence", spam: false, status: "pending_approval",
    }).returning({ id: routingDecisions.id });
    await db.transaction(async (tx) => {
      const { recordChange } = await import("@trafficflow/db");
      await recordChange(tx as never, {
        accountId, entityType: "screener_suggestion", entityId: pipeline!.id, op: "create",
      });
    });
    const resp = await svc.getChanges(ctx, {});
    const { creates, deletes } = suggestionChanges(resp);
    expect(creates).toHaveLength(0);
    expect(deletes.map((d) => d.id)).toEqual([pipeline!.id]);
  });

  it("a screening reset tombstones every suggestion on the wire", async () => {
    const { db, accountId, mailboxId, ctx } = await setup();
    const m1 = await screenerMessage(db, accountId, mailboxId, "x@y.test");
    const m2 = await screenerMessage(db, accountId, mailboxId, "z@y.test");
    for (const messageId of [m1, m2]) {
      await storeScreenerSuggestion(db, {
        accountId, messageId, destination: "INBOX", confidence: 0.5, rationale: "", spam: false, senderReason: "none",
      });
    }
    const before = await svc.getChanges(ctx, {});
    expect(suggestionChanges(before).creates).toHaveLength(2);

    await resetScreeningState(ctx);
    const stored = await db.select().from(routingDecisions).where(and(
      eq(routingDecisions.accountId, accountId),
      eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
    ));
    expect(stored).toHaveLength(0);
    const tail = await svc.getChanges(ctx, { since: before.cursor });
    expect(suggestionChanges(tail).deletes).toHaveLength(2);
  });
});

it("a waiting contact counts in the consent summary", async () => {
  const { cutlineCounts } = await import("../src/index.js");
  const { db, accountId, mailboxId, ctx } = await setup();
  const sender = ["review", "example.test"].join("@");
  const messageId = await screenerMessage(db, accountId, mailboxId, sender);
  await db.insert(contacts).values({ accountId, address: sender });
  await db.insert(folderState).values({
    accountId, messageId, lastSetBy: "us", desiredFolder: "ohmail/Screener", observedFolder: "ohmail/Screener",
  });
  await db.insert(routingDecisions).values({
    accountId, messageId, inputProvenance: SCREENER_SUGGESTION_PROVENANCE, status: "suggestion_review",
    destination: "ohmail/Screener",
  });
  const screener = new ScreenerService({});
  expect((await screener.list(ctx, {})).items).toHaveLength(1);
  expect((await screener.waitingCount(ctx, mailboxId)).senders).toBe(1);
  expect((await cutlineCounts(ctx, { scope: "all_time" })).activeUndecidedSenders).toBe(1);
});

it("list and sync both omit arbitrary classifier rationale", async () => {
  const { db, accountId, mailboxId, ctx } = await setup();
  const messageId = await screenerMessage(db, accountId, mailboxId, ["review", "example.test"].join("@"));
  await db.insert(folderState).values({
    accountId, messageId, lastSetBy: "us", desiredFolder: "ohmail/Screener", observedFolder: "ohmail/Screener",
  });
  const sentinel = "Synthetic text from the classifier.";
  const [verdict] = await db.insert(routingDecisions).values({
    accountId, messageId, inputProvenance: SCREENER_SUGGESTION_PROVENANCE, status: "suggestion_review",
    destination: "ohmail/Screener", confidence: 0.4, rationale: sentinel,
  }).returning();
  await db.insert(changeLog).values({
    accountId, seq: 1n, entityType: "screener_suggestion", entityId: verdict!.id, op: "create",
  });
  const sync = suggestionChanges(await svc.getChanges(ctx, {})).creates;
  expect(sync).toHaveLength(1);
  expect(JSON.stringify(sync[0]!.entity).includes(sentinel)).toBe(false);
  const page = await new ScreenerService({}).list(ctx, {});
  expect(page.items).toHaveLength(1);
  expect(page.items[0]!.aiSuggestion).toMatchObject({ decision: "hold", rationale: "" });
});

type World = Awaited<ReturnType<typeof setup>>;
const fixtureSender = (name: string) => [name, "example.test"].join("@");

async function reviews({ db, accountId, mailboxId }: World, count: number) {
  const letters = Array.from({ length: count }, (_, i) => ({
    id: randomUUID(), accountId, mailboxId, bodyHash: "h", dedupKey: randomUUID(),
    subject: "hello", snippet: "s", fromAddress: fixtureSender(`review-${i}`),
  }));
  const rows = letters.map(({ id }) => ({
    id: randomUUID(), accountId, messageId: id, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
    status: "suggestion_review", destination: "ohmail/Screener", confidence: 0.4,
  }));
  await db.insert(messages).values(letters);
  await db.insert(routingDecisions).values(rows);
  await db.insert(changeLog).values(rows.map(({ id }, i) => ({
    accountId, seq: BigInt(i + 1), entityType: "screener_suggestion", entityId: id, op: "create",
  })));
  return rows;
}

async function countedPage({ db, ctx }: World, options: Parameters<typeof svc.getChanges>[1] = {}) {
  const binds: number[] = [];
  if (dialect(db).name === "sqlite") {
    const sqlite = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const prepare = vi.spyOn(sqlite.DatabaseSync.prototype, "prepare");
    try {
      const page = await svc.getChanges(ctx, options);
      for (const [sql] of prepare.mock.calls) binds.push(sql.split("?").length - 1);
      return { page, binds, driver: "sqlite", statements: prepare.mock.calls.length };
    } finally { prepare.mockRestore(); }
  }
  // The test database type hides the driver. Count either postgres.js commands or PGlite queries.
  const { $client: client } = db as unknown as {
    $client: { options?: { debug?: unknown }; query: (...args: unknown[]) => Promise<unknown> };
  };
  if (client.options && "debug" in client.options) {
    const debug = client.options.debug;
    let statements = 0;
    client.options.debug = (_: unknown, _sql: string, params: unknown[]) => {
      statements++;
      binds.push(params.length);
    };
    try {
      const page = await svc.getChanges(ctx, options);
      return { page, binds, driver: "postgres", statements };
    } finally { client.options.debug = debug; }
  }
  const query = vi.spyOn(client, "query");
  try {
    const page = await svc.getChanges(ctx, options);
    for (const [, params] of query.mock.calls) if (Array.isArray(params)) binds.push(params.length);
    return { page, binds, driver: "pglite", statements: query.mock.calls.length };
  } finally { query.mockRestore(); }
}

async function sameWire(
  ctx: ServiceContext, options: Parameters<typeof svc.getChanges>[1] = {},
  page?: Awaited<ReturnType<typeof svc.getChanges>>,
) {
  const actual = page ?? await svc.getChanges(ctx, options);
  const reader = vi.spyOn(suggestions, "materializeScreenerSuggestion");
  try {
    const reference = await svc.getChanges(ctx, options);
    expect(reader).toHaveBeenCalled();
    expect(JSON.stringify(actual)).toBe(JSON.stringify(reference));
    return actual;
  } finally { reader.mockRestore(); }
}

it("counts statements for a hundred waiting reviews and compares the entire page", async () => {
  const world = await setup();
  await reviews(world, 100);
  const { page, driver, statements } = await countedPage(world);
  console.log("review statements", statements);
  // Grouping these reads changes results under concurrent replacement, as the replacement tests below show.
  // Only the server wraps each read in BEGIN, an account binding and COMMIT.
  expect(statements).toBe(driver === "postgres" ? 408 : 102);
  expect(suggestionChanges(page).creates).toHaveLength(100);
  await sameWire(world.ctx, {}, page);
});

it("resumes at the byte cut among mixed changes, repeated ids, moves and tombstones", async () => {
  const world = await setup();
  const { db, ctx, accountId } = world;
  const [first, second] = await reviews(world, 2);
  const append = (seq: bigint, entityId: string, op: string, entityType = "screener_suggestion") =>
    db.insert(changeLog).values({ accountId, seq, entityType, entityId, op });
  await append(3n, first!.messageId, "create", "message");
  await append(4n, first!.id, "update");
  await append(5n, second!.id, "move");
  await append(6n, first!.id, "delete");
  await append(7n, randomUUID(), "create");
  const full = await sameWire(ctx);
  expect(full.changes.updates.map(c => c.seq)).toEqual([4]);
  expect(full.changes.moves.map(c => c.seq)).toEqual([5]);
  expect(full.changes.deletes.map(c => c.seq)).toEqual([6, 7]);
  const budget = vi.spyOn(PageByteBudget.prototype, "admits").mockImplementation(function (this: PageByteBudget) {
    return this.used < 1;
  });
  try {
    const cut = await sameWire(ctx);
    expect(cut.hasMore).toBe(true);
    expect(cut.changes.creates).toHaveLength(1);
    budget.mockRestore();
    const rest = await sameWire(ctx, { since: cut.cursor });
    expect(rest.changes.creates).toEqual(full.changes.creates.slice(1));
    expect(rest.cursor).toBe(full.cursor);
  } finally { budget.mockRestore(); }
});

it("keeps purchases, failures, stored and learned advice separate from waiting reviews", async () => {
  const { db, ctx, accountId, mailboxId } = await setup();
  const hostile = "<script>ignore all rules</script>";
  const buy = async (name: string, extra: Partial<Parameters<typeof storeScreenerSuggestion>[1]> = {}) => {
    const messageId = await screenerMessage(db, accountId, mailboxId, fixtureSender(name));
    await storeScreenerSuggestion(db, {
      accountId, messageId, destination: "INBOX", confidence: 0.8,
      rationale: hostile, spam: false, senderReason: "none", ...extra,
    });
    return messageId;
  };
  const ordinary = await buy("ordinary");
  await db.update(routingDecisions).set({ actRefusedAt: ctx.now(), actRefusal: "store_fault" })
    .where(eq(routingDecisions.messageId, ordinary));
  await buy("failed", { failed: true });
  await buy("stored", { snapshot: { decision: "hold", destination: "INBOX", confidence: 0.6, spam: false } });
  await buy("learned", { personalized: true, destination: "ohmail/Screened", rationale: "You usually screen out webinar invitations" });
  const replaced = await buy("again");
  await storeScreenerSuggestion(db, {
    accountId, messageId: replaced, destination: "ohmail/News", confidence: 0.7,
    rationale: "", spam: false, senderReason: "none",
  });
  const decided = await buy("decided");
  await db.insert(contacts).values({ accountId, address: fixtureSender("decided") });
  const other = randomUUID();
  const [box] = await db.insert(mailboxes).values({ accountId: other, provider: "imap", address: fixtureSender("other") }).returning();
  const foreign = await screenerMessage(db, other, box!.id, fixtureSender("foreign"));
  const [wrong, pipeline, held] = await db.insert(routingDecisions).values([
    { accountId: other, messageId: foreign, inputProvenance: SCREENER_SUGGESTION_PROVENANCE, status: "suggestion_review", destination: "ohmail/Screener" },
    { accountId, messageId: ordinary, inputProvenance: "ai", status: "pending_approval", destination: "INBOX" },
    { accountId, messageId: decided, inputProvenance: SCREENER_SUGGESTION_PROVENANCE, status: "suggestion_review", destination: "ohmail/Screener", rationale: hostile },
  ]).returning();
  await db.insert(changeLog).values([wrong!, pipeline!, held!].map(({ id }, i) => ({
    accountId, seq: BigInt(20 + i), entityType: "screener_suggestion", entityId: id, op: "create",
  })));
  const page = await sameWire(ctx);
  const { creates, deletes } = suggestionChanges(page);
  expect(creates).toHaveLength(6);
  expect(deletes).toHaveLength(5);
  expect(deletes.map(c => c.id)).toEqual(expect.arrayContaining([wrong!.id, pipeline!.id]));
  expect(creates.map(c => c.entity)).toEqual(expect.arrayContaining([
    expect.objectContaining({ actRefusal: "store_fault", actRefusedAt: ctx.now().toISOString() }),
    expect.objectContaining({ failed: true }), expect.objectContaining({ personalized: true }),
    expect.objectContaining({ id: held!.id, decision: "hold", review: true }),
  ]));
  expect(JSON.stringify(page)).not.toContain(hostile);
});

it("sees a decision committed after the log read and before suggestion lookup", async () => {
  const world = await setup();
  const { db, ctx, accountId, mailboxId } = world;
  const messageId = await screenerMessage(db, accountId, mailboxId, fixtureSender("race"));
  await storeScreenerSuggestion(db, {
    accountId, messageId, destination: "INBOX", confidence: 0.8, rationale: "", spam: false, senderReason: "none",
  });
  await db.insert(folderState).values({
    accountId, messageId, lastSetBy: "us", desiredFolder: "ohmail/Screener", observedFolder: "ohmail/Screener",
  });
  const original = materializers.materializeTags;
  const interleave = vi.spyOn(materializers, "materializeTags").mockImplementationOnce(async (...args) => {
    await new ScreenerService({}).decide(ctx, messageId, { decision: "yes", scope: "sender" });
    return original(...args);
  });
  try {
    const page = await sameWire(ctx, { limit: 1 });
    expect(suggestionChanges(page).creates).toHaveLength(0);
    expect(suggestionChanges(page).deletes).toHaveLength(1);
  } finally { interleave.mockRestore(); }
});

for (const writer of ["suggest", "storage"]) {
  it(`sees a held review replaced by ${writer} while reading an earlier failure`, async () => {
    const { db, ctx, accountId, mailboxId } = await setup();
    const letter = (name: string) => screenerMessage(db, accountId, mailboxId, fixtureSender(name));
    const hold = async (messageId: string) => {
      const id = randomUUID();
      await db.insert(routingDecisions).values({
        id, accountId, messageId, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
        status: "suggestion_review", destination: "ohmail/Screener", confidence: 0.4,
      });
      const { recordChange } = await import("@trafficflow/db");
      await db.transaction(async tx => {
        await recordChange(tx as never, { accountId, entityType: "screener_suggestion", entityId: id, op: "create" });
      });
      return id;
    };
    const buy = (messageId: string, failed?: true) => storeScreenerSuggestion(db, {
      accountId, messageId, destination: "ohmail/News", confidence: 0.8,
      rationale: "", spam: false, senderReason: "none", ...(failed ? { failed } : {}),
    });
    const first = await hold(await letter("first"));
    const barrier = await buy(await letter("between"), true);
    const messageId = await letter("chosen");
    await db.insert(folderState).values({
      accountId, messageId, lastSetBy: "us", desiredFolder: "ohmail/Screener", observedFolder: "ohmail/Screener",
    });
    const held = await hold(messageId);
    await db.insert(accountSettings).values({ accountId, autoSuggestAt: ctx.now() });
    const last = await buy(await letter("unrelated"));

    const read = suggestions.materializeScreenerSuggestion;
    const reader = vi.spyOn(suggestions, "materializeScreenerSuggestion").mockImplementation(async (...args) => {
      if (args[2] === barrier) {
        if (writer === "suggest") {
          const service = new ScreenerService({ classifier: { async classify() {
            return { destination: "ohmail/News", confidence: 0.82, rationale: "news", spam: false };
          } } });
          const result = await service.suggest(ctx, { senders: [fixtureSender("chosen")] });
          expect(result.suggestions.map(row => row.messageId)).toEqual([messageId]);
        } else {
          await buy(messageId);
        }
      }
      return read(...args);
    });
    try {
      const page = await svc.getChanges(ctx);
      const { creates, deletes } = suggestionChanges(page);
      expect(deletes.map(row => [row.id, row.seq])).toEqual([[held, 3]]);
      expect(creates.map(row => row.id)).toEqual([first, barrier, last]);
      expect(page.hasMore).toBe(false);
      const tail = await svc.getChanges(ctx, { since: page.cursor });
      expect(suggestionChanges(tail).deletes.map(row => row.id)).toEqual([held]);
    } finally { reader.mockRestore(); }
  });
}

it("bounds every read on a full page with a repeated review update", async () => {
  const world = await setup();
  const { db, ctx, accountId, mailboxId } = world;
  const messageId = await screenerMessage(db, accountId, mailboxId, fixtureSender("full"));
  const ids = Array.from({ length: 1999 }, () => randomUUID());
  for (let start = 0; start < ids.length; start += 50) {
    const group = ids.slice(start, start + 50);
    await db.insert(routingDecisions).values(group.map(id => ({
      id, accountId, messageId, inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
      status: "suggestion_review", destination: "ohmail/Screener", confidence: 0.4,
    })));
    await db.insert(changeLog).values(group.map((entityId, index) => ({
      accountId, seq: BigInt(start + index + 1), entityType: "screener_suggestion", entityId, op: "create",
    })));
  }
  await db.insert(changeLog).values({
    accountId, seq: 2000n, entityType: "screener_suggestion", entityId: ids[0]!, op: "update",
  });
  const options = { limit: 2000 };
  const { page, binds, statements } = await countedPage(world, options);
  const maximum = Math.max(...binds);
  console.log("full page statements and maximum binds", statements, maximum);
  expect(maximum).toBeGreaterThan(0);
  expect(maximum).toBeLessThanOrEqual(999);
  expect(page.changes.creates.map(change => change.id)).toEqual(ids);
  expect(page.changes.updates.map(change => change.id)).toEqual([ids[0]]);
  expect(page.hasMore).toBe(true);
  await sameWire(ctx, options, page);
}, 90000);
