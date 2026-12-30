import { and, asc, desc, eq, gt, inArray, lt, ne, or } from "drizzle-orm";
import { mailboxes, organizerRequests } from "./schema-mail.js";
import type { Tx } from "./change-log.js";
import { fenceErased } from "./erasure-fence.js";
import { dialect } from "./dialect/index.js";
import { OrganizerFoldersUnavailableError, readOrganizerRole } from "./organizer-role.js";
import { ruleMatchKey } from "./screener-apply.js";

/**
 * `organizer_requests` — the READER'S OWN bookkeeping. The mailbox itself (`ohmail/_meta`, via
 * `RequestIo`) is the record the organizer acts on; this table is what the reader's own cycle
 * reads to know which of ITS decisions are still in flight (`schema-mail.ts#organizerRequests`
 * has the four states and why the row is not the record). Every function operates on ONE
 * install's own database and is deliberately unreachable from the organizer's side of a handover:
 * the organizer never queries this table — it reads the folder. In `packages/db` for
 * `learning-signal.ts`'s reason: the worker's reader cycle writes these rows every poll and may
 * not import `@trafficflow/services` at runtime.
 */

/**
 * The closed set the migration's CHECK carries.
 *
 * `refused` joined in mail 0090 and it is the state that made the other four honest. Before it, a
 * reader inferred `applied` from its record's ABSENCE from the mailbox — and an organizer removes
 * a record both when it applies one and when it REFUSES one, so "applied" was being reported for
 * decisions that had been thrown away. The organizer now says which, on a signed ack record, and
 * this is where the answer lands.
 */
export const REQUEST_STATES = ["pending", "sent", "applied", "expired", "refused"] as const;
export type RequestState = (typeof REQUEST_STATES)[number];

/**
 * A state a row will never leave. What the Screener list may stop excluding a sender for. One
 * exception: an `expired` rule leg still takes a late answer that finishes it (applied, or a
 * delete refused `no_such_rule`); every other kind's expiry is final.
 */
export const TERMINAL_REQUEST_STATES = ["applied", "expired", "refused"] as const;

export interface OrganizerRequestRow {
  id: string;
  accountId: string;
  mailboxId: string;
  kind: string;
  payload: unknown;
  decidedAt: Date;
  state: RequestState;
  sentAt: Date | null;
  resolvedAt: Date | null;
  /** Why the organizer said no. Non-null only in `refused`. A closed vocabulary — see the column. */
  refusedReason: string | null;
  createdAt: Date;
}

function toRow(r: {
  id: string; accountId: string; mailboxId: string; kind: string; payload: unknown;
  decidedAt: Date; state: string; sentAt: Date | null; resolvedAt: Date | null;
  refusedReason: string | null; createdAt: Date;
}): OrganizerRequestRow {
  return {
    id: r.id, accountId: r.accountId, mailboxId: r.mailboxId, kind: r.kind, payload: r.payload,
    decidedAt: r.decidedAt, refusedReason: r.refusedReason,
    // Coerced, never trusted — the column is NOT NULL with a CHECK behind it, so an unrecognised
    // value is unreachable from this tree, and the direction it must fail in if it ever happens is
    // the one that gets a HUMAN looked at again rather than silently vanished: `pending` is where
    // every row starts, so the reader's cycle re-tries the append rather than forgetting the row.
    state: (REQUEST_STATES as readonly string[]).includes(r.state) ? (r.state as RequestState) : "pending",
    sentAt: r.sentAt, resolvedAt: r.resolvedAt, createdAt: r.createdAt,
  };
}

/** Called while the mailbox row is locked by the erasure fence. */
async function assertFolderRequestAllowed(tx: Tx, input: {
  accountId: string; mailboxId: string; kind: string;
}): Promise<void> {
  if (input.kind !== "message.move" && input.kind !== "message.file") return;
  const role = await readOrganizerRole(tx, dialect(tx), input.accountId, input.mailboxId);
  if (role?.foldersUnavailable) throw new OrganizerFoldersUnavailableError();
}

