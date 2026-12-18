import type { EmailAddress } from "@ohmail/wire";
import { aliasedTable, getTableColumns, WithSubquery, type SQL, and, asc, eq, exists, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import type { Tx } from "./change-log.js";
import { dialect, pgOnly } from "./dialect/index.js";
import { beginThreadWrite } from "./thread-write.js";
import { lockAccountRuleKeys, repointThreadAdmissions } from "./rule-key.js";
import {
  ACCOUNT_RULE_KEY_LOCK_CLASS,
  ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS,
  auditLog,
  drafts,
  folderState,
  messages,
  messageThreadCitations,
  rules,
  threadNotes,
  threads,
} from "./schema-mail.js";
import { claimThreadCleanup, finishThreadCleanup, requestThreadCleanup } from "./pass-progress.js";
import { auditAction } from "./staff-channels.js";

type ThreadEvent =
  | {
      action: "thread.merged";
      payload: { threadId: string; sourceThreadIds: string[]; messageIds: string[] };
    }
  | { action: "thread.hub" | "thread.ambiguous"; payload: { threadId: string; sourceThreadId: string } };

interface StructureLock {
  readonly accountId: string;
  readonly rules: boolean;
  readonly unseenHeader: string | null;
  indexedMessage?: string;
  insertCitedMessage(insert: SQL, ids: string[]): Promise<(typeof messages.$inferSelect)[]>;
  auditMerges(payloads: Extract<ThreadEvent, { action: "thread.merged" }>["payload"][]): Promise<void>;
  insertCitations(edges: Omit<typeof messageThreadCitations.$inferInsert, "accountId">[]): Promise<void>;
  audit(event: ThreadEvent): Promise<void>;
}

const held = new WeakMap<Tx, StructureLock>();

// Bind the tenant once as an execution parameter. With stale statistics a
// literal tenant can be estimated at one row and the planner can discard
// the second index column in favor of scanning all of that tenant's mail.
export function threadAccount(tx: Tx, accountId: string) {
  return dialect(tx).name === "pg" ? pgOnly(sql`(select ${accountId}::uuid)`) : accountId;
}

/** Take the account locks before any mailbox row. An ordinary new letter cannot
 * move an admission if neither an anchor nor a citation names its id. The structure lock keeps
 * that negative answer valid through the commit, leaving Undo free to run. */
export async function lockThreadStructure(
  tx: Tx,
  accountId: string,
  incoming?: string | null,
  wait: "wait" | "yield" = "wait",
): Promise<"busy" | void> {
  if (!await beginThreadWrite(tx, accountId, held.get(tx)?.accountId)) return;
  const d = dialect(tx);
  // A repair never queues behind live mail while holding a fleet slot.
  // Keep the erasure fence and the same lock order as a blocking writer.
  const yieldIfBusy = wait === "yield" && d.name === "pg";
  const take = async (kind: number) => {
    const [row] = await d.exec(tx, pgOnly(sql`select pg_try_advisory_xact_lock(${kind}, hashtext(${accountId})) as taken`));
    return row![0] === true;
  };
  if (yieldIfBusy) {
    if (!(await take(ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS))) return "busy";
  } else await d.advisoryLock(tx, ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS, accountId);
  let rules = incoming === undefined;
  let unseenHeader: string | null = null;
  if (incoming) {
    // Read after the lock wait. A copy under another root needs placement
    // evidence but by itself cannot move an admission.
    const account = threadAccount(tx, accountId);
    const [hit] = await tx
      .select({
        anchor: exists(tx.select({ id: threads.id }).from(threads)
          .where(and(eq(threads.accountId, account), eq(threads.rootMessageIdHeader, incoming)))),
        citation: exists(tx.select({ id: messageThreadCitations.messageId }).from(messageThreadCitations)
          .where(and(eq(messageThreadCitations.accountId, account), eq(messageThreadCitations.citedId, incoming)))),
        copy: exists(tx.select({ id: messages.id }).from(messages)
          .where(and(eq(messages.accountId, account), eq(messages.messageIdHeader, incoming)))),
      })
      .from(sql`(select 1) as probe`);
    rules = Boolean(hit!.anchor || hit!.citation);
    if (!hit!.copy) unseenHeader = incoming;
  }
  if (rules) {
    if (yieldIfBusy) {
      if (!(await take(ACCOUNT_RULE_KEY_LOCK_CLASS))) return "busy";
    } else await lockAccountRuleKeys(tx, accountId);
  }
  held.set(tx, {
    accountId,
    rules,
    unseenHeader,
    async insertCitedMessage(insert, ids) {
      // Only RETURNING rows can supply a citation. A racing duplicate adds nothing.
      const arrived = new WithSubquery(insert, {}, "arrived", true);
      const edges = sql.join(ids.map((id, priority) => sql`(${id}, cast(${priority} as integer))`), sql`, `);
      const write = tx.insert(messageThreadCitations)
        .select(sql`select account_id, id, edge.cited, edge.priority
          from arrived cross join (values ${edges}) as edge(cited, priority)
          where account_id = ${accountId}`)
        .onConflictDoNothing();
      const cited = new WithSubquery(write.getSQL(), {}, "cited", true);
      const columns = getTableColumns(aliasedTable(messages, "arrived"));
      return tx.with(arrived, cited).select(columns).from(arrived);
    },
    // Neither writer can run outside the transaction and account that passed the erasure fence.
    async insertCitations(edges) {
      // Bind a large repair page as one record set to keep the cost of
      // encoding each column out of the account lock.
      if (d.name === "pg" && edges.length > 100) {
        await tx
          .insert(messageThreadCitations)
          .select(
            pgOnly(sql`select ${accountId}::uuid, e."messageId", e."citedId", e.priority
            from jsonb_to_recordset(${JSON.stringify(edges)}::jsonb)
              as e("messageId" uuid, "citedId" text, priority integer)`),
          )
          .onConflictDoNothing();
        return;
      }
      await tx
        .insert(messageThreadCitations)
        .values(edges.map((edge) => ({ ...edge, accountId })))
        .onConflictDoNothing();
    },
    async auditMerges(payloads) {
      await tx.insert(auditLog).values(
        payloads.map((payload) => ({
          accountId,
          action: auditAction("thread.merged"),
          payload,
        })),
      );
    },
    async audit({ action, payload }) {
      // The account structure lock serializes refusal checks across probes and heal walks.
      if (action !== "thread.merged") {
        const [prior] = await tx
          .select({ id: auditLog.id })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.accountId, threadAccount(tx, accountId)),
              eq(auditLog.action, action),
              eq(sql`(${auditLog.payload} ->> 'threadId')`, payload.threadId),
              eq(sql`(${auditLog.payload} ->> 'sourceThreadId')`, payload.sourceThreadId),
            ),
          )
          .limit(1);
        if (prior) return;
      }
      await tx.insert(auditLog).values({ accountId, action: auditAction(action), payload });
    },
  });
}

