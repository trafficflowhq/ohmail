import { requireActiveThread } from "./active-thread.js";
import type { ThreadDTO } from "@ohmail/wire";
import { and, asc, eq, inArray, notExists, sql } from "drizzle-orm";
import { dialect } from "@trafficflow/db/dialect";
import {
  lockThreadStructure, mergeLockedThreads, onPass, passProgress, threads, claimIdempotencyKey, recordChange, type Tx,
} from "@trafficflow/db";
import { bridgeDb, bridgeTx, withAccountTx, type Db, type ServiceContext } from "./context.js";
import { ServiceError, IdempotencyRaceLost } from "./errors.js";
import { materializeThread } from "./dto/materialize.js";

const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);
const asDb = (tx: Tx): Db => bridgeDb(tx);

/** The caller's `Idempotency-Key` and the request hash it was presented with. */
interface ThreadIdempotency {
  key: string;
  requestHash: string;
}

/** A thread id's shape, checked before it can reach a `uuid` column as 22P02. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * HOW MANY THREADS ONE `POST /threads/merge` MAY COMBINE. 50: the gesture is a person selecting
 * rows and pressing Merge, so the bound only has to be far above a hand and far below a script.
 * Set by what one id COSTS: every id takes a `FOR UPDATE` lock on its `threads` row held to
 * commit, and the transaction rewrites every message, note and draft pointing at it plus a change
 * row per message moved — all linear in a number the caller types, on the lock order shared with
 * ingest and the worker's thread-join heal, so an oversized merge holds threads two other writers
 * take in the same order. A quarter of `MARK_SEEN_MAX_IDS`, deliberately: a merged id is several
 * statements where a marked id is one.
 */
export const THREAD_MERGE_MAX_IDS = 50;

export interface ThreadPatchBody {
  muted?: boolean;
}
export interface ThreadRenameBody {
  subject: string;
}
export interface ThreadMergeBody {
  threadIds: string[];
  subject?: string;
}

/**
 * ThreadService — thread-level mutations. Each client-visible
 * mutation runs ONE `db.transaction` that writes the `threads`/`messages` rows AND
 * appends the corresponding `change_log` row(s). Every write is scoped to
 * `ctx.accountId`: a cross-account id is a 404. `merge` reassigns the merged
 * threads' messages onto a target and tombstones the emptied threads — all atomic.
 */
export class ThreadService {
  async get(ctx: ServiceContext, id: string): Promise<ThreadDTO> {
    await requireActiveThread(asTx(ctx), ctx.accountId, id);
    const dto = await materializeThread(ctx.db, ctx.accountId, id);
    if (!dto) throw new ServiceError("not_found", 404, "thread not found");
    return dto;
  }

  async patch(ctx: ServiceContext, id: string, body: ThreadPatchBody): Promise<ThreadDTO> {
    if (body.muted !== undefined && typeof body.muted !== "boolean") {
      throw new ServiceError("validation_failed", 400, "muted must be a boolean");
    }
    await asTx(ctx).transaction(async (tx) => {
      const set: Record<string, unknown> = { updatedAt: ctx.now() };
      if (body.muted !== undefined) set.muted = body.muted;
      const updated = await tx.update(threads).set(set)
        .where(and(eq(threads.id, id), eq(threads.accountId, ctx.accountId)))
        .returning({ id: threads.id });
      if (updated.length === 0) throw new ServiceError("not_found", 404, "thread not found");
      await requireActiveThread(tx, ctx.accountId, id);
      await recordChange(tx, { accountId: ctx.accountId, entityType: "thread", entityId: id, op: "update", meta: null });
    });
    return this.reload(ctx, id);
  }

  async rename(ctx: ServiceContext, id: string, body: ThreadRenameBody): Promise<ThreadDTO> {
    if (typeof body.subject !== "string") {
      throw new ServiceError("validation_failed", 400, "subject is required");
    }
    await asTx(ctx).transaction(async (tx) => {
      const updated = await tx.update(threads).set({ subject: body.subject, updatedAt: ctx.now() })
        .where(and(eq(threads.id, id), eq(threads.accountId, ctx.accountId)))
        .returning({ id: threads.id });
      if (updated.length === 0) throw new ServiceError("not_found", 404, "thread not found");
      await requireActiveThread(tx, ctx.accountId, id);
      await recordChange(tx, { accountId: ctx.accountId, entityType: "thread", entityId: id, op: "update", meta: null });
    });
    return this.reload(ctx, id);
  }