/**
 * WRITE ONE — the reader's own door creating a request. `id` is caller-supplied (not
 * `defaultRandom()`'s auto-generation) because it doubles as the `X-Ohmail-Request-Id` the
 * mailbox record carries: "the two identities are one" (the table's own header). The caller mints
 * it before this insert and reuses it when it formats the wire record.
 */
export async function insertOrganizerRequest(tx: Tx, input: {
  id: string; accountId: string; mailboxId: string; kind: string; payload: unknown; decidedAt: Date;
  /** New decisions from a reader need admission. Handover records carry decisions already accepted. */
  requireOrganizerFolders?: boolean;
  /** The organizer takes no request of this kind: the row is its refusal, by one of the closed reasons, and is never sent. */
  refused?: string;
}): Promise<OrganizerRequestRow> {
  /* THE FENCE, WITH THE MAILBOX IN IT. `reader-request.ts` already fenced before calling here and
     the row still landed: the fence was account-only while the erasure was of a MAILBOX, whose row
     SURVIVES its sweep as a tombstone. Both scopes, at the primitive, so the granularity is the
     writer's property and not something each caller has to remember. */
  await fenceErased(tx, dialect(tx), {
    accountId: input.accountId, mailboxId: input.mailboxId,
  });
  if (input.requireOrganizerFolders) await assertFolderRequestAllowed(tx, input);
  const [row] = await tx.insert(organizerRequests).values({
    id: input.id, accountId: input.accountId, mailboxId: input.mailboxId, kind: input.kind,
    payload: input.payload, decidedAt: input.decidedAt,
    ...(input.refused === undefined
      ? { state: "pending" }
      : { state: "refused", refusedReason: input.refused, resolvedAt: input.decidedAt }),
  }).returning();
  return toRow(row!);
}

/**
 * WRITE N UNDER ONE PRESS'S KEY, IDEMPOTENTLY — the set shape {@link insertOrganizerRequest}
 * cannot express. Same fence, same columns; the id is the difference. The caller DERIVES each one
 * from the press's key and the record's own member, so a retry mints the same ids and
 * `onConflictDoNothing` writes nothing the first attempt wrote — without it, a retried press is
 * somebody's mail moved twice.
 *
 * A row already there is REPORTED, never replaced: its `state` may have moved on to `sent` or
 * `applied`, and an upsert would drag a taken decision back to `pending`.
 */
export async function insertOrganizerRequestSet(tx: Tx, input: {
  accountId: string; mailboxId: string; kind: string; decidedAt: Date;
  records: readonly { id: string; payload: unknown }[];
}): Promise<{ written: string[]; already: string[] }> {
  if (input.records.length === 0) return { written: [], already: [] };
  await fenceErased(tx, dialect(tx), {
    accountId: input.accountId, mailboxId: input.mailboxId,
  });
  await assertFolderRequestAllowed(tx, input);
  const rows = await tx.insert(organizerRequests).values(
    input.records.map((r) => ({
      id: r.id, accountId: input.accountId, mailboxId: input.mailboxId, kind: input.kind,
      payload: r.payload, decidedAt: input.decidedAt, state: "pending",
    })),
  ).onConflictDoNothing().returning({ id: organizerRequests.id });
  const written = new Set(rows.map((r) => r.id));
  return {
    written: input.records.filter((r) => written.has(r.id)).map((r) => r.id),
    already: input.records.filter((r) => !written.has(r.id)).map((r) => r.id),
  };
}

/**
 * Every `pending` request on one mailbox, oldest first — what the reader's cycle appends next.
 * `decidedAt` then `id`: two decisions made in the same instant (a fast double-press, or a client
 * clock with second resolution) still land in a STABLE order across repeated reads, which matters
 * because `packages/organizer/src/request-drain.ts` — the organizer's OWN read of the analogous folder
 * records — sorts by that same pair for the identical reason (its own header: "two doors deciding
 * one sender in one cycle land in the order the human made them").
 */
export async function listPendingRequests(tx: Tx, mailboxId: string): Promise<OrganizerRequestRow[]> {
  const rows = await tx.select().from(organizerRequests)
    .where(and(eq(organizerRequests.mailboxId, mailboxId), eq(organizerRequests.state, "pending")))
    .orderBy(asc(organizerRequests.decidedAt), asc(organizerRequests.id));
  return rows.map(toRow);
}