export function assertThreadStructure(tx: Tx, accountId: string): StructureLock {
  const lock = held.get(tx);
  if (lock?.accountId !== accountId) throw new Error("Missing thread structure lock");
  return lock;
}

export interface ThreadMove {
  entityType: "message" | "thread" | "draft" | "rule";
  entityId: string;
  op: "update" | "delete";
}

type ParticipantRow = Pick<typeof threads.$inferSelect, "id" | "participants">;
function mergedParticipants(
  survivor: ParticipantRow,
  locked: ParticipantRow[],
  ids: string[],
  participantLimit: number,
) {
  const people = (row: ParticipantRow) => (row.participants as EmailAddress[] | null) ?? [];
  const union = new Map(people(survivor).map((p) => [p.address.toLowerCase(), p]));
  for (const id of ids) {
    for (const p of people(locked.find((r) => r.id === id)!)) {
      const key = p.address.toLowerCase();
      if (key && !union.has(key) && union.size < participantLimit) union.set(key, p);
    }
  }
  return [...union.values()];
}

type MergeStep = "merge" | "dependents" | "admissions";

const admissionActions = [
  "screener.thread_admitted",
  "screener.thread_admission_undone",
  "screener.thread_rule_routed",
];

/** A short run with only messages can share the ordered locks and dependent checks.
 * Fall back before writing if any move needs the general merge or the deferred queue. */
