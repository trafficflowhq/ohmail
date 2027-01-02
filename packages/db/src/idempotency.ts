import { and, eq, inArray, isNotNull, isNull, like, lte, ne, or, sql, type SQL } from "drizzle-orm";
/* The mail half directly — see the note in `change-log.ts`. `idempotency_keys` is a mail table. */
import { drafts, idempotencyKeys, mailboxes, messages } from "./schema-mail.js";
import type { Tx } from "./change-log.js";
import { fenceErased } from "./erasure-fence.js";
import { dialect } from "./dialect/index.js";

/**
 * The `idempotency_keys` WRITE primitive, in `packages/db` because six services need it and
 * `packages/services` may not import `packages/api`. A CLAIM, not an insert. Committing the dedup
 * row with the effect was not sufficient: two concurrent invocations both miss the autocommit
 * lookup, both apply the effect, and with `ON CONFLICT DO NOTHING` the second insert quietly does
 * nothing. So the claim's result is load-bearing: the second INSERT BLOCKS until the first
 * transaction ends; a caller that did not claim throws — rolling back its own effect — and the
 * request replays the winner's stored response. Expiry is enforced: the claim takes over an
 * EXPIRED row, and {@link pruneIdempotencyKeys} deletes what aged out.
 */

/** The TTL of a stored idempotent response. */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/** `expires_at` for a row written now. */
export function idempotencyExpiry(now: Date, ttlMs: number = IDEMPOTENCY_TTL_MS): Date {
  return new Date(now.getTime() + ttlMs);
}

/**
 * A KEY CLAIMED BEFORE ITS ANSWER EXISTS — the status and body of a PENDING row. A request whose
 * effect is many transactions long (the Screener's suggestion purchase) binds its key to its body
 * first and settles the answer onto the row at the end. 102 is never a stored answer: the one
 * replay renderer turns it into a retryable "still running" refusal, never a response.
 */
export const IDEMPOTENCY_PENDING_STATUS = 102;
export const IDEMPOTENCY_PENDING_BODY = "pending";

/** Identify Connect receipts so removing a mailbox can retire only its stored create answer. */
export const MAILBOX_RECEIPT_HASH_PREFIX = "mailbox-create:";

export async function retireMailboxCreateReceipt(tx: Tx, accountId: string, mailboxId: string): Promise<void> {
  await tx.delete(idempotencyKeys).where(and(
    eq(idempotencyKeys.accountId, accountId),
    like(idempotencyKeys.requestHash, `${MAILBOX_RECEIPT_HASH_PREFIX}%`),
    eq(dialect(tx).jsonText(idempotencyKeys.responseJson, "id"), mailboxId),
  ));
}

export interface IdempotencyClaimInput {
  accountId: string;
  key: string;
  requestHash: string;
  responseStatus: number;
  /** The verbatim response body to replay. */
  responseJson: unknown;
  /** `change_log` seq to re-emit as `X-Sync-Seq` on replay (null when the mutation emitted none). */
  seq: number | null;
  /** The request clock (`ctx.now()`), used for both `expires_at` and the expired-row takeover. */
  now: Date;
  /** How long the row binds the key; absent is {@link IDEMPOTENCY_TTL_MS}. A pending claim's is short. */
  ttlMs?: number;
}

/**
 * Claim `(account_id, key)` for THIS transaction and store the response to replay.
 *
 * Returns `true` when this transaction owns the key, `false` when a concurrent
 * transaction already committed it — in which case the caller MUST throw so its own
 * effect rolls back (see the module doc). An expired row is taken over rather than
 * treated as a conflict.
 */
export async function claimIdempotencyKey(tx: Tx, i: IdempotencyClaimInput): Promise<boolean> {
  return writeClaim(tx, i, lte(idempotencyKeys.expiresAt, i.now));
}

/**
 * SETTLE THE ANSWER ONTO A KEY THIS REQUEST CLAIMED PENDING. It takes the row over while it is
 * still pending under the SAME request hash and unerased — this request's own claim, or a
 * same-body twin's after an expiry — or once it has expired, like any claim. A row somebody else
 * settled, another body's claim or an erasure's stamp answers `false`, and the caller throws so
 * the request replays whatever the key now holds.
 */
export async function settleIdempotencyKey(tx: Tx, i: IdempotencyClaimInput): Promise<boolean> {
  return writeClaim(tx, i, or(
    lte(idempotencyKeys.expiresAt, i.now),
    and(
      eq(idempotencyKeys.responseStatus, IDEMPOTENCY_PENDING_STATUS),
      eq(idempotencyKeys.requestHash, i.requestHash),
      isNull(idempotencyKeys.erasedAt),
    ),
  )!);
}