/**
 * Every `sent` request on one mailbox, in the order they were decided — what the reader's cycle
 * checks for presence/absence, and the order its belt settles acks in, so a removal decided after
 * a create settles after it. `createdAt` breaks a tie of equal `decidedAt`, `id` the rest.
 */
export async function listSentRequests(tx: Tx, mailboxId: string): Promise<OrganizerRequestRow[]> {
  const rows = await tx.select().from(organizerRequests)
    .where(and(eq(organizerRequests.mailboxId, mailboxId), eq(organizerRequests.state, "sent")))
    .orderBy(asc(organizerRequests.decidedAt), asc(organizerRequests.createdAt), asc(organizerRequests.id));
  return rows.map(toRow);
}

/**
 * Every LIVE leg of one PRESS of this account: the rows of one kind decided at one instant, whatever
 * their state, on a mailbox that is not disabled (a tombstone organizes nothing, as the fan-out
 * reads it; an erased mailbox's legs are already gone). The caller narrows by the payload's key.
 */
export async function listPressLegs(
  tx: Tx, accountId: string, kind: string, decidedAt: Date,
): Promise<OrganizerRequestRow[]> {
  const rows = await tx.select({ r: organizerRequests }).from(organizerRequests)
    .innerJoin(mailboxes, and(eq(mailboxes.id, organizerRequests.mailboxId), eq(mailboxes.accountId, organizerRequests.accountId)))
    .where(and(
      eq(organizerRequests.accountId, accountId),
      eq(organizerRequests.kind, kind),
      eq(organizerRequests.decidedAt, decidedAt),
      ne(mailboxes.status, "disabled"),
    ));
  return rows.map((x) => toRow(x.r));
}

/**
 * The account's rule legs decided after `after`, every mailbox, each with whether its mailbox is
 * live: the later presses the belt checks before settling an older one.
 */
export async function listLaterRuleLegs(
  tx: Tx, accountId: string, after: Date,
): Promise<Array<OrganizerRequestRow & { live: boolean }>> {
  const rows = await tx.select({ r: organizerRequests, status: mailboxes.status }).from(organizerRequests)
    .innerJoin(mailboxes, and(eq(mailboxes.id, organizerRequests.mailboxId), eq(mailboxes.accountId, organizerRequests.accountId)))
    .where(and(
      eq(organizerRequests.accountId, accountId),
      inArray(organizerRequests.kind, ["rule.create", "rule.update", "rule.delete"]),
      gt(organizerRequests.decidedAt, after),
    ));
  return rows.map((x) => ({ ...toRow(x.r), live: x.status !== "disabled" }));
}

/**
 * How long a refusal is worth showing somebody. A `refused` row is terminal, so without a bound
 * it would ride the Screener list forever — a note about a decision made months ago. It is shown
 * for as long as an outstanding decision could have taken anyway (the same day-long window both
 * sides of the channel use), then goes quiet. Spelled here rather than imported from the worker's
 * `REQUEST_STALE_AFTER_MS`: this package must not depend on `apps/worker`, and the two answer
 * different questions that happen to want the same number — "when does a reader give up waiting"
 * and "when does a refusal stop being news".
 */
export const REFUSAL_VISIBLE_FOR_MS = 24 * 60 * 60 * 1000;

/** One outstanding decision, as the Screener list's exclusion and `pendingDecisions[]` both need it. */
export interface OutstandingMatch {
  id: string;
  scope: "sender" | "domain";
  /** The address (sender scope) or the domain (domain scope) the decision covers, lower-cased. */
  match: string;
  decidedAt: Date;
  /**
   * `pending`/`sent` are still IN FLIGHT — the sender is excluded from the queue because the
   * person has already answered for it. `refused` is NOT: the organizer said no, so the sender
   * comes BACK to the queue and this entry exists only to carry the reason.
   */
  state: "pending" | "sent" | "refused";
  /** What the organizer said no to. Non-null only when `state` is `refused`. */
  refusedReason: string | null;
}