export async function mergeDirectReplies(
  tx: Tx,
  accountId: string,
  links: { source: string; target: string }[],
  remaining: number,
  participantLimit: number,
  step?: (step: MergeStep) => void,
) {
  const lock = assertThreadStructure(tx, accountId);
  if (!lock.rules) throw new Error("Missing admission lock for thread merge");
  // The direct-reply merge is the server's repair walk; a device store never runs it.
  const d = dialect(tx);
  if (d.name !== "pg") return null;
  const sources = links.map((l) => l.source);
  const ids = [...new Set(links.flatMap((l) => [l.source, l.target]))];
  const locked = await d.forUpdate(
    tx
      .select({ id: threads.id, participants: threads.participants })
      .from(threads)
      .where(and(eq(threads.accountId, threadAccount(tx, accountId)), inArray(threads.id, ids)))
      .orderBy(asc(threads.id)),
  );
  if (locked.length !== ids.length) throw new Error("Conversation changed during merge");
  const dependents = or(
    ...[drafts, threadNotes].map((table) =>
      exists(
        tx
          .select({ id: table.id })
          .from(table)
          .where(and(eq(table.accountId, threadAccount(tx, accountId)), inArray(table.threadId, sources))),
      ),
    ),
    exists(
      tx
        .select({ id: rules.id })
        .from(rules)
        .where(and(eq(rules.accountId, threadAccount(tx, accountId)), inArray(rules.admittedThreadId, sources))),
    ),
    exists(
      tx
        .select({ id: folderState.messageId })
        .from(folderState)
        .where(and(eq(folderState.accountId, threadAccount(tx, accountId)), inArray(folderState.admissionThreadId, sources))),
    ),
    exists(
      tx
        .select({ id: auditLog.id })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.accountId, threadAccount(tx, accountId)),
            inArray(auditLog.action, admissionActions),
            inArray(sql`(${auditLog.payload} ->> 'threadId')`, sources),
          ),
        ),
    ),
  );
  step?.("dependents");
  const [dependent] = await tx
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.accountId, threadAccount(tx, accountId)), eq(threads.id, sources[0]!), dependents));
  if (dependent) return null;
  step?.("merge");
  const members = await tx
    .select({ id: messages.id, thread: messages.threadId, deleted: messages.deletedAt })
    .from(messages)
    .where(and(eq(messages.accountId, threadAccount(tx, accountId)), inArray(messages.threadId, sources)))
    .limit(remaining + 1);
  if (members.length > remaining) return null;
  const changes: ThreadMove[] = [];
  const audits = [];
  let rows = 0;
  for (const { source, target } of links) {
    const moved = members.filter((m) => m.thread === source);
    rows += moved.length;
    if (rows > remaining) return null;
    for (const m of moved) {
      m.thread = target;
      if (!m.deleted) changes.push({ entityType: "message", entityId: m.id, op: "update" });
    }
    const survivor = locked.find((r) => r.id === target)!;
    survivor.participants = mergedParticipants(survivor, locked, [source], participantLimit);
    audits.push({ threadId: target, sourceThreadIds: [source], messageIds: moved.map((m) => m.id) });
    changes.push(
      { entityType: "thread", entityId: target, op: "update" },
      { entityType: "thread", entityId: source, op: "delete" },
    );
  }
  // Preserve each intermediate audit and delta, but write the final membership once.
  const now = new Date();
  const mapping = members.map((m) => ({ id: m.id, destination: m.thread }));
  const updated = await tx
    .update(messages)
    .set({ threadId: sql`moves.destination`, updatedAt: now })
    .from(pgOnly(sql`jsonb_to_recordset(${JSON.stringify(mapping)}::jsonb) as moves(id uuid,destination uuid)`))
    .where(
      and(
        eq(messages.accountId, threadAccount(tx, accountId)),
        inArray(messages.threadId, sources),
        eq(messages.id, sql`moves.id`),
      ),
    )
    .returning({ id: messages.id });
  if (updated.length !== members.length) throw new Error("Conversation changed during merge");
  for (const survivor of locked) {
    if (sources.includes(survivor.id)) continue;
    const latest = tx
      .select({ date: sql`max(${messages.date})` })
      .from(messages)
      .where(
        and(
          eq(messages.accountId, threadAccount(tx, accountId)),
          eq(messages.threadId, survivor.id),
          isNull(messages.deletedAt),
        ),
      )
      .groupBy(messages.threadId);
    await tx
      .update(threads)
      .set({
        participants: survivor.participants,
        updatedAt: now,
        lastMessageAt: pgOnly(sql`greatest(coalesce(${threads.lastMessageAt},to_timestamp(0)),(${latest}))`),
      })
      .where(and(eq(threads.accountId, threadAccount(tx, accountId)), eq(threads.id, survivor.id)));
  }
  await lock.auditMerges(audits);
  await retireThreads(tx, lock, sources);
  return { changes, rows };
}