  async merge(
    ctx: ServiceContext, body: ThreadMergeBody,
    opts: { idempotency?: ThreadIdempotency | null } = {},
  ): Promise<ThreadDTO> {
    if (!mergeLockedThreads) throw new ServiceError("not_found", 404, "thread merge is unavailable on this device");
    const threadIds = body.threadIds;
    if (!Array.isArray(threadIds) || threadIds.length < 2) {
      throw new ServiceError("validation_failed", 400, "threadIds must contain at least two thread ids");
    }
    // THE UPPER BOUND, which this validation had only the lower half of. Every id costs a
    // `FOR UPDATE` lock held to commit, three UPDATEs, a DELETE and one change-log row per
    // message moved — all inside ONE transaction on the lock order this method's own comment
    // documents. An unbounded list is therefore an unbounded lock set on the account's threads,
    // taken by a caller who chose its size; see {@link THREAD_MERGE_MAX_IDS}.
    if (threadIds.length > THREAD_MERGE_MAX_IDS) {
      throw new ServiceError(
        "payload_too_large", 413,
        `threadIds names ${threadIds.length} threads; at most ${THREAD_MERGE_MAX_IDS} may be merged at once`,
      );
    }
    // Shape before the query, for the reason `MessageService.getBodies` gives about its own ids:
    // a malformed id reaches Postgres as 22P02 and surfaces as a 500 for a plainly bad request,
    // and whether a string is a uuid is decidable without the database.
    for (const t of threadIds) {
      if (typeof t !== "string" || !UUID_RE.test(t)) {
        throw new ServiceError("validation_failed", 400, "threadIds must be thread ids");
      }
    }
    if (body.subject !== undefined && typeof body.subject !== "string") {
      throw new ServiceError("validation_failed", 400, "subject must be a string");
    }

    // The account row FOR SHARE first, before the thread rows: the key's claim reads it at the end.
    const merged = await withAccountTx(ctx, async (tx) => {
      await lockThreadStructure(bridgeTx(tx), ctx.accountId);
      // Ownership gate: EVERY id must belong to the caller's account, else 404 — and the
      // gate LOCKS what it reads. Taking the thread rows first puts this transaction on the
      // one lock order every writer of a thread shares (thread rows, then message rows, then
      // the change-log seq): ingest's mergeThreadMessage locks the thread row before its
      // message, and the worker's thread-join heal locks its group's thread rows before its
      // moves for the same reason. A merge that locked messages first could hold them while
      // waiting on a thread row the heal holds while waiting on those messages — a cycle
      // Postgres resolves by aborting one side into a user-facing 500.
      // ORDER BY id under the row lock: two merges overlapping in two threads would otherwise
      // lock them in whatever order their plans scan, and deadlock each other thread-to-thread.
      const owned = await dialect(ctx.db).forUpdate(tx.select({ id: threads.id }).from(threads)
        .where(and(eq(threads.accountId, ctx.accountId), inArray(threads.id, threadIds),
          notExists(tx.select({ one: sql`1` }).from(passProgress).where(onPass("thread_cleanup", ctx.accountId, threads.id)))))
        .orderBy(asc(threads.id)));
      if (owned.length !== new Set(threadIds).size) {
        throw new ServiceError("not_found", 404, "thread not found");
      }

      const target = threadIds[0]!;
      const others = threadIds.slice(1).filter((t) => t !== target);

      const result = await mergeLockedThreads(bridgeTx(tx), ctx.accountId, target, others, {
        automatic: false, now: ctx.now(), subject: body.subject,
      });
      if (!result) throw new Error("Explicit merge cannot be deferred");
      // The mirror needs both halves of a moved draft's reference in this transaction.
      for (const c of result.changes) {
        const change = { accountId: ctx.accountId, entityId: c.entityId, meta: null };
        if (c.entityType === "message") {
          await recordChange(tx, { ...change, entityType: "message", op: "update" });
        } else if (c.entityType === "draft") {
          await recordChange(tx, { ...change, entityType: "draft", op: "update" });
        } else {
          await recordChange(tx, { ...change, entityType: c.entityType, op: c.op });
        }
      }

      /* THE ANSWER IS MATERIALIZED IN HERE, reading this transaction's own uncommitted writes, so
         the DTO stored below is byte-for-byte the one the route returns. */
      const dto = await materializeThread(asDb(tx), ctx.accountId, target);
      if (!dto) throw new ServiceError("internal", 500, "thread vanished after write");

      /* THE KEY IS CLAIMED WITH THE MERGE, not after it. A merge DELETES the threads it absorbed,
         so a retry after a lost response finds ids that no longer exist and the ownership gate
         above answers 404 — a committed merge indistinguishable from a rejection. Claiming inside
         this transaction makes the retry a replay of this answer; a lost claim rolls the whole
         merge back and the winner's response is served. */
      if (opts.idempotency) {
        const claimed = await claimIdempotencyKey(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: 200,
          responseJson: dto,
          seq: null,
          now: ctx.now(),
        });
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }
      return dto;
    });

    return merged;
  }

  private async reload(ctx: ServiceContext, id: string): Promise<ThreadDTO> {
    const dto = await materializeThread(ctx.db, ctx.accountId, id);
    if (!dto) throw new ServiceError("internal", 500, "thread vanished after write");
    return dto;
  }
}

export const threadService = new ThreadService();