/**
 * Every outstanding decision (`pending` or `sent`) THIS INSTALL has made for one ACCOUNT — what
 * `ScreenerReadService.list` reads to exclude a decided sender and to populate
 * `pendingDecisions[]`. Account-scoped rather than mailbox-scoped: `list`'s query carries no
 * per-row `mailboxId`, and the outstanding set is a handful of rows drained within a cycle or
 * two. An earlier mailbox-scoped sibling had no production caller and was deleted. Rows are
 * visible ONLY on the door that made the decision: this is per-install bookkeeping, so a decision
 * made on a desktop is invisible to Cloud's own `GET /screener` — "the sender leaves the reader's
 * queue immediately" means immediately on THAT door.
 */
export async function listOutstandingForAccount(
  tx: Tx, accountId: string, now?: Date,
): Promise<OutstandingMatch[]> {
  // A RECENT REFUSAL RIDES ALONG, and it is the one member of this set that is NOT outstanding.
  // The caller excludes `pending`/`sent` senders from the queue and must NOT exclude a refused
  // one — the organizer said no, so the person has to see the sender again. It is returned so the
  // reason can be shown beside it rather than the decision simply appearing to have evaporated.
  const refusedSince = new Date((now?.getTime() ?? Date.now()) - REFUSAL_VISIBLE_FOR_MS);
  const rows = await tx.select().from(organizerRequests)
    .where(and(
      eq(organizerRequests.accountId, accountId),
      or(
        eq(organizerRequests.state, "pending"),
        eq(organizerRequests.state, "sent"),
        and(eq(organizerRequests.state, "refused"), gt(organizerRequests.resolvedAt, refusedSince)),
      ),
    ));
  const out: OutstandingMatch[] = [];
  for (const r of rows) {
    // Defensive: this table's rows are all written by THIS install's own
    // `ScreenerService.requestAsReader`, which always writes `{scope, match, ...}` — but a row
    // whose shape does not parse is skipped rather than crashing the whole list, on the same
    // fail-safe direction `validateRequestPayload` takes for the drain's own untrusted read.
    const p = r.payload as { scope?: unknown; match?: unknown } | null;
    const scope = p?.scope === "confirmed_sender" ? "sender"
      : p?.scope === "confirmed_domain" ? "domain" : p?.scope;
    const match = p?.match;
    if ((scope !== "sender" && scope !== "domain") || typeof match !== "string" || match === "") continue;
    const state = r.state === "pending" || r.state === "sent" || r.state === "refused" ? r.state : null;
    if (state === null) continue;
    out.push({
      id: r.id, scope, match: ruleMatchKey(match), decidedAt: r.decidedAt, state,
      refusedReason: state === "refused" ? r.refusedReason : null,
    });
  }
  return out;
}

/** How many of this install's newest requests the waiting list reads. */
export const WAITING_REQUESTS_READ_MAX = 200;

/**
 * THIS INSTALL'S REQUESTS A SURFACE LISTS AS WAITING ON THE ORGANIZER, newest first: every one
 * still `pending`/`sent`, and every one RESOLVED within {@link REFUSAL_VISIBLE_FOR_MS} — a refusal
 * carries its reason that long, and an applied or expired row is how a client holding the request
 * learns it is over when no change says so. Bounded to the newest {@link WAITING_REQUESTS_READ_MAX}.
 */
export async function listRequestsForSurface(tx: Tx, accountId: string, now: Date): Promise<OrganizerRequestRow[]> {
  const since = new Date(now.getTime() - REFUSAL_VISIBLE_FOR_MS);
  const rows = await tx.select().from(organizerRequests)
    .where(and(
      eq(organizerRequests.accountId, accountId),
      or(
        eq(organizerRequests.state, "pending"),
        eq(organizerRequests.state, "sent"),
        gt(organizerRequests.resolvedAt, since),
      ),
    ))
    .orderBy(desc(organizerRequests.decidedAt), desc(organizerRequests.id))
    .limit(WAITING_REQUESTS_READ_MAX);
  return rows.map(toRow);
}

/** How many of this install's newest `profile.update` rows a settings pane reads. */
export const PROFILE_REQUESTS_READ_MAX = 200;