/** Lock in id order and count all FK dependents before committing to an inline move.
 * The caller appends changes after its last data write. */
export async function mergeLockedThreads(
  tx: Tx,
  accountId: string,
  target: string,
  sources: string[],
  options: { now: Date; step?: ((step: MergeStep) => void) | undefined } & (
    { automatic: true; participantLimit: number; remaining?: number } | { automatic: false; subject?: string }
  ),
): Promise<{ changes: ThreadMove[]; moved: number; rows: number } | null> {
  const lock = assertThreadStructure(tx, accountId);
  if (!lock.rules) throw new Error("Missing admission lock for thread merge");
  const d = dialect(tx);
  const ids = [...new Set(sources)].filter((id) => id !== target);
  const locked = await d.forUpdate(
    tx
      .select({
        id: threads.id,
        participants: threads.participants,
        last: threads.lastMessageAt,
      })
      .from(threads)
      .where(and(eq(threads.accountId, threadAccount(tx, accountId)), inArray(threads.id, [target, ...ids])))
      .orderBy(asc(threads.id)),
  );
  const survivor = locked.find((r) => r.id === target);
  if (!survivor || locked.length !== ids.length + 1) throw new Error("Conversation changed during merge");
  const onSource = (table: typeof messages | typeof drafts | typeof threadNotes) =>
    and(eq(table.accountId, threadAccount(tx, accountId)), inArray(table.threadId, ids));
  let rows = 0;
  if (options.automatic && options.remaining !== undefined) {
    for (const table of [messages, drafts, threadNotes] as const) {
      const page = await tx
        .select({ id: table.id })
        .from(table)
        .where(onSource(table))
        .limit(options.remaining - rows + 1);
      rows += page.length;
      if (rows > options.remaining) return null;
    }
  }
  const { now } = options;
  const repointed = await repointThreadAdmissions(tx, accountId, ids, target);
  const changes: ThreadMove[] = repointed.map(({ entityId, entityType, op }) => {
    if (entityType !== "rule" || op !== "update") throw new Error("Unexpected admission change");
    return { entityId, entityType, op };
  });
  const moved = await tx
    .update(messages)
    .set({ threadId: target, updatedAt: now })
    .where(onSource(messages))
    .returning({ id: messages.id, deleted: messages.deletedAt });
  for (const m of moved) {
    if (m.deleted === null) changes.push({ entityType: "message", entityId: m.id, op: "update" });
  }
  await tx.update(threadNotes).set({ threadId: target, updatedAt: now }).where(onSource(threadNotes));
  const edited = await tx
    .update(drafts)
    .set({ threadId: target, updatedAt: now })
    .where(onSource(drafts))
    .returning({ id: drafts.id });
  for (const draft of edited) changes.push({ entityType: "draft", entityId: draft.id, op: "update" });

  options.step?.("admissions");
  await tx
    .update(folderState)
    .set({ admissionThreadId: target })
    .where(and(eq(folderState.accountId, threadAccount(tx, accountId)), inArray(folderState.admissionThreadId, ids)));
  await tx
    .update(auditLog)
    .set({
      payload:
        d.name === "pg"
          ? pgOnly(sql`jsonb_set(${auditLog.payload}, '{threadId}', to_jsonb(${target}::text))`)
          : sql`json_set(${auditLog.payload}, '$.threadId', ${target})`,
    })
    .where(
      and(
        eq(auditLog.accountId, threadAccount(tx, accountId)),
        inArray(auditLog.action, admissionActions),
        inArray(sql`(${auditLog.payload} ->> 'threadId')`, ids),
      ),
    );

  options.step?.("merge");
  const targetRow = and(eq(threads.accountId, threadAccount(tx, accountId)), eq(threads.id, target));
  if (options.automatic) {
    // Group by the fixed thread so a sparse, undated conversation uses the thread
    // index instead of walking the whole account in date order for the maximum.
    const [latest] = await tx
      .select({ date: sql`max(${messages.date})`.mapWith(messages.date) })
      .from(messages)
      .where(
        and(
          eq(messages.accountId, threadAccount(tx, accountId)),
          eq(messages.threadId, target),
          isNull(messages.deletedAt),
        ),
      )
      .groupBy(messages.threadId);
    await tx
      .update(threads)
      .set({
        participants: mergedParticipants(survivor, locked, ids, options.participantLimit),
        updatedAt: now,
        lastMessageAt: d.greatest(
          sql`coalesce(${threads.lastMessageAt}, ${d.ts(new Date(0))})`,
          d.ts(latest?.date ?? survivor.last ?? new Date(0)),
        ),
      })
      .where(targetRow);
    await lock.audit({
      action: "thread.merged",
      payload: { threadId: target, sourceThreadIds: ids, messageIds: moved.map((m) => m.id) },
    });
  } else {
    await tx.update(threads).set({ updatedAt: now, subject: options.subject }).where(targetRow);
  }
  changes.push({ entityType: "thread", entityId: target, op: "update" });
  await retireThreads(tx, lock, ids);
  for (const id of ids) changes.push({ entityType: "thread", entityId: id, op: "delete" });
  return { changes, moved: moved.length, rows };
}