/**
 * HAND BACK A PENDING KEY this request will not answer — a run that faulted or refused mid-way —
 * so its retry runs instead of waiting out the TTL. Only a pending row: under this request's hash,
 * or one an erasure stamped, whose hash it blanked. A takeover clears the stamp, so a stamped row is
 * this run's claim unless the claim outlived its TTL and a same-key request took it over before the
 * erasure. A settled answer is never deleted: a retry would apply the effect twice.
 */
export async function releasePendingIdempotencyKey(
  tx: Tx, i: { accountId: string; key: string; requestHash: string },
): Promise<boolean> {
  const gone = await tx
    .delete(idempotencyKeys)
    .where(and(
      eq(idempotencyKeys.accountId, i.accountId),
      eq(idempotencyKeys.key, i.key),
      or(eq(idempotencyKeys.requestHash, i.requestHash), isNotNull(idempotencyKeys.erasedAt)),
      eq(idempotencyKeys.responseStatus, IDEMPOTENCY_PENDING_STATUS),
    ))
    .returning({ key: idempotencyKeys.key });
  return gone.length > 0;
}

/** The one writer: insert, or take the live row over only where `takeOver` holds. */
async function writeClaim(tx: Tx, i: IdempotencyClaimInput, takeOver: SQL): Promise<boolean> {
  /* THE FENCE, HERE AND NOT AT NINETEEN CALL SITES. `idempotency_keys` is a table the Art. 17
     sweep empties, and a claim is written by a request that was valid when it started: the
     screener's suggest run reads a balance and awaits a model between its session check and this
     claim, and an erasure landing in that window left the claim behind. Local, so a twentieth
     caller inherits it; a second FOR SHARE read inside an already-fenced transaction re-takes a
     lock this transaction holds and costs one indexed row. */
  await fenceErased(tx, dialect(tx), { accountId: i.accountId });
  const row = {
    accountId: i.accountId,
    key: i.key,
    requestHash: i.requestHash,
    responseStatus: i.responseStatus,
    responseJson: i.responseJson,
    seq: i.seq,
    expiresAt: idempotencyExpiry(i.now, i.ttlMs),
    createdAt: i.now,
  };
  const claimed = await tx
    .insert(idempotencyKeys)
    .values(row)
    .onConflictDoUpdate({
      target: [idempotencyKeys.accountId, idempotencyKeys.key],
      set: {
        requestHash: row.requestHash,
        responseStatus: row.responseStatus,
        responseJson: row.responseJson,
        seq: row.seq,
        expiresAt: row.expiresAt,
        createdAt: row.createdAt,
        // A takeover writes a NEW answer, so an erasure's stamp on the row it replaces goes with
        // the old one; left standing, every replay of the new answer would be a 410.
        erasedAt: null,
      },
      // ONLY the row `takeOver` names — for a claim, an already-expired one. A live row belongs
      // to whoever committed it and must make this claim fail.
      setWhere: takeOver,
    })
    .returning({ key: idempotencyKeys.key });
  return claimed.length > 0;
}

/**
 * Delete every `idempotency_keys` row whose TTL has passed. Run from the worker's
 * maintenance pass — without it the table only grows, since a mutation never revisits
 * its own key. `batch` caps one call (the local stores' retention); the next call takes the rest.
 */
export async function pruneIdempotencyKeys(tx: Tx, now: Date, batch?: number): Promise<number> {
  const aged = lte(idempotencyKeys.expiresAt, now);
  const where = batch === undefined ? aged : sql`(${idempotencyKeys.accountId}, ${idempotencyKeys.key}) in ${
    tx.select({ a: idempotencyKeys.accountId, k: idempotencyKeys.key }).from(idempotencyKeys).where(aged).limit(batch)
  }`;
  const gone = await tx
    .delete(idempotencyKeys)
    .where(where)
    .returning({ key: idempotencyKeys.key });
  return gone.length;
}

/**
 * Read a stored idempotent response for `(accountId, key)` that has NOT expired.
 *
 * `erasedAt` travels with it rather than being filtered out here: an erased row is not absent —
 * absent means "replay the mutation", and this row exists precisely to say that the mutation
 * already happened and its answer is gone. The caller turns the stamp into a 410.
 */
export async function readIdempotencyKey(
  tx: Tx,
  accountId: string,
  key: string,
  now: Date,
): Promise<
  {
    requestHash: string; responseStatus: number; responseJson: unknown; seq: number | null;
    erasedAt: Date | null;
  } | null