/**
 * THIS INSTALL'S SETTINGS CHANGES THAT NAME ANY OF `fields`, newest first — what a settings pane
 * reads to say where its last change went. `listOutstandingForAccount` keeps Screener decisions
 * only, so a refused `profile.update` was recorded here and read by nothing. Bounded to the newest
 * {@link PROFILE_REQUESTS_READ_MAX} of the account's profile rows; a field is a top-level key of
 * the payload, filtered here because the two stores hold the payload in different types.
 */
export async function listProfileRequestsNaming(
  tx: Tx, accountId: string, fields: string | readonly string[],
): Promise<OrganizerRequestRow[]> {
  const named = typeof fields === "string" ? [fields] : fields;
  const rows = await tx.select().from(organizerRequests)
    .where(and(eq(organizerRequests.accountId, accountId), eq(organizerRequests.kind, "profile.update")))
    .orderBy(desc(organizerRequests.decidedAt), desc(organizerRequests.id))
    .limit(PROFILE_REQUESTS_READ_MAX);
  return rows.map(toRow).filter((r) =>
    r.payload !== null && typeof r.payload === "object" && !Array.isArray(r.payload)
    && named.some((f) => f in (r.payload as Record<string, unknown>)));
}

/** `pending` → `sent`: the reader's cycle appended it to the mailbox. */
export async function markRequestsSent(tx: Tx, ids: readonly string[], sentAt: Date): Promise<void> {
  if (ids.length === 0) return;
  await tx.update(organizerRequests)
    .set({ state: "sent", sentAt })
    .where(and(inArray(organizerRequests.id, [...ids]), eq(organizerRequests.state, "pending")));
}

/**
 * `sent` → `applied`: the organizer ACKNOWLEDGED it as applied. Not "its id is no longer in the
 * mailbox", which is what this used to mean and was wrong: a refused record is equally absent, so
 * absence reported success for decisions that were thrown away. The evidence is now a signed ack
 * (`AckRecord`), and this function only records what that ack said. `from` exists for the ROLE
 * FLIP: an install that becomes the organizer settles its own leftover `pending` rows by applying
 * them directly — never `sent`, so they move `pending` → `applied`. `expired` is a rule leg's late
 * answer ({@link listExpiredRuleLegs}). Every other caller leaves the default and gets the guarded
 * `sent` → `applied` transition.
 */
export async function markRequestsApplied(
  tx: Tx, ids: readonly string[], resolvedAt: Date,
  opts: { from?: "sent" | "pending" | "expired" } = {},
): Promise<void> {
  if (ids.length === 0) return;
  await tx.update(organizerRequests)
    .set({ state: "applied", resolvedAt })
    .where(and(
      inArray(organizerRequests.id, [...ids]),
      eq(organizerRequests.state, opts.from ?? "sent"),
    ));
}

/**
 * `sent` → `refused`: the organizer acknowledged it and said no, and this is what it said.
 *
 * The reason is stored so the person can be told something better than "it did not happen" —
 * `pendingDecisions[]` carries it to the client. A `null` reason is a refusal whose named cause
 * this build does not recognise (a newer organizer's vocabulary), which is still a refusal and
 * must still leave the queue. `from: "expired"` is a rule delete's late `no_such_rule`, which
 * finishes its leg.
 */
export async function markRequestsRefused(
  tx: Tx, ids: readonly string[], reason: string | null, resolvedAt: Date,
  opts: { from?: "sent" | "expired" } = {},
): Promise<void> {
  if (ids.length === 0) return;
  await tx.update(organizerRequests)
    .set({ state: "refused", resolvedAt, refusedReason: reason })
    .where(and(inArray(organizerRequests.id, [...ids]), eq(organizerRequests.state, opts.from ?? "sent")));
}

/**
 * `sent` → `expired`: still in the mailbox past the window. Nobody is organizing. Final for every
 * kind but a rule leg, whose late answer may still finish it ({@link listExpiredRuleLegs}).
 *
 * `from` exists for the same reason {@link markRequestsApplied}'s does, and closes a row that
 * would otherwise be IMMORTAL: a `pending` row is one this install could never hand over — it
 * holds no key to sign with, or the append has failed every cycle — and every other expiry
 * predicate requires `sent`, so nothing would ever resolve it and the sender would stay out of the
 * Screener queue for ever.
 */