// The logical deletion, including the sync delta, belongs to the merge.
// Release the anchor immediately so no subsequent arrival can find it.
// PostgreSQL can scan the entire tenant in its foreign key trigger even
// for one empty source. Keep that work out of the account lock on every merge path.
async function retireThreads(tx: Tx, lock: StructureLock, ids: string[]) {
  const { accountId } = lock;
  const sources = and(eq(threads.accountId, threadAccount(tx, accountId)), inArray(threads.id, ids));
  if (dialect(tx).name !== "pg") {
    await tx.delete(threads).where(sources);
    return;
  }
  await tx.update(threads).set({ rootMessageIdHeader: null }).where(sources);
  await requestThreadCleanup(tx, accountId, ids);
}

export async function cleanupRetiredThreads(tx: Tx, accountId: string) {
  const deadline = performance.now() + 200;
  const limit = 8;
  // The foreign key trigger supplies literal account and thread ids. An
  // underestimated new account can make it scan all messages for each
  // empty thread. Plan for an unknown account on this transaction only.
  await tx.execute(pgOnly(sql`set local plan_cache_mode = force_generic_plan`));
  const batch = await claimThreadCleanup(tx, accountId, limit + 1);
  const checked: string[] = [];
  const account = threadAccount(tx, accountId);
  let lastCost = 0;
  for (const { id } of batch.slice(0, limit)) {
    // Allow one probe even on a slow store, then reserve time for the
    // next foreign key check at the cost of the previous one.
    const start = performance.now();
    if (checked.length && start + lastCost >= deadline) break;
    // Recheck at deletion, including tombstones. A reused source is no
    // longer ours. A failed statement rolls its request back with the row.
    const empty = (table: typeof messages | typeof drafts | typeof threadNotes) =>
      notExists(
        tx
          .select({ one: sql`1` })
          .from(table)
          .where(and(eq(table.accountId, account), eq(table.threadId, id))),
      );
    // A concurrent attachment can commit after the emptiness check.
    // Isolate the foreign key violation so it cannot abort this batch.
    try {
      await tx.transaction(async (savepoint) => {
        await savepoint.delete(threads).where(
          and(
            eq(threads.accountId, account),
            eq(threads.id, id),
            isNull(threads.rootMessageIdHeader),
            empty(messages),
            empty(drafts),
            empty(threadNotes),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(rules)
                .where(and(eq(rules.accountId, account), eq(rules.admittedThreadId, id))),
            ),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(folderState)
                .where(and(eq(folderState.accountId, account), eq(folderState.admissionThreadId, id))),
            ),
          ),
        );
      });
    } catch (error) {
      const failure = error as { code?: string; cause?: { code?: string } };
      if ((failure?.code ?? failure?.cause?.code) !== "23503") throw error;
    }
    lastCost = performance.now() - start;
    checked.push(id);
  }
  await finishThreadCleanup(tx, accountId, checked);
  return checked.length < batch.length;
}