> {
  const rows = await tx
    .select({
      requestHash: idempotencyKeys.requestHash,
      responseStatus: idempotencyKeys.responseStatus,
      responseJson: idempotencyKeys.responseJson,
      seq: idempotencyKeys.seq,
      expiresAt: idempotencyKeys.expiresAt,
      erasedAt: idempotencyKeys.erasedAt,
    })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.accountId, accountId), eq(idempotencyKeys.key, key)))
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  if (row.expiresAt.getTime() <= now.getTime()) return null;   // aged out ⇒ as good as absent
  return {
    requestHash: row.requestHash,
    responseStatus: row.responseStatus,
    responseJson: row.responseJson,
    seq: row.seq ?? null,
    erasedAt: row.erasedAt ?? null,
  };
}

/**
 * BLANK THE CONTENT OF THE IDEMPOTENCY ROWS AN ERASURE REACHES, and stamp what was done.
 * `response_json` is a verbatim copy of what a mutation answered (a draft's body and recipients),
 * so an erasure that left it would leave a 24-hour copy behind a retry. Run inside the erasure's
 * transaction; an already-stamped row keeps its first stamp. Without `mailboxId`, every row of
 * the account. With it, a stored response is read by what it NAMES: spared only when it names
 * another live mailbox and nothing of this one (its id, a message, a thread or a draft it holds).
 * The caller can supply affected IDs for detached drafts and rows it has already deleted.
 * Anything unattributable is blanked.
 */
export const IDEMPOTENT_ERASED_BODY = "erased";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ID_CHUNK = 500;

export async function eraseIdempotentResponses(
  tx: Tx, accountId: string, now: Date, scope?: { mailboxId: string; affectedIds?: Iterable<string> },
): Promise<number> {
  const blank = (only?: SQL) => tx
    .update(idempotencyKeys)
    // A JSON STRING, not `null`. The column is `not null`, and drizzle writes a JS `null` as SQL
    // NULL on both dialects, which the constraint refuses — measured, as a 500 on the erase route.
    // `"erased"` is a value both stores accept and reads as what it is; `erased_at` is the record
    // that decides, and the replay never serves this either way. The request's hash goes too: a
    // short body (a contact's address) is confirmed by hashing a guess. `""` matches no hash.
    .set({ responseJson: IDEMPOTENT_ERASED_BODY, erasedAt: now, requestHash: "" })
    .where(and(eq(idempotencyKeys.accountId, accountId), isNull(idempotencyKeys.erasedAt), only))
    .returning({ key: idempotencyKeys.key });
  if (!scope) return (await blank()).length;

  const rows = await tx.select({ key: idempotencyKeys.key, json: idempotencyKeys.responseJson })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.accountId, accountId), isNull(idempotencyKeys.erasedAt)));
  if (rows.length === 0) return 0;
  const erased = scope.mailboxId.toLowerCase();
  const affected = new Set(scope.affectedIds);
  const others = new Set((await tx.select({ id: mailboxes.id }).from(mailboxes).where(and(
    eq(mailboxes.accountId, accountId), ne(mailboxes.id, scope.mailboxId), isNull(mailboxes.erasedAt),
  ))).map((m) => m.id.toLowerCase()));
  const named = rows.map((r) => ({
    key: r.key, ids: new Set((JSON.stringify(r.json ?? null).match(UUID) ?? []).map((u) => u.toLowerCase())),
  }));
  const candidates = named.filter((r) => !r.ids.has(erased) && [...r.ids].some((u) => others.has(u))
    && ![...r.ids].some((u) => affected.has(u)));
  const held = await heldByMailbox(tx, accountId, scope.mailboxId,
    [...new Set(candidates.flatMap((r) => [...r.ids].filter((u) => !others.has(u))))]);
  const spared = new Set(candidates.filter((r) => ![...r.ids].some((u) => held.has(u))).map((r) => r.key));
  const keys = rows.map((r) => r.key).filter((k) => !spared.has(k));
  let n = 0;
  for (let i = 0; i < keys.length; i += ID_CHUNK) {
    n += (await blank(inArray(idempotencyKeys.key, keys.slice(i, i + ID_CHUNK)))).length;
  }
  return n;
}

/** Which of `ids` name a message, its thread, or a draft this mailbox holds — lowercased. */
async function heldByMailbox(tx: Tx, accountId: string, mailboxId: string, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    const inMailbox = (await tx.select({ id: messages.id, threadId: messages.threadId }).from(messages).where(and(
      eq(messages.accountId, accountId), eq(messages.mailboxId, mailboxId),
      or(inArray(messages.id, chunk), inArray(messages.threadId, chunk)),
    )));
    for (const m of inMailbox) {
      out.add(m.id.toLowerCase());
      if (m.threadId) out.add(m.threadId.toLowerCase());
    }
    for (const d of await tx.select({ id: drafts.id }).from(drafts).where(and(
      eq(drafts.accountId, accountId), eq(drafts.mailboxId, mailboxId), inArray(drafts.id, chunk),
    ))) out.add(d.id.toLowerCase());
  }
  return out;
}
