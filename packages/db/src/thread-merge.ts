import type { EmailAddress } from "@ohmail/wire";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Tx } from "./change-log.js";
import { dialect } from "./dialect/index.js";
import { fenceErased, inTransactionHandle } from "./erasure-fence.js";
import { lockAccountRuleKeys, repointThreadAdmissions } from "./rule-key.js";
import {
  ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS,
  auditLog,
  drafts,
  folderState,
  messages,
  threadNotes,
  threads,
} from "./schema-mail.js";
import { auditAction } from "./staff-channels.js";

type ThreadEvent =
  | { action: "thread.merged"; payload: { threadId: string; sourceThreadIds: string[]; messageIds: string[] } }
  | { action: "thread.hub" | "thread.ambiguous"; payload: { threadId: string } };

interface StructureLock {
  readonly accountId: string;
  readonly rules: boolean;
  audit(event: ThreadEvent): Promise<void>;
}

const held = new WeakMap<Tx, StructureLock>();

/** Take the account locks before any mailbox row. An ordinary new letter cannot
 * move an admission if no anchor exists under its id. The structure lock keeps
 * that negative answer valid through the commit, leaving Undo free to run. */
export async function lockThreadStructure(
  tx: Tx,
  accountId: string,
  incoming?: string | null,
): Promise<void> {
  if (!inTransactionHandle(tx)) throw new Error("Thread structure lock requires a transaction");
  if (held.get(tx)?.accountId === accountId) return;
  if (held.has(tx)) throw new Error("Cross-account structure lock");
  const d = dialect(tx);
  await fenceErased(tx, d, { accountId });
  await d.advisoryLock(tx, ACCOUNT_THREAD_STRUCTURE_LOCK_CLASS, accountId);
  const rules =
    incoming === undefined ||
    (!!incoming &&
      (
        await tx
          .select({ id: threads.id })
          .from(threads)
          .where(and(eq(threads.accountId, accountId), eq(threads.rootMessageIdHeader, incoming)))
          .limit(1)
      ).length > 0);
  if (rules) await lockAccountRuleKeys(tx, accountId);
  held.set(tx, {
    accountId,
    rules,
    // Bind the audit writer to the fenced account and the transaction that owns this lock.
    async audit({ action, payload }) {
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

/** Lock in id order and count all FK dependents before committing to an inline move.
 * The caller appends changes after its last data write. */
export async function mergeLockedThreads(
  tx: Tx,
  accountId: string,
  target: string,
  sources: string[],
  options: { now: Date } & (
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
      .where(and(eq(threads.accountId, accountId), inArray(threads.id, [target, ...ids])))
      .orderBy(asc(threads.id)),
  );
  const survivor = locked.find((r) => r.id === target);
  if (!survivor || locked.length !== ids.length + 1) throw new Error("Conversation changed during merge");
  const onSource = (table: typeof messages | typeof drafts | typeof threadNotes) =>
    and(eq(table.accountId, accountId), inArray(table.threadId, ids));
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

  await tx
    .update(folderState)
    .set({ admissionThreadId: target })
    .where(and(eq(folderState.accountId, accountId), inArray(folderState.admissionThreadId, ids)));
  await tx
    .update(auditLog)
    .set({
      payload:
        d.name === "pg"
          ? sql`jsonb_set(${auditLog.payload}, '{threadId}', to_jsonb(${target}::text))`
          : sql`json_set(${auditLog.payload}, '$.threadId', ${target})`,
    })
    .where(
      and(
        eq(auditLog.accountId, accountId),
        inArray(auditLog.action, [
          "screener.thread_admitted",
          "screener.thread_admission_undone",
          "screener.thread_rule_routed",
        ]),
        inArray(sql`(${auditLog.payload} ->> 'threadId')`, ids),
      ),
    );

  const targetRow = and(eq(threads.accountId, accountId), eq(threads.id, target));
  if (options.automatic) {
    const people = (row: typeof survivor) => (row.participants as EmailAddress[] | null) ?? [];
    const union = new Map(people(survivor).map((p) => [p.address.toLowerCase(), p]));
    for (const id of ids) {
      for (const p of people(locked.find((r) => r.id === id)!)) {
        const key = p.address.toLowerCase();
        if (key && !union.has(key) && union.size < options.participantLimit) union.set(key, p);
      }
    }
    // Group by the fixed thread so a sparse, undated conversation uses the thread
    // index instead of walking the whole account in date order for the maximum.
    const [latest] = await tx
      .select({ date: sql`max(${messages.date})`.mapWith(messages.date) })
      .from(messages)
      .where(
        and(eq(messages.accountId, accountId), eq(messages.threadId, target), isNull(messages.deletedAt)),
      )
      .groupBy(messages.threadId);
    await tx
      .update(threads)
      .set({
        participants: [...union.values()],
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
  await tx.delete(threads).where(and(eq(threads.accountId, accountId), inArray(threads.id, ids)));
  for (const id of ids) changes.push({ entityType: "thread", entityId: id, op: "delete" });
  return { changes, moved: moved.length, rows };
}