export async function markRequestsExpired(
  tx: Tx, ids: readonly string[], resolvedAt: Date,
  opts: { from?: "sent" | "pending" } = {},
): Promise<void> {
  if (ids.length === 0) return;
  await tx.update(organizerRequests)
    .set({ state: "expired", resolvedAt })
    .where(and(
      inArray(organizerRequests.id, [...ids]),
      eq(organizerRequests.state, opts.from ?? "sent"),
    ));
}

/**
 * `sent` rows older than `olderThan`, on one mailbox — the candidates for expiry. Read separately
 * from {@link listSentRequests} so the reader's cycle can tell "still present, still within the
 * window" (wait) from "still present, past the window" (expire) without two round trips through
 * the same predicate written twice.
 */
export async function listStaleSentRequests(
  tx: Tx, mailboxId: string, olderThan: Date,
): Promise<OrganizerRequestRow[]> {
  const rows = await tx.select().from(organizerRequests)
    .where(and(
      eq(organizerRequests.mailboxId, mailboxId),
      eq(organizerRequests.state, "sent"),
      lt(organizerRequests.sentAt, olderThan),
    ));
  return rows.map(toRow);
}

/** A mailbox row id is a uuid; any other string names no row, and Postgres refuses it as a bind. */
const ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RULE_KINDS = ["rule.create", "rule.update", "rule.delete"];

/**
 * The `expired` rule legs on one mailbox among `ids`: the rows a verified ack read this cycle
 * answers after the reader stopped waiting. Rule kinds only; any other kind's expiry is final.
 */
export async function listExpiredRuleLegs(
  tx: Tx, accountId: string, mailboxId: string, ids: Iterable<string>,
): Promise<OrganizerRequestRow[]> {
  const asked = [...new Set([...ids].filter((id) => ROW_ID.test(id)))];
  if (asked.length === 0) return [];
  const rows = await tx.select().from(organizerRequests)
    .where(and(
      eq(organizerRequests.accountId, accountId),
      eq(organizerRequests.mailboxId, mailboxId),
      eq(organizerRequests.state, "expired"),
      inArray(organizerRequests.kind, RULE_KINDS),
      inArray(organizerRequests.id, asked),
    ));
  return rows.map(toRow);
}

/**
 * Every rule leg on one mailbox that has not finished (not `applied`, and not a delete refused
 * `no_such_rule`), oldest press first: what a leaving mailbox asks the belt about.
 */
export async function listUnfinishedRuleLegs(tx: Tx, accountId: string, mailboxId: string): Promise<OrganizerRequestRow[]> {
  const rows = await tx.select().from(organizerRequests)
    .where(and(
      eq(organizerRequests.accountId, accountId),
      eq(organizerRequests.mailboxId, mailboxId),
      ne(organizerRequests.state, "applied"),
      inArray(organizerRequests.kind, RULE_KINDS),
    ))
    .orderBy(asc(organizerRequests.decidedAt), asc(organizerRequests.createdAt), asc(organizerRequests.id));
  return rows.map(toRow)
    .filter((r) => !(r.kind === "rule.delete" && r.state === "refused" && r.refusedReason === "no_such_rule"));
}

/**
 * Which of `ids` are mailbox rows THIS store holds — any account, removed rows included. The
 * request channel's mailbox check: a record naming another row of this store is refused, and an
 * id this store never minted is another install's name for the folder it was read from. One
 * query per batch, none for an empty set (an empty `IN` is not a statement).
 */
export async function mailboxRowsHeld(tx: Tx, ids: Iterable<string>): Promise<Set<string>> {
  const asked = [...new Set([...ids].filter((id) => ROW_ID.test(id)))];
  if (asked.length === 0) return new Set();
  const rows = await tx.select({ id: mailboxes.id }).from(mailboxes).where(inArray(mailboxes.id, asked));
  return new Set(rows.map((r) => r.id));
}
