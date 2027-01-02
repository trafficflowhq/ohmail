import {
  claimIdempotencyKey, readIdempotencyKey, idempotencyExpiry as dbIdempotencyExpiry,
  IDEMPOTENCY_PENDING_STATUS,
  type Tx,
} from "@trafficflow/db";
import type { Db } from "@trafficflow/services/mail";
import { errorResponse, jsonResponse, type Refused, type Replayed } from "./responses.js";

/** `expires_at = now + 24h`. The TTL itself lives in `packages/db`. */
export const idempotencyExpiry = dbIdempotencyExpiry;

/** Fingerprint the mailbox settings without including its credentials. */
export function mailboxReceiptBody(raw: string): string {
  const pick = (value: unknown, keys: readonly string[]) =>
    keys.map((key) => {
      const field = (value as Record<string, unknown> | null)?.[key];
      return field === null || ["string", "boolean", "number"].includes(typeof field) ? field : undefined;
    });
  const server = ["host", "user", "port", "secure", "allowInsecure", "trustCertificate"];
  let body;
  try { body = JSON.parse(raw); } catch { return ""; }
  return JSON.stringify([
    pick(body, ["address", "provider", "displayName", "authKind"]),
    pick(body?.imap, [...server, "smtpHost", "smtpUnsettled"]),
    body?.smtp == null ? null : pick(body.smtp, server),
  ]);
}

export interface StoredIdempotent {
  requestHash: string;
  responseStatus: number;
  responseJson: unknown;
  seq: number | null;
  /**
   * When an erasure blanked this row's stored response. NULL for every ordinary row. A stamped
   * row is NOT absent: absent means "run the mutation", and this one says the mutation already
   * happened and its answer has been erased — {@link replayOf} turns that into a 410.
   */
  erasedAt: Date | null;
}

export interface RecordIdempotentInput {
  accountId: string;
  key: string;
  requestHash: string;
  responseStatus: number;
  /** change_log seq to re-emit as `X-Sync-Seq` on replay (null when the mutation emitted none). */
  seq: number | null;
  responseJson: unknown;
  /** The request clock — `expires_at` and the expired-row takeover are both derived from it. */
  now: Date;
}

/**
 * Claim the idempotency record. Called by a mutation's service inside its tx so the stored
 * response commits atomically with the write — closing the commit-then-crash re-execution
 * window. Returns false when a concurrent transaction already committed this key, and the
 * caller must then abort its transaction so its duplicate effect rolls back and the request
 * replays the winner's response. See `claimIdempotencyKey` in `packages/db` — `ON CONFLICT
 * DO NOTHING` with an ignored result was a genuine double-effect bug.
 */
export async function recordIdempotent(tx: Tx, i: RecordIdempotentInput): Promise<boolean> {
  return claimIdempotencyKey(tx, {
    accountId: i.accountId,
    key: i.key,
    requestHash: i.requestHash,
    responseStatus: i.responseStatus,
    responseJson: i.responseJson,
    seq: i.seq,
    now: i.now,
  });
}

/**
 * Look up a stored, UNEXPIRED response for `(accountId, key)`, or null.
 *
 * `expires_at` is enforced here rather than merely written: a key is a 24-hour promise, and
 * a lookup that ignored expiry made every key permanent — so a client reusing a key days
 * later would replay an ancient response, and `idempotency_keys` could only grow. Pruning
 * the aged-out rows is the worker's maintenance pass (`pruneIdempotencyKeys`).
 */
export async function lookupIdempotent(
  db: Db, accountId: string, key: string, now: Date,
): Promise<StoredIdempotent | null> {
  return readIdempotencyKey(db as unknown as Tx, accountId, key, now);
}

/** The draft and version a create (201) or a save (200, `draftSaveReceipt`) left under its key. */
export function draftCreateOf(found: StoredIdempotent | null): { id: string; contentRevision: string } | null {
  if (!found || found.erasedAt || (found.responseStatus !== 201 && found.responseStatus !== 200)) return null;
  const created = found.responseJson as { id?: unknown; status?: unknown; contentRevision?: unknown } | null;
  if (created?.status !== "draft" || typeof created.id !== "string" || typeof created.contentRevision !== "string") {
    return null;
  }
  return { id: created.id, contentRevision: created.contentRevision };
}

/**
 * THE ONE PLACE A STORED RESPONSE BECOMES A RESPONSE.
 *
 * A replay answers what the original answered — the stored STATUS CLASS and body, verbatim. Where
 * a route re-derived it instead, the retry of a QUEUED delete came back 204 "the rule is gone"
 * about a rule the offline organizer was still running. It takes the WHOLE row, so a caller has
 * no field to shape with and the three owners cannot drift. Bodiless statuses are
 * `jsonResponse`'s: a 204's stored `{}` is the column's NOT NULL requirement and never ships.
 * A scoped reader can project the body while leaving the response status and sequence here.
 */
export function storedResponse(found: StoredIdempotent, projectBody?: (body: unknown) => unknown): Response {
  // A PENDING row holds no answer yet: the request that claimed it is still running. A retry is
  // told so and when to come back, never handed the placeholder as though it were the answer.
  if (found.responseStatus === IDEMPOTENCY_PENDING_STATUS) {
    return errorResponse("idempotency_in_progress", 409,
      "a request with this idempotency key is still running; retry it shortly",
      undefined, true, { "Retry-After": "2" });
  }
  return jsonResponse(projectBody ? projectBody(found.responseJson) : found.responseJson, {
    status: found.responseStatus,
    seq: found.seq ?? undefined,
  });
}

/**
 * A RETRY'S ANSWER FROM ITS ROW, for every reader of a key. An erasure's stamp first: the answer is
 * gone and so is the request's hash, which nothing may then compare. 410, the code every erased door
 * answers. Then a different request under the key is 409; the same one replays.
 */
export function replayOf(
  found: StoredIdempotent,
  requestHash: string,
  projectBody?: (body: unknown) => unknown,
): Refused | Replayed {
  if (found.erasedAt !== null) {
    return errorResponse("erased", 410, "this request's result has been erased; it cannot be replayed");
  }
  if (found.requestHash !== requestHash) {
    return errorResponse("idempotency_replay", 409, "idempotency key reused with a different request");
  }
  return storedResponse(found, projectBody) as Replayed;
}
