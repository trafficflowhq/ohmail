import { undoWithdrawnThreadAdmissions } from "@trafficflow/core/adapters/drizzle-repo";
import { accountOfMessage } from "@trafficflow/db";
import { BODY_PRELOAD_IDS_MAX } from "@trafficflow/core/drain-policy";
import { and, asc, desc, eq, gt, inArray, isNull, lte, max, ne, notExists, or, sql, type SQL } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  assertOrganizerRole,
  mailboxes, mailboxFolders, messages, messageInstances, folderState, messageBodies, messageStates, claimIdempotencyKey,
  recordChange, recordChanges, recordRouteOverride, demoteRoute, routeOverrideActionId,
  senderPatternFromAddress, reviseScreenerMessage, refreshReturnedAdvice,
  upsertDesiredSeen, upsertDesiredSeenMany, ringFilingDoorbell,
  decisionInstant, placementDecidedAfter, readDecidedAfter, goneEverywhereWhere,
  folderMoveNameError, validateFolderMovePayload, resolveFolderDestination, carryBinding, notSpamStampSql,
  type ChangeInput, type InventoryFolder, type LedgerTx, type OrganizedBy, type Tx,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import type { Destination, NativeLocator } from "@trafficflow/core/mail";
import {
  arrivedDamaged, createLogger, DAMAGED, httpsUnsubscribeUri, unsubscribeHeaderState,
  NEWS_FOLDER, LEGACY_NEWS_FOLDER, canonicalDestination,
} from "@trafficflow/core/mail";
import { bridgeTx, bridgeDb, withAccountTx, type Db, type ServiceContext } from "./context.js";
import { asServiceRefusal } from "./erasure-fence.js";
import { foldersEnabled, userFolderById, userFolderExclusion } from "./folders.js";
import { ServiceError, IdempotencyRaceLost } from "./errors.js";
import { instantRefusal, readInstant } from "./instant.js";
import { parseReaderZone, zonedMonth, zonedMonthOf, type ZonedMonth } from "./reader-clock.js";
import {
  materializeMessage, materializeMessages, materializeMessagesInOrder,
} from "./dto/materialize.js";
import {
  belowClockCursor, clampLimit, clampPageLimit, decodeListCursor, decodeNullableKeysetCursor, encodeClockCursor,
  encodeListCursor, encodeNullableKeysetCursor,
} from "./pagination.js";
import { requireUuid } from "./ids.js";
import { heldOutByResurfacedFolds } from "./resurfaced-fold.js";
import type { SearchService } from "./search-service.js";
import { truthy } from "./search-coverage.js";
import { arrivalKeyOf } from "./arrival-key.js";
import {
  moveDestinationWord, routeMailboxWrite, writeReaderRequest, type PendingRequest,
} from "./reader-request.js";
import { canFileOnConflict, hasTrashOrigin } from "./filing-after-delete.js";
import type {
  Folder,
  MessageBodyBatchItem,
  MessageBodyDTO,
  MessageDTO,
  MessagePatchBody,
  MoveBody,
  Page,
  TrashRowDTO,
  TriageState,
  UntrustedBody,
  MarkSeenBody as WireMarkSeenBody,
  WithheldMarker,
} from "@ohmail/wire";

/**
 * Where a best-effort filing doorbell reports a throw. Module scope and not injected: it is a
 * single warn line on a path whose failure costs one rotation, and nothing reads it back.
 */
const doorbellLog = createLogger({ service: "filing" });

/**
 * The stored row's withheld marker as the wire carries it — the CLOSED set, projected verbatim
 * (mail 0062, widened by mail 0065 and 0134). One function for the three body surfaces so they cannot
 * disagree about which markers exist; an unknown stored value is dropped rather than invented
 * into the union, which keeps a future migration's new reason a code deploy here first.
 */
function withheldOf(reason: string | null | undefined): { withheld: WithheldMarker } | Record<string, never> {
  return reason === "storage_cap" || reason === "junk_filed" || reason === "expunged" || reason === "too_large"
    ? { withheld: reason }
    : {};
}

const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);
/** Materialize inside the ambient tx (reads its uncommitted writes) — same query surface as Db. */
const asDb = (tx: Tx): Db => bridgeDb(tx);

/** The six canonical folders a message may live in / be moved to (core `Destination`). */
const FOLDERS: Destination[] = [
  "INBOX", "ohmail/Screener", "ohmail/News",
  "ohmail/Receipts", "ohmail/Screened", "ohmail/Quarantine",
];
const FOLDER_SET = new Set<string>(FOLDERS);

/** The user-folder path a Trash row's restore must look up, or `null` when the origin needs none. */
function restoreLookup(trashedFrom: string | null): string | null {
  if (trashedFrom === null || trashedFrom === "") return null;
  return FOLDER_SET.has(canonicalDestination(trashedFrom)) ? null : trashedFrom;
}

/**
 * The stored-row match for a view's folder: rows written before the 0.22 rename spell the News
 * pile `ohmail/Reads`, and a feed view that matched only the canonical name would silently
 * empty for exactly the mailboxes the rename exists for. One helper, so every list, count and
 * snapshot filter asks the same question.
 */
const desiredFolderMatches = (folder: Destination): SQL =>
  (folder as string) === NEWS_FOLDER
    ? inArray(folderState.desiredFolder, [NEWS_FOLDER, LEGACY_NEWS_FOLDER])
    : eq(folderState.desiredFolder, folder);

/**
 * The seven client "views". Five map directly to a `folder_state.desiredFolder`;
 * `new_for_you`/`previously_seen` are the unread/read split of the Imbox (INBOX).
 */
export type MessageView =
  | "imbox" | "feed" | "paper_trail" | "screened" | "quarantine"
  | "new_for_you" | "previously_seen";

const VIEW_FOLDER: Record<MessageView, Destination> = {
  imbox: "INBOX",
  feed: "ohmail/News",
  paper_trail: "ohmail/Receipts",
  screened: "ohmail/Screened",
  quarantine: "ohmail/Quarantine",
  new_for_you: "INBOX",
  previously_seen: "INBOX",
};
/** null ⇒ no unread constraint; the two Imbox splits pin unread true/false. */
const VIEW_UNREAD: Partial<Record<MessageView, boolean>> = {
  new_for_you: true,
  previously_seen: false,
};

/**
 * THE STATES THAT TAKE A ROW OUT OF "NEW FOR YOU" — the same four the client's Ohbox holds out,
 * named once here because the server now has to ask the same question.
 *
 * Three are the bottom piles (`pileOfState` in `client-engine/src/selectors.ts`): putting a
 * message away takes it out of the Ohbox, and the pile it went to is the only place it is. The
 * fourth, `resurfaced`, is not a pile — it is pinned ABOVE the group, so counting it here would
 * render it twice. `muted` and `none` are absent deliberately: no group holds them out.
 */
const NOT_NEW_FOR_YOU: readonly TriageState[] = ["reply_later", "set_aside", "bubbled_up", "resurfaced"];

/**
 * THE "NEW FOR YOU" PREDICATE — ONE DEFINITION, and the reason it is exported: the screen and
 * every act over it must agree about WHICH mail is in the group, or a control clears a pile the
 * person is not looking at. A caller composes its cursor onto these and nothing else; a second
 * spelling is the defect (`test/new-for-you-one-predicate.test.ts` refuses one).
 */
export function newForYouFilters(db: Db, accountId: string): SQL[] {
  return imboxSplitFilters(db, accountId, "new_for_you");
}

/**
 * Either half of the Imbox split — "New for you" and "Earlier" hold out the SAME four states, so
 * the read half is this predicate with the other unread value, never the generic view filter
 * (which listed parked and resurfaced mail the Ohbox shows elsewhere).
 */
function imboxSplitFilters(db: Db, accountId: string, view: "new_for_you" | "previously_seen"): SQL[] {
  return [
    eq(messages.accountId, accountId),
    desiredFolderMatches(VIEW_FOLDER[view]),
    eq(messages.unread, VIEW_UNREAD[view]!),
    // A tombstoned row keeps its `folder_state` (the reaper stamps `deleted_at` and touches
    // nothing else) — see `list`'s own note for the three answers that cost.
    isNull(messages.deletedAt),
    // NOT EXISTS and not a join: `message_states` is unique per message, so either shape is
    // exact, and a predicate composes into a caller's filter list while a join does not.
    notExists(
      db.select({ one: sql`1` }).from(messageStates).where(and(
        eq(messageStates.messageId, messages.id),
        eq(messageStates.accountId, accountId),
        inArray(messageStates.state, NOT_NEW_FOR_YOU as string[]),
      )),
    ),
  ];
}

export interface ListMessagesOptions {
  view: string;          // validated against MessageView (400 on unknown), or "folder" + folderId
  cursor?: string;
  limit?: number;
  /**
   * With `view: "folder"`: one of the account's own folders by `folder` ENTITY id (the folders
   * foundation). The read is gated on the account's "Use folders" flag and scoped through the
   * mailbox join; an id that resolves to nothing — gone, excluded, another account's, or the
   * flag off — answers an EMPTY final page rather than an error, because every one of those is
   * a folder the interface no longer shows and a surface mid-transition must not render a
   * refusal about it.
   */
  folderId?: string;
  /**
   * With NO cursor: start strictly below this keyset position — the client mirror's boundary, so
   * page one begins where the mirror ends. A cursor supersedes it (the cursor is the position).
   */
  before?: { date: string | null; id: string };
  /**
   * With `view: "all"` and NO cursor: start AT this position, inclusive — the History rail's jump
   * to a month (`first.date`): with no id, every message at or before that instant.
   */
  at?: { date: string | null; id?: string };
}

interface HistoryRank {
  month: string | null;
  offset: number;
  zone: string | undefined;
  before?: ListMessagesOptions["before"];
}

/**
 * One month of the History rail: how many messages, and its newest one — the jump target
 * (`view=all&atDate=<date>&atId=<id>` opens the list ON it).
 */
interface TimelineMonth {
  month: string;
  count: number;
  first: { date: string; id: string };
}

/** The History page ceiling: a page is one screen, and the index walk is priced per page. */
const HISTORY_PAGE_MAX = 50;

/** The bodies of a letter's patch and move: declared with the wire's vocabulary. */

/** `PATCH /messages` as it arrives: the wire's body, every field still to be judged here. */
export type MarkSeenBody = UntrustedBody<WireMarkSeenBody>;

/**
 * The batch cap, and why there is one. The route runs ONE transaction that allocates one
 * `change_log` seq per message from a row lock on `account_sync_state`, so the transaction's
 * duration is the window during which every other mutation on this account blocks. An uncapped
 * "select all, mark read" would hold that lock for tens of thousands of allocations on a 60 s
 * `maxDuration` platform — the request dies mid-flight and the client retries the same impossible
 * thing. 200 is `DEFAULT_SYNC_BATCH_MAX_MESSAGES`, deliberately: already the batch size the
 * system is tuned for. A client with more sends more requests, which also makes progress visible.
 */
export const MARK_SEEN_MAX_IDS = 200;

/** A batch read-state result: the updated DTOs plus the LAST emitted seq for `X-Sync-Seq`. */
export interface MarkSeenResult {
  items: MessageDTO[];
  seq: number | null;
}

/** Postgres would raise 22P02 on a malformed uuid, which is a 500 for what is plainly a 400. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


/** Idempotency handle the route threads in when an `Idempotency-Key` is present. */
export interface MoveIdempotency {
  key: string;
  requestHash: string;
}

/** A move's result: the DTO plus the `move` change seq to echo as `X-Sync-Seq`. */
export interface MoveResult<Seq extends number | null = number> {
  dto: MessageDTO;
  seq: Seq;
}

/**
 * A move or delete that became a REQUEST — this install reads the mailbox, another organizes it,
 * and the press is now waiting on that install (mail 0094). `dto` IS THE MESSAGE UNMOVED, and
 * that is the point: a request writes DESIRED state on the machine that holds the mailbox, and
 * NOTHING here — so the DTO is the row exactly as it stood before the press, and the client
 * renders "waiting for <holder>" beside a message that has not moved, rather than moving it
 * optimistically and un-moving it when the organizer refuses. There is no `seq`: nothing changed
 * in this install's store, and a `seq` would advance every client's cursor past a change that
 * does not exist.
 */
/**
 * A delete of a letter the server no longer holds anywhere: tombstoned, no copy on record, not
 * filed to Trash. Nothing is written, so there is no seq; the route answers 200 with the flag.
 */
export interface AlreadyGoneResult {
  dto: MessageDTO;
  alreadyGone: true;
}

export interface MoveRequestResult {
  pending: true;
  requestId: string;
  holder: OrganizedBy;
  /** The message as it still stands, unmoved. */
  dto: MessageDTO;
}

/**
 * A patch's result. `seq` is the LAST emitted change seq (null when the patch was
 * a no-op — neither `unread` nor `folder` supplied).
 */
export interface PatchResult {
  dto: MessageDTO;
  seq: number | null;
  /**
   * PRESENT WHEN THE `folder` HALF BECAME A REQUEST (mail 0094) — this install reads the mailbox
   * and another one organizes it, so the re-file is waiting on {@link PendingRequest.holder}.
   *
   * The two halves of a patch are decided SEPARATELY because they are separately permitted:
   * `unread` is the reader's one legitimate IMAP write and still lands locally, while the folder
   * change travels. So a patch carrying both can apply one half here and queue the other, and
   * `seq` describes only what this store actually did.
   */
  pending?: PendingRequest;
}

/**
 * THE ARRIVAL KEY'S KEYSET — `(key, id)` under `key desc, id desc`, where the key is
 * `Dialect.arrivalKey` (`sortAtOf(date, arrivedAt) ?? date ?? epoch`), the one order every client
 * sorts by (`selectors.ts` `tsOf`). The key is NON-NULL — an undated row with no arrival sits at
 * the epoch — so the keyset is a btree range, not the `OR date IS NULL` arm that walked a deep page
 * from the top (MSG-ORDER-CURSOR). The codec is unchanged: a new cursor never mints `null`, and an
 * old `null:<uuid>` cursor reads as the epoch position, which is where those rows now sort.
 */
function encodeMsgCursor(key: Date, id: string): string {
  return encodeNullableKeysetCursor(key.getTime(), id);
}
function decodeMsgCursor(cursor: string): { key: Date; id: string } {
  // The KEYSET decoder, not the bare-id one: a tuple bound against a uuid column is the 22P02 the
  // validator exists to stop. The NULLABLE variant, because pre-arrival cursors carry `null`.
  const { millis, id } = decodeNullableKeysetCursor(cursor);
  return { key: new Date(millis ?? 0), id };
}

function historyRankCursor(cursor: string): HistoryRank {
  const parts = cursor.length <= 180 ? cursor.slice("history:".length).split("|") : [];
  const [month, offset = "", date, id, zone] = parts;
  if (parts.length !== 5 || !/^\d+$/.test(offset) || (date && !id)) {
    throw new ServiceError("validation_failed", 400, "Invalid History cursor");
  }
  return {
    month: month || null, offset: Number(offset), zone: parseReaderZone(zone),
    ...(id ? { before: { date: date || null, id } } : {}),
  };
}

/**
 * The arrival key over a table alias, NULL for the undated rows (no date AND no arrival) — the
 * History rail's month BUCKETS, which count the undated tail apart rather than in January 1970.
 * Only for grouping: a `case` matches no index, so every probe compares on {@link keyOf} instead.
 */
function datedKey(d: ReturnType<typeof dialect>, alias: string): SQL {
  return sql`(case when ${undatedIn(alias)} then null else ${keyOf(d, alias)} end)`;
}

/** The arrival key over a table alias, spelled as the index is, so a probe on it is an index range. */
function keyOf(d: ReturnType<typeof dialect>, alias: string): SQL {
  return d.arrivalKey(sql.raw(alias + ".date"), sql.raw(alias + ".arrived_at"));
}

/** The undated rows (no date AND no arrival), kept out of a month by their own predicate. */
function undatedIn(alias: string): SQL {
  return sql.raw("(" + alias + ".date is null and " + alias + ".arrived_at is null)");
}

/** Strictly below a position under `key desc, id desc` — the one keyset every page walk takes. */
function afterKeyset(db: Db, pos: { key: Date; id: string }): SQL {
  return dialect(db).keysetBelow(arrivalKeyOf(db), sql`${messages.id}`, pos.key, pos.id);
}

/**
 * AT OR AFTER a position — {@link afterKeyset} with the position itself admitted, so the rail's
 * jump lands ON the month's newest message. With no id, every message at the instant is admitted.
 */
function atOrAfterKeyset(db: Db, pos: { key: Date; id: string | null }): SQL {
  const key = arrivalKeyOf(db);
  return pos.id === null
    ? sql`${key} <= ${dialect(db).ts(pos.key)}`
    : dialect(db).keysetBelow(key, sql`${messages.id}`, pos.key, pos.id, true);
}

/** The rail's jump position: an instant, and an id only when the caller names one. */
function atPositionOf(pos: { date: string | null; id?: string }): { key: Date; id: string | null } {
  if (pos.id !== undefined) return positionOf({ date: pos.date, id: pos.id }, "at");
  if (pos.date === null) throw new ServiceError("validation_failed", 400, "at needs atDate or atId");
  const read = readInstant(pos.date);
  if (!read.ok) throw new ServiceError("validation_failed", 400, instantRefusal("atDate", read.why));
  return { key: read.at, id: null };
}

/**
 * A client-named keyset position, validated at the door: a uuid id and a total instant, or 400. The
 * instant is an arrival KEY; an absent one is the epoch, where the undated rows sort.
 */
function positionOf(pos: { date: string | null; id: string }, field: "before" | "at"): { key: Date; id: string } {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pos.id)) {
    throw new ServiceError("validation_failed", 400, `${field}Id must be a message id`);
  }
  if (pos.date === null) return { key: new Date(0), id: pos.id };
  const read = readInstant(pos.date);
  if (!read.ok) throw new ServiceError("validation_failed", 400, instantRefusal(`${field}Date`, read.why));
  return { key: read.at, id: pos.id };
}

/**
 * A CLIENT-NAMED POSITION, ANCHORED ON THE ROW IT NAMES. A client from before the arrival key sends
 * the last row's HEADER date; read as a key, a stale-dated row's header drops the walk below a year
 * of mail. So while the named id is a living row of this account,
 * the position is that row's own key and the client's date is ignored; only a gone row falls back
 * to the date sent. Every client sends the id with its position, old and new.
 */
async function anchoredPosition(
  ctx: ServiceContext, pos: { date: string | null; id: string }, field: "before" | "at",
): Promise<{ key: Date; id: string }> {
  const read = positionOf(pos, field);
  // scoped-by: the id is read only within ctx.accountId's living rows
  const [row] = await ctx.db.select({ key: arrivalKeyOf(ctx.db) }).from(messages)
    .where(and(eq(messages.id, read.id), eq(messages.accountId, ctx.accountId), isNull(messages.deletedAt)))
    .limit(1);
  return row ? { key: row.key, id: read.id } : read;
}

/** An instant as the wire carries it (ISO), from what either store's driver handed back. */
function instantText(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "number") return new Date(v).toISOString();
  return new Date(String(v)).toISOString();
}

/** `key desc, id desc` over the arrival key — see {@link encodeMsgCursor}. No `nulls last`: the key is non-null. */
function msgOrder(db: Db): SQL[] {
  return [sql`${arrivalKeyOf(db)} desc`, desc(messages.id)];
}

export interface GetBodiesOptions {
  /** Opaque keyset cursor — the last `messages.id` a previous page returned. */
  after?: string;
  limit?: number;
  /**
   * The other mode: name the messages instead of paging through them. Present means
   * `after`/`limit` are ignored and exactly these ids are answered, capped at {@link
   * BODIES_IDS_MAX}. It exists for the thread open — a conversation needs its siblings' bodies at
   * once, and asking per message is N requests through the client's own concurrency limiter, so
   * the tail of a thread does not begin loading until a whole round trip has finished. The two
   * modes are the SAME ROUTE because they are the same read of the same rows under the same
   * `cost: "read"` and ownership proof; only the row selection differs. A second route would be a
   * second place for the account scoping to be written.
   */
  ids?: string[];
  preload?: boolean;
}

/**
 * The batch text pull bounds, on a `maxDuration = 60` lambda. `limit` defaults to 50, capped at
 * 100: each row is a whole stored body — the full `text` and sanitized `html` — so a page is far
 * heavier than a list page. The BYTE BUDGET is the real fence: a single page of newsletter html
 * can be hundreds of KiB, so 100 marketing bodies would push megabytes through the lambda.
 * Accumulated `text` + `html` is measured as the page is assembled and the page stops early past
 * ~4 MiB, returning a `nextCursor` so the client resumes exactly after the last row it received.
 * At least one row is always returned even when it alone exceeds the budget — otherwise one
 * oversized body would stall pagination for ever.
 */
export const BODIES_DEFAULT_LIMIT = 50;
export const BODIES_MAX_LIMIT = 100;

/**
 * How many ids `?ids=` may name. Twenty rather than the keyset mode's hundred, because this mode
 * is INTERACTIVE — a reader is waiting with a thread half-drawn — and the id list is a
 * client-chosen set rather than a page the server controls; it is well past any conversation a
 * reader scrolls. Over the cap is a REFUSAL, not a truncation, and the asymmetry with `limit`
 * (which clamps) is deliberate: a clamped page is honest because it carries a cursor for the
 * rest, while a truncated id list is indistinguishable from "those messages have no body". The
 * client splits its own list, so this is a contract guard rather than a state the product
 * reaches.
 */
export const BODIES_IDS_MAX = 20;
export const BODIES_BYTE_BUDGET = 4 * 1024 * 1024;

/**
 * The size probe — how the byte budget bounds the TRANSFER, not merely the response. The budget
 * used to be spent inside a loop over rows PostgreSQL had already sent: the response was bounded
 * and the cost was not — a budget enforced after the read is not a budget, and a sender chooses
 * each body's size. `octet_length` is why a second query is cheaper than the first was: for a
 * `text` column PostgreSQL answers from the varlena header, WITHOUT detoasting or transferring
 * the value; the fitting prefix is then fetched for real. `octet_length` and NOT `length`: the
 * budget is bytes, and `length()` counts CHARACTERS — under-counting non-ASCII mail by up to 4x.
 */
const BODY_BYTES = sql<number>`coalesce(octet_length(${messageBodies.text}), 0)
  + coalesce(octet_length(${messageBodies.html}), 0)`;

/**
 * The longest prefix of `sized` whose cumulative bytes fit {@link BODIES_BYTE_BUDGET}, INCLUDING
 * the row that crosses it.
 *
 * Including the crossing row is the old loop's behaviour kept verbatim, and it is load-bearing in
 * both directions: at least one row is always returned, so a single oversized body cannot stall
 * pagination for ever, and the transfer is therefore bounded by the budget PLUS one row rather
 * than by the budget exactly. That "plus one row" is the honest statement of the bound.
 */
function prefixUnderBudget(sized: readonly { messageId: string; bytes: number | string | null }[]): string[] {
  const take: string[] = [];
  let bytes = 0;
  for (const r of sized) {
    take.push(r.messageId);
    // `octet_length` is int4 and postgres.js hands back a number, but a driver that widened it to
    // a string (bigint-safe modes do) would make `+=` a concatenation and the comparison always
    // false — an unbounded transfer restored by a driver setting. Normalize before adding.
    bytes += Number(r.bytes ?? 0) || 0;
    if (bytes >= BODIES_BYTE_BUDGET) break;
  }
  return take;
}

/** One sized candidate row: the id and the bytes its body would cost to transfer. */
interface SizedCandidate { messageId: string; bytes: number | string | null }

/**
 * Size, then fetch — two passes, ONE SNAPSHOT. A byte budget spent on pass 1's answer bounds pass
 * 2's transfer only if the two passes see THE SAME ROWS: under READ COMMITTED each statement
 * takes its own snapshot, so a body empty when sized could be filled in by the worker between the
 * statements — pass 2 then transfers a body the budget was never asked about; a hundred of those
 * is the unbounded read, restored by a race. `repeatable read` + `read only` pins both to one
 * snapshot — the same fix `serializeOrganizerProfile` uses — and PGlite is real Postgres, so the
 * level holds on both stores. The transaction is cheap: two selects with no user work between
 * them.
 */
async function sizedThenFetch<R extends { messageId: string }>(
  ctx: ServiceContext,
  spec: {
    /** The candidate window, sizes only — never a body value. */
    window: (tx: Db) => PromiseLike<SizedCandidate[]>;
    /** How many of the window are eligible (the rest is the has-more sentinel), or `null` for all. */
    take: number | null;
    /** The bodies for the prefix that fits. */
    fetch: (tx: Db, ids: string[]) => PromiseLike<R[]>;
    item: (row: R) => MessageBodyBatchItem;
    /** Given the ids taken and the whole candidate window, the cursor for the rest. */
    cursor: (taken: string[], candidates: readonly SizedCandidate[]) => string | null;
  },
): Promise<Page<MessageBodyBatchItem>> {
  return asTx(ctx).transaction(async (tx) => {
    const db = asDb(tx);
    const candidates = await spec.window(db);
    const eligible = spec.take === null ? candidates : candidates.slice(0, spec.take);
    const taken = prefixUnderBudget(eligible);
    if (taken.length === 0) return { items: [], nextCursor: null };
    const rows = await spec.fetch(db, taken);
    return { items: rows.map(spec.item), nextCursor: spec.cursor(taken, candidates) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

/**
 * EVERY MESSAGE THE ACCOUNT OWNS: its own rows, the deleted ones out. History's list, History's
 * total and each mailbox's count in Settings ask this one question, so they state it once — the
 * mailbox count wrote its own WHERE and counted the deleted rows History leaves out. `from` is the
 * table or alias the statement names; the condition is also the History index's partial predicate.
 */
export function ownedMessages(accountId: string, from: "messages" | "n" | "m" = "messages"): SQL {
  const t = sql.identifier(from);
  return sql`${t}.account_id = ${accountId} and ${t}.deleted_at is null`;
}

/**
 * A Trash read with words walks at most this many of its letters, newest deletion first, asking each the words (the
 * search's own walk bound: six cuts of a page of 50, `SEARCH_PART_WALK_FACTOR`). A walk that ends short of a page says
 * where it stopped, and the next read goes on from there: no read asks the whole of a large Trash at once.
 */
export const TRASH_FIND_WALK = 1_200;

/** One row of Trash's walk: the letter, when it was deleted, where from, and its mailbox. */
interface TrashWalkRow { id: string; trashedAt: Date; micros: number; trashedFrom: string | null; mailboxId: string }

/** Where a Trash page ends: the walk goes on strictly below this row. */
const trashCursorOf = (r: TrashWalkRow): string => encodeClockCursor(r.trashedAt, r.id, r.micros);

/** Read at most this many folder members before choosing the account's arrival walk. */
const FOLDER_CANDIDATE_LIMIT = 512;

/** Zone names that are UTC itself, case-insensitively: their months need no re-count. */
const UTC_MONTHS = /^(?:Etc\/)?(?:UTC|GMT)$/i;

/**
 * MessageService — the read/patch/move surface over `messages`.
 * Reads are account-scoped (a cross-account id is a 404). Every client-visible
 * mutation runs ONE short `db.transaction` that writes the entity + a `change_log`
 * row — and, for a move, DEFERS the physical IMAP move to the worker:
 * the handler only writes `folder_state` desired=<target>, lastSetBy='us',
 * reconcileStatus='pending'; the always-on worker's `reconcileMailbox` performs the
 * IMAP move on its next cycle. The API NEVER opens an IMAP connection.
 */
export class MessageService {
  async list(ctx: ServiceContext, opts: ListMessagesOptions): Promise<Page<MessageDTO>> {
    // ── ONE OF THE USER'S OWN FOLDERS (the folders foundation) ─────────────────────────────
    // The same keyset walk the six views get, addressed by the folder ENTITY id and filtered
    // on the folder's canonical path within its own mailbox — the exact list the folder view
    // renders, continued past the client mirror's bootstrap window.
    if (opts.view === "folder") {
      if (typeof opts.folderId !== "string" || opts.folderId === "") {
        throw new ServiceError("validation_failed", 400, "view=folder requires folderId");
      }
      // SHAPE, before it reaches `mailbox_folders.id`. Without it a malformed `?folderId=` is
      // 22P02 from Postgres and a 500 to the caller — see `ids.ts`.
      requireUuid(opts.folderId, "folderId");
      if (!(await foldersEnabled(ctx.db, ctx.accountId))) return { items: [], nextCursor: null };
      const uf = await userFolderById(ctx.db, ctx.accountId, opts.folderId);
      if (uf === null) return { items: [], nextCursor: null };
      const filters = [
        eq(messages.accountId, ctx.accountId),
        eq(messages.mailboxId, uf.mailboxId),
        isNull(messages.deletedAt),
      ];
      const folder = and(
        eq(folderState.accountId, ctx.accountId),
        eq(folderState.desiredFolder, uf.folder),
        // User folders exclude the primary Inbox, the partial index's predicate.
        sql`${folderState.desiredFolder} <> 'INBOX'`,
      )!;
      // The caller's mirror boundary, page one only — the same keyset predicate the cursor
      // builds, from a client-named position instead of a server-minted cursor. VALIDATED at
      // the wire: a non-UUID id would bind against the uuid column and surface as a Postgres
      // 22P02 (a 500 for a malformed request), and an unparseable date silently selecting the
      // null-date branch would answer the WRONG page while looking like a success.
      if (!opts.cursor && opts.before) filters.push(afterKeyset(ctx.db, await anchoredPosition(ctx, opts.before, "before")));
      return this.pageOf(ctx, {
        limit: clampLimit(opts.limit),
        cursor: opts.cursor,
        filters,
        folder,
        folderName: uf.folder,
        mailboxId: uf.mailboxId,
      });
    }
    /**
     * Trash — mail this account deleted in ohmail (mail 0099). BEFORE `validView`: Trash is not
     * one of the seven views — it is the PROVIDER's folder, and its rows are TOMBSTONED, so this
     * read must not exclude `deleted_at`. In it: rows whose desired folder IS this mailbox's own
     * Trash path (the `mailboxes` join makes that per-mailbox). NOT in it: expunge-reaper
     * tombstones, mail trashed in ANOTHER client (the worker never reads the provider's Trash),
     * and mail whose FOLDER was deleted. Ordered by DELETION (`folder_state.updated_at desc`),
     * not date — the order a person looking for what they just deleted expects. No
     * `foldersEnabled` gate: Trash is the provider's own system folder.
     */
    if (opts.view === "trash") return this.listTrash(ctx, opts);
    if (opts.view === "all") return this.listAll(ctx, opts);
    const view = this.validView(opts.view);
    const limit = clampLimit(opts.limit);
    const desiredFolder = VIEW_FOLDER[view];
    const unread = VIEW_UNREAD[view];

    /* The two Imbox halves ARE {@link imboxSplitFilters} — the screen's own predicate. Every
       other view keeps the three below. */
    const split = view === "new_for_you" || view === "previously_seen";
    const filters = split ? imboxSplitFilters(ctx.db, ctx.accountId, view) : [
      eq(messages.accountId, ctx.accountId),
      desiredFolderMatches(desiredFolder),
      // Mail 0065: a tombstoned row keeps its folder_state (the reaper stamps `deleted_at` and
      // touches nothing else), so without this predicate an expunged message kept appearing in
      // its former view from THIS endpoint while `/sync` had already tombstoned it and a fresh
      // snapshot excluded it — three answers to one question.
      isNull(messages.deletedAt),
    ];
    if (!split && unread !== undefined) filters.push(eq(messages.unread, unread));
    if (opts.cursor) {
      // Keyset for `key desc, id desc`: strictly below the cursor tuple.
      filters.push(afterKeyset(ctx.db, decodeMsgCursor(opts.cursor)));
    } else if (opts.before) {
      // The caller's mirror edge, page one only: a windowed client is not re-served what it holds.
      filters.push(afterKeyset(ctx.db, await anchoredPosition(ctx, opts.before, "before")));
    }

    // scoped-by: `filters` above leads with eq(messages.accountId, ctx.accountId)
    const rows = await ctx.db.select({ id: messages.id, key: arrivalKeyOf(ctx.db) }).from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .where(and(...filters))
      .orderBy(...msgOrder(ctx.db))
      .limit(limit + 1);

    const pageRows = rows.slice(0, limit);
    /**
     * One page, one set of round-trips. This was `for (const r of pageRows) await
     * materializeMessage(...)`, and the singular form is a one-element wrapper over the batch: a
     * page cost six sequential queries PER ROW where the batch costs six for the page whatever
     * its size — the shape `materializeMessages` was written to end. On a store that serialises
     * (PGlite is the desktop's) those round-trips are the read's whole latency, so every other
     * request waits behind them. `deleted: "include"` keeps the singular's exact selection: only
     * the round-trips change.
     */
    const page = await materializeMessagesInOrder(
      ctx.db, ctx.accountId, pageRows.map((r) => r.id), { deleted: "include" },
    );
    /* "NEW FOR YOU" FOLDS A RESURFACED CONVERSATION AS THE OHBOX DOES: every member of a thread a
       pin brought back stands in that row, never here too. A page may come back short; the cursor
       stays the SQL row's, so the walk goes on past what the fold held out. */
    const held = view === "new_for_you" ? await heldOutByResurfacedFolds(ctx.db, ctx.accountId, page) : null;
    const items = held === null || held.size === 0 ? page : page.filter((m) => !held.has(m.id));
    const last = pageRows[pageRows.length - 1];
    const nextCursor = rows.length > limit && last ? encodeMsgCursor(last.key, last.id) : null;
    return { items, nextCursor };
  }

  /**
   * ONE KEYSET PAGE OF TRASH — see the block at {@link MessageService.list}'s `trash` arm for
   * what is in this list, what is deliberately not, and why it is ordered by deletion time.
   *
   * A METHOD OF ITS OWN and not an inline arm, because it is the only read here whose row type
   * is wider than `MessageDTO`: a caller that wants `trashedAt`/`restoreTo` typed asks for this
   * directly, and `list` delegates so the route keeps one door.
   */
  async listTrash(ctx: ServiceContext, opts: ListMessagesOptions): Promise<Page<TrashRowDTO>> {
    const limit = clampLimit(opts.limit);
    const rows: TrashWalkRow[] = await this.trashWalkQuery(ctx.db, ctx.accountId, opts.cursor, limit + 1);
    const pageRows = rows.slice(0, limit);
    const last = pageRows[pageRows.length - 1];
    const nextCursor = rows.length > limit && last ? trashCursorOf(last) : null;
    return { items: await this.trashRows(ctx, pageRows), nextCursor };
  }

  /**
   * TRASH'S OWN WORDS, ASKED OF ALL OF IT — the list's field. Its letters are deleted, so no search arm reaches them;
   * the rows are walked in the list's own order (newest deletion first) at most {@link TRASH_FIND_WALK} at a time, each
   * asked what the search's exact tier asks of a letter ({@link SearchService.matchWords}: the same words, parts and
   * characters). A page fills to `limit` or ends where the walk did; its cursor goes on from the last row asked, so a
   * short page with a cursor is not the end.
   */
  async findInTrash(ctx: ServiceContext, finder: SearchService, opts: { q: string; cursor?: string; limit?: number }): Promise<Page<TrashRowDTO>> {
    const limit = clampLimit(opts.limit);
    const walked = await finder.matchWords(ctx, opts.q, async (db, found) => {
      const w = this.trashWalkQuery(db as Db, ctx.accountId, opts.cursor, TRASH_FIND_WALK).as("w");
      // Qualified: inside the search's check `id` alone would name its own letter as well.
      const walkedId = sql`${sql.identifier("w")}.${sql.identifier("id")}`;
      const rows = await (db as Db)
        .select({
          id: w.id, trashedAt: w.trashedAt, micros: w.micros, trashedFrom: w.trashedFrom, mailboxId: w.mailboxId,
          hit: sql<unknown>`${found(walkedId)}`,
        })
        .from(w)
        .orderBy(desc(w.trashedAt), desc(w.id));
      return { rows };
    });
    if (walked === null) return { items: [], nextCursor: null };
    const kept: TrashWalkRow[] = [];
    let at = -1;
    for (const [i, r] of walked.rows.entries()) {
      at = i;
      if (!truthy(r.hit)) continue;
      kept.push(r);
      if (kept.length === limit) break;
    }
    const asked = walked.rows[at];
    const more = at < walked.rows.length - 1 || walked.rows.length === TRASH_FIND_WALK;
    return { items: await this.trashRows(ctx, kept), nextCursor: more && asked ? trashCursorOf(asked) : null };
  }

  /** Trash's letters in its order, from `cursor` on: rows whose desired folder is their own mailbox's Trash path. */
  private trashWalkQuery(db: Db, accountId: string, cursor: string | undefined, limit: number) {
    const filters = [
      eq(messages.accountId, accountId),
      // The row's OWN mailbox's Trash path — see the block above for why this is a join and
      // not a literal. A mailbox with NO Trash folder has `trash_folder` null and the
      // comparison is null, so its rows are absent: correct, since a delete there is refused
      // 422 up front and nothing was ever filed.
      sql`${folderState.desiredFolder} = ${mailboxes.trashFolder}`,
    ];
    const d = dialect(db);
    if (cursor) filters.push(belowClockCursor(d, cursor, accountId, folderState, folderState.updatedAt, folderState.messageId));
    return db
      .select({
        id: messages.id, trashedAt: folderState.updatedAt, micros: d.subMillis(folderState.updatedAt).as("micros"),
        trashedFrom: folderState.trashedFrom, mailboxId: messages.mailboxId,
      })
      .from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
      .where(and(...filters))
      .orderBy(desc(folderState.updatedAt), desc(folderState.messageId))
      .limit(limit);
  }

  /** Trash rows as the list draws them: each letter with when it was deleted and where Restore puts it. */
  private async trashRows(ctx: ServiceContext, pageRows: readonly TrashWalkRow[]): Promise<TrashRowDTO[]> {
    /* `deleted: "include"` — the whole point. Without it every row this predicate found
       materializes null and the list is empty, which is exactly what a suite with no
       tombstoned fixture would call a pass. */
    const dtos = await materializeMessages(
      ctx.db, ctx.accountId, pageRows.map((r) => r.id), { deleted: "include" },
    );
    const restoreTo = await this.restoreTargets(ctx, pageRows);
    const items: TrashRowDTO[] = [];
    for (const r of pageRows) {
      const dto = dtos.get(r.id);
      if (!dto) continue;
      items.push({
        ...dto,
        trashedAt: r.trashedAt.toISOString(),
        restoreTo: restoreTo(r.mailboxId, r.trashedFrom),
      });
    }
    return items;
  }

  /**
   * A FOLDER'S OWN WORDS, ASKED OF THE WHOLE FOLDER — the list's field: the search itself, held to the folder in its
   * own mailbox, newest first. Only letters the words find: where the search would offer its closest words instead,
   * the answer is that nothing in the folder matches. The same gates as the folder's list: an id that names nothing,
   * or folders turned off, answers an empty last page.
   */
  async findInFolder(
    ctx: ServiceContext, finder: SearchService, opts: { folderId?: string; q: string; cursor?: string; limit?: number },
  ): Promise<Page<MessageDTO>> {
    if (typeof opts.folderId !== "string" || opts.folderId === "") {
      throw new ServiceError("validation_failed", 400, "view=folder requires folderId");
    }
    requireUuid(opts.folderId, "folderId");
    if (!(await foldersEnabled(ctx.db, ctx.accountId))) return { items: [], nextCursor: null };
    const uf = await userFolderById(ctx.db, ctx.accountId, opts.folderId);
    if (uf === null) return { items: [], nextCursor: null };
    const page = await finder.search(ctx, {
      q: opts.q, parts: "page", sort: "date_desc", limit: clampLimit(opts.limit),
      filters: { folder: uf.folder, mailboxId: uf.mailboxId },
      ...(opts.cursor ? { cursor: opts.cursor } : {}),
    });
    if (page.tier !== "exact") return { items: [], nextCursor: null };
    return { items: page.items, nextCursor: page.nextCursor };
  }

  /**
   * Where a restore puts this message — the stored origin, resolved, or INBOX. The stored value
   * is never trusted: `trashed_from` is a folder PATH written at the delete, and the folder can
   * be renamed away while the mail sits in Trash — a desired folder the server does not have is a
   * move the reconciler refuses for ever. So the value is CHECKED; the fallback is INBOX, not a
   * refusal. `restoreTo` travels with every item. Live targets: INBOX and the five `ohmail/*`
   * folders, plus a path `mailbox_folders` still carries for THIS mailbox — deliberately NOT the
   * "Use folders" participation filter: that answers "is this folder a surface", this asks "does
   * the server have it". Account-scoped through the `mailboxes` join.
   */
  private async restoreTargets(
    ctx: ServiceContext, rows: readonly { mailboxId: string; trashedFrom: string | null }[],
  ): Promise<(mailboxId: string, trashedFrom: string | null) => string> {
    /* ONE READ FOR A WHOLE PAGE: the distinct mailboxes and folders the rows name, asked together;
       each row is answered from the pairs that came back. Rows needing no lookup ask nothing. */
    const asked = rows.filter((r) => restoreLookup(r.trashedFrom) !== null);
    const live = new Set<string>();
    if (asked.length > 0) {
      const trashMailboxIds = [...new Set(asked.map((r) => r.mailboxId))];
      const trashFolders = [...new Set(asked.map((r) => r.trashedFrom!))];
      const found = await ctx.db.select({ mailboxId: mailboxFolders.mailboxId, folder: mailboxFolders.folder })
        .from(mailboxFolders)
        .innerJoin(mailboxes, eq(mailboxes.id, mailboxFolders.mailboxId))
        .where(and(
          inArray(mailboxFolders.mailboxId, trashMailboxIds),
          inArray(mailboxFolders.folder, trashFolders),
          eq(mailboxes.accountId, ctx.accountId),
        ));
      for (const f of found) live.add(JSON.stringify([f.mailboxId, f.folder]));
    }
    return (mailboxId, trashedFrom) => {
      if (trashedFrom === null || trashedFrom === "") return "INBOX";
      const folder = restoreLookup(trashedFrom);
      // A row trashed before the 0.22 rename says `ohmail/Reads`; it restores to the News pile.
      if (folder === null) return canonicalDestination(trashedFrom);
      return live.has(JSON.stringify([mailboxId, folder])) ? folder : "INBOX";
    };
  }

  /**
   * HISTORY — every living message the account owns, across mailboxes and folders, newest ARRIVAL
   * first, back to the first. No folder join: the page walks the arrival index, keyed by the same
   * `(key, id)` cursor as every view, or started below `before` / at `at`. Junk never reaches the
   * store; Trash rows are tombstoned and stay out. Every row still SHOWS its header time.
   */
  async listAll(ctx: ServiceContext, opts: ListMessagesOptions): Promise<Page<MessageDTO>> {
    const limit = Math.min(HISTORY_PAGE_MAX, clampLimit(opts.limit));
    const filters: SQL[] = [ownedMessages(ctx.accountId)];
    if (opts.cursor?.startsWith("history:")) {
      const start = await this.historyRank(ctx, historyRankCursor(opts.cursor));
      if (!start) return { items: [], nextCursor: null };
      filters.push(atOrAfterKeyset(ctx.db, start));
    } else if (opts.cursor) filters.push(afterKeyset(ctx.db, decodeMsgCursor(opts.cursor)));
    else if (opts.before) filters.push(afterKeyset(ctx.db, await anchoredPosition(ctx, opts.before, "before")));
    else if (opts.at) {
      const at = opts.at;
      filters.push(atOrAfterKeyset(ctx.db, at.id !== undefined
        ? await anchoredPosition(ctx, { date: at.date, id: at.id }, "at")
        : atPositionOf(at)));
    }
    // scoped-by: `filters` leads with ownedMessages(ctx.accountId)
    const rows = await ctx.db.select({ id: messages.id, key: arrivalKeyOf(ctx.db) }).from(messages)
      .where(and(...filters))
      .orderBy(...msgOrder(ctx.db))
      .limit(limit + 1);
    const pageRows = rows.slice(0, limit);
    const items = await materializeMessagesInOrder(
      ctx.db, ctx.accountId, pageRows.map((r) => r.id), { deleted: "include" },
    );
    const last = pageRows[pageRows.length - 1];
    const nextCursor = rows.length > limit && last ? encodeMsgCursor(last.key, last.id) : null;
    return { items, nextCursor };
  }

  private async historyRank(ctx: ServiceContext, rank: HistoryRank): Promise<{ key: Date; id: string } | undefined> {
    if (!Number.isSafeInteger(rank.offset) || rank.offset < 0) {
      throw new ServiceError("validation_failed", 400, "offset must be a non-negative whole number");
    }
    const key = arrivalKeyOf(ctx.db);
    const d = dialect(ctx.db);
    const undated = undatedIn("messages");
    const filters: SQL[] = [];
    if (rank.month === null) {
      filters.push(undated, sql`${key} = ${d.ts(new Date(0))}`);
    } else {
      if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(rank.month)) {
        throw new ServiceError("validation_failed", 400, "History seek needs a calendar month");
      }
      const window = zonedMonth(Number(rank.month.slice(0, 4)), Number(rank.month.slice(5)), rank.zone ?? "UTC");
      filters.push(sql`not ${undated}`, sql`${key} >= ${d.ts(window.start)} and ${key} < ${d.ts(window.end)}`);
    }
    if (rank.before) filters.push(afterKeyset(ctx.db, positionOf(rank.before, "before")));
    const [row] = await ctx.db.select({ id: messages.id, key }).from(messages)
      .where(and(ownedMessages(ctx.accountId), ...filters))
      .orderBy(...msgOrder(ctx.db)).limit(1).offset(rank.offset);
    return row;
  }

  /**
   * THE HISTORY RAIL — one grouped read: every ARRIVAL month's count and its newest message by the
   * arrival key (the jump: `at` on `view=all`, so `first.date` IS the key), the undated tail, and
   * the total. Months are the READER'S (`zone`, UTC when unstated): the grouping runs in UTC, then
   * each zoned month a UTC month's rows can fall in (one either side) is counted over its own
   * instant window, so both stores bucket by the same window arithmetic.
   */
  // `undated`: messages with no date AND no arrival — the key's epoch rows, after every month.
  async timeline(
    ctx: ServiceContext, opts: { zone?: string } = {},
  ): Promise<{ total: number; months: TimelineMonth[]; undated: number; seek: true }> {
    const d = dialect(ctx.db);
    const zone = opts.zone ?? "UTC";
    const instant = datedKey(d, "m");
    const where = ownedMessages(ctx.accountId, "m");
    // scoped-by: ownedMessages pins the account and excludes deleted rows.
    const lockedGroups = await d.lockedMonths(ctx.db, instant, where, zone);
    // The newest row of each month by ONE probe of the History index per month (a month's rows
    // at its newest instant, highest id first) — a second pass over the account doubled the read.
    const groups = lockedGroups ?? await d.exec(ctx.db, sql`
      select g.c, g.d,
        (select n.id from messages n
          where ${ownedMessages(ctx.accountId, "n")} and ${keyOf(d, "n")} = g.d and not ${undatedIn("n")}
          order by n.id desc limit 1) as id
      from (
        select ${d.monthBucket(instant)} as bucket, ${d.castInt(sql`count(*)`)} as c, max(${instant}) as d
        from messages m
        where ${where}
        group by 1
      ) g`);
    let undated = 0;
    const months: TimelineMonth[] = [];
    for (const r of groups) {
      if (r[1] === null || r[1] === undefined) { undated = Number(r[0] ?? 0); continue; }
      const date = instantText(r[1]);
      months.push({ month: r[3] === undefined ? date.slice(0, 7) : String(r[3]),
        count: Number(r[0] ?? 0), first: { date, id: String(r[2]) } });
    }
    if (lockedGroups === null && !UTC_MONTHS.test(zone) && months.length > 0) {
      months.splice(0, months.length, ...await this.zonedMonths(ctx, months, zone));
    }
    months.sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));
    return { total: months.reduce((n, m) => n + m.count, 0) + undated, months, undated, seek: true };
  }

  /**
   * The UTC months' rows, re-counted by the reader's calendar. A row's zoned month is its UTC month
   * or one either side, so those windows cover every dated row once; each is a count and a newest
   * row over the History index, and an empty one is dropped.
   */
  private async zonedMonths(ctx: ServiceContext, utc: readonly TimelineMonth[], zone: string): Promise<TimelineMonth[]> {
    const d = dialect(ctx.db);
    // Consecutive UTC months share their edge windows; keying by the instant each window starts at
    // builds every window once. Insertion order keeps the values list ordered by month.
    const windows = new Map<number, ZonedMonth>();
    for (const m of utc) {
      const [y, mo] = [Number(m.month.slice(0, 4)), Number(m.month.slice(5, 7))];
      for (const k of [-1, 0, 1]) {
        const at = new Date(Date.UTC(y, mo - 1 + k, 1));
        if (windows.has(at.getTime())) continue;
        const w = zonedMonth(at.getUTCFullYear(), at.getUTCMonth() + 1, zone);
        windows.set(at.getTime(), w);
      }
    }
    const values = sql.join([...windows.values()].map((w) => sql`(${d.ts(w.start)}, ${d.ts(w.end)})`), sql`, `);
    // scoped-by: every read pins ownedMessages(ctx.accountId)
    const rows = await d.exec(ctx.db, sql`
      with v(lo, hi) as (values ${values})
      select g.c, g.d,
        (select n.id from messages n
          where ${ownedMessages(ctx.accountId, "n")} and ${keyOf(d, "n")} = g.d and not ${undatedIn("n")}
          order by n.id desc limit 1) as id
      from (
        select
          (select ${d.castInt(sql`count(*)`)} from messages m
            where ${ownedMessages(ctx.accountId, "m")} and ${keyOf(d, "m")} >= v.lo and ${keyOf(d, "m")} < v.hi and not ${undatedIn("m")}) as c,
          (select max(${keyOf(d, "m")}) from messages m
            where ${ownedMessages(ctx.accountId, "m")} and ${keyOf(d, "m")} >= v.lo and ${keyOf(d, "m")} < v.hi and not ${undatedIn("m")}) as d
        from v
      ) g
      where g.c > 0`);
    return rows.map((r) => {
      const date = instantText(r[1]);
      const [y, mo] = zonedMonthOf(new Date(date), zone);
      const month = `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}`;
      return { month, count: Number(r[0] ?? 0), first: { date, id: String(r[2]) } };
    });
  }

  /**
   * Page a user folder by arrival. A sparse folder supplies its member IDs first. A dense
   * folder seeks by the arrival index so it can stop once the page is full.
   */
  private async pageOf(
    ctx: ServiceContext,
    args: { limit: number; cursor?: string; filters: SQL[]; folder: SQL; folderName: string; mailboxId: string },
  ): Promise<Page<MessageDTO>> {
    const filters = [...args.filters];
    if (args.cursor) filters.push(afterKeyset(ctx.db, decodeMsgCursor(args.cursor)));
    const messageWhere = and(...filters)!;
    const d = dialect(ctx.db);
    const key = arrivalKeyOf(ctx.db);
    const limit = args.limit + 1;
    // Equal tuple bounds seek the account and folder together. Independent predicates let the
    // planner price a deployment-wide folder scan and discard another account's rows afterwards.
    const folderKey = sql`(${ctx.accountId}, ${args.folderName})`;
    const folderScope = sql`(${folderState.accountId}, ${folderState.desiredFolder}) between ${folderKey} and ${folderKey}
      and ${folderState.desiredFolder} <> 'INBOX'`;
    // scoped-by: both scopes pin their table to this account. The message scope also pins the mailbox.
    const rows = d.name === "pg"
      ? (await d.exec(ctx.db, sql`
        with folder_ids as materialized (
          select folder_state.message_id from folder_state
          join messages scoped on scoped.id = folder_state.message_id and scoped.account_id = folder_state.account_id
          where ${folderScope}
            and scoped.account_id = ${ctx.accountId} and scoped.mailbox_id = ${args.mailboxId}
            and scoped.deleted_at is null
          order by folder_state.account_id, folder_state.desired_folder, folder_state.message_id limit ${FOLDER_CANDIDATE_LIMIT + 1}
        ), small as (select count(*) <= ${FOLDER_CANDIDATE_LIMIT} as ok from folder_ids)
        select id, key from (
          (select page.id, page.key from folder_ids f
            cross join lateral (
              select messages.id, ${key} as key from messages
              where messages.id = f.message_id and ${messageWhere} offset 0
            ) page
            where (select ok from small)
            order by page.key desc, page.id desc limit ${limit})
          union all
          (select messages.id, ${key} as key from messages
            join folder_state on folder_state.message_id = messages.id
            where not (select ok from small) and ${messageWhere} and ${args.folder}
            order by ${key} desc, messages.id desc limit ${limit})
        ) page order by key desc, id desc
      `)).map(([id, date]) => ({ id: String(id), key: new Date(instantText(date)) }))
      // scoped-by: messageWhere binds the account and mailbox, and folderScope binds the folder account.
      : await ctx.db.select({ id: messages.id, key }).from(messages)
        .innerJoin(folderState, eq(folderState.messageId, messages.id))
        // The folder-only index on SQLite needs the name as a separate equality.
        .where(and(messageWhere, eq(folderState.desiredFolder, args.folderName), folderScope))
        .orderBy(...msgOrder(ctx.db))
        .limit(limit);
    const pageRows = rows.slice(0, args.limit);
    // The batch, for the reason written at `list`'s own page: round-trips constant in the page
    // size, and `deleted: "include"` so only the round-trips change.
    const items = await materializeMessagesInOrder(
      ctx.db, ctx.accountId, pageRows.map((r) => r.id), { deleted: "include" },
    );
    const last = pageRows[pageRows.length - 1];
    const nextCursor = rows.length > args.limit && last ? encodeMsgCursor(last.key, last.id) : null;
    return { items, nextCursor };
  }

  async get(ctx: ServiceContext, id: string): Promise<MessageDTO> {
    // materializeMessage already scopes by accountId → null covers both missing
    // and cross-account (IDOR): indistinguishable, both 404.
    const dto = await materializeMessage(ctx.db, ctx.accountId, id);
    if (!dto) throw new ServiceError("not_found", 404, "message not found");
    return dto;
  }

  async getBody(ctx: ServiceContext, id: string): Promise<MessageBodyDTO> {
    // message_bodies has NO account_id column → we MUST prove ownership through
    // `messages` FIRST, otherwise the body is an IDOR read.
    const [msg] = await ctx.db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.id, id), eq(messages.accountId, ctx.accountId))).limit(1);
    if (!msg) throw new ServiceError("not_found", 404, "message not found");

    // scoped-by: id was proved this account's by the messages read above (message_bodies has no account_id)
    const [body] = await ctx.db.select().from(messageBodies)
      .where(eq(messageBodies.messageId, id)).limit(1);
    // The stored `text` and `html` are the FULL original body — returned as-is, never re-derived
    // and never redacted (a message's own owner always sees their own mail in full). A message with
    // no ingested body yields an empty body.
    const headers = (body?.headers as Record<string, unknown>) ?? {};
    // The unsubscribe posture is DERIVED here, from the raw headers this endpoint already holds,
    // and only the enum + optional https link cross the wire — the raw headers do NOT enter the
    // client mirror. `unsubscribeUrl` is the sender's own https page and rides only the
    // `not_one_click` case (one-click is acted on by the server route, whose POST token never
    // reaches the client).
    const unsubscribe = unsubscribeHeaderState(headers);
    return {
      messageId: id,
      text: body?.text ?? "",
      html: body?.html ?? null,
      headers,
      loadedRemoteContent: body?.loadedRemoteContent ?? false,
      unsubscribe,
      unsubscribeUrl: unsubscribe === "not_one_click" ? httpsUnsubscribeUri(headers) : null,
      // The row's own marker, verbatim (mail 0062/0065): present ONLY when policy emptied the
      // content, so an ordinary empty body stays exactly the wire it was.
      ...withheldOf(body?.withheldReason),
      ...(arrivedDamaged(headers) ? { damaged: true as const } : {}),
    };
  }

  /**
   * The batch text pull — the foundation of the macOS Cloud-local text mirror. Keyset-paginates
   * the account's message bodies by `messages.id` ascending, returning the STORED ROW VERBATIM:
   * `text` and `html` are the full original body written at ingest, so this NEVER re-derives and
   * NEVER rehydrates. Ownership is proven through `messages` — `message_bodies` has no
   * `account_id`, exactly as {@link getBody} handles it — and the query LEFT-JOINs
   * `message_bodies` and joins NOTHING ELSE: no headers, no attachment bytes, no other table.
   * That absence IS the no-rehydrate guarantee.
   */
  async getBodies(ctx: ServiceContext, opts: GetBodiesOptions): Promise<Page<MessageBodyBatchItem>> {
    if (opts.ids !== undefined) {
      return this.getBodiesByIds(ctx, opts.ids, opts.preload ? BODY_PRELOAD_IDS_MAX : BODIES_IDS_MAX);
    }
    const limit = clampPageLimit(opts.limit, BODIES_DEFAULT_LIMIT, BODIES_MAX_LIMIT);

    const filters = [eq(messages.accountId, ctx.accountId)];
    if (opts.after) {
      const after = decodeListCursor(opts.after);
      // The cursor is a message id; a malformed one would reach Postgres and raise 22P02 — a 500
      // for a plainly bad request. Reject it as a 400 first, the same guard `markSeen` applies.
      if (!UUID_RE.test(after)) throw new ServiceError("validation_failed", 400, "invalid cursor");
      filters.push(gt(messages.id, after));
    }

    return sizedThenFetch(ctx, {
      window: (tx) => tx.select({ messageId: messages.id, bytes: BODY_BYTES }).from(messages)
        .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
        .where(and(...filters))
        .orderBy(asc(messages.id))
        // `limit + 1`: the extra row is how a further page is detected without a second query.
        .limit(limit + 1),
      take: limit,
      fetch: (tx, underBudget) => tx.select({
        messageId: messages.id,
        text: messageBodies.text,
        html: messageBodies.html,
        loadedRemoteContent: messageBodies.loadedRemoteContent,
        withheldReason: messageBodies.withheldReason,
        damaged: sql<unknown>`${dialect(tx).jsonGet(messageBodies.headers, DAMAGED)} is not null`,
      }).from(messages)
        .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
        .where(and(eq(messages.accountId, ctx.accountId), inArray(messages.id, underBudget)))
        .orderBy(asc(messages.id))
        .limit(underBudget.length),
      // The marker rides the MIRROR mode deliberately: without it a withheld body mirrors as
      // an empty complete one, the gap query never re-asks, and the desktop tells the same
      // lie the web used to. A fact about the stored row, not a rehydrate.
      item: (r) => ({
        messageId: r.messageId,
        text: r.text ?? "",
        html: r.html ?? null,
        loadedRemoteContent: r.loadedRemoteContent ?? false,
        ...withheldOf(r.withheldReason),
        ...(truthy(r.damaged) ? { damaged: true as const } : {}),
      }),
      // A next page exists iff a CANDIDATE row sits beyond the last one included — either the
      // `limit + 1` sentinel, or a row the byte budget stopped short of.
      //
      // The cursor comes from the last CANDIDATE, never from the last ITEM. They are the same id
      // whenever pass 2 answered in full, and they differ in the one case that matters: a row
      // deleted between the passes makes `items` shorter, and if the deleted row was the ONLY
      // one taken then `items` is empty — so an item-derived cursor would be `null` and the
      // client's body walk would stop while candidates remained. (Round 1 of the review found
      // this; `limit=1` reaches it with one deletion.)
      cursor: (taken, candidates) => taken.length < candidates.length
        ? encodeListCursor(taken[taken.length - 1]!)
        : null,
    });
  }

  /**
   * `GET /messages/bodies?ids=…` — the named-ids mode, the thread open. A foreign id is simply
   * ABSENT: `PATCH /messages` rejects the whole request on one (a partial batch write is
   * unrepresentable), but this is a READ, and a 404 for "you do not own this" would be an
   * existence oracle — absent distinguishes nothing: unknown, foreign and deleted are one
   * outcome. This mode joins the HEADERS, which the keyset mode must not: that mode's
   * join-nothing absence IS its no-rehydrate guarantee; this feeds a READER and owes the
   * unsubscribe posture `getBody` derives — raw headers never cross the wire. No cursor: a
   * truncated answer is simply a short one; `nextCursor` is `null` always.
   */
  private async getBodiesByIds(
    ctx: ServiceContext,
    ids: string[],
    maxIds: number,
  ): Promise<Page<MessageBodyBatchItem>> {
    if (ids.length === 0) return { items: [], nextCursor: null };
    if (ids.length > maxIds) {
      throw new ServiceError(
        "validation_failed", 400, `at most ${maxIds} ids may be requested at once`,
      );
    }
    // A malformed id would reach Postgres and raise 22P02 — a 500 for a plainly bad request. The
    // same guard the cursor gets above, and it leaks nothing: whether a string is a uuid is
    // decidable without the database.
    for (const id of ids) {
      if (typeof id !== "string" || !UUID_RE.test(id)) {
        throw new ServiceError("validation_failed", 400, "invalid message id");
      }
    }

    // The same size-then-fetch under one snapshot the keyset mode uses — a twenty-message thread
    // of newsletters is real, so this mode needs the byte-aware selection as much as that one
    // does. It differs in two places only: the whole window is eligible (there is no has-more
    // sentinel to hold back), and there is no cursor to offer for the remainder, so a truncated
    // answer is simply a short one and the client asks per message for what is missing.
    return sizedThenFetch(ctx, {
      window: (tx) => tx.select({ messageId: messages.id, bytes: BODY_BYTES }).from(messages)
        .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
        .where(and(eq(messages.accountId, ctx.accountId), inArray(messages.id, ids)))
        .orderBy(asc(messages.id))
        .limit(maxIds),
      take: null,
      // PASS 2 joins the HEADERS, which the keyset mode must not. The budget covers `text` +
      // `html`; the `headers` bag rides this mode only, is bounded by at most `maxIds` rows,
      // and is the input to the derived posture below rather than something that crosses the wire.
      fetch: (tx, underBudget) => tx.select({
        messageId: messages.id,
        text: messageBodies.text,
        html: messageBodies.html,
        headers: messageBodies.headers,
        loadedRemoteContent: messageBodies.loadedRemoteContent,
        withheldReason: messageBodies.withheldReason,
      }).from(messages)
        .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
        .where(and(eq(messages.accountId, ctx.accountId), inArray(messages.id, underBudget)))
        .orderBy(asc(messages.id))
        .limit(underBudget.length),
      item: (r) => {
        const headers = (r.headers as Record<string, unknown>) ?? {};
        const unsubscribe = unsubscribeHeaderState(headers);
        return {
          messageId: r.messageId,
          text: r.text ?? "",
          html: r.html ?? null,
          loadedRemoteContent: r.loadedRemoteContent ?? false,
          unsubscribe,
          unsubscribeUrl: unsubscribe === "not_one_click" ? httpsUnsubscribeUri(headers) : null,
          ...withheldOf(r.withheldReason),
          ...(arrivedDamaged(headers) ? { damaged: true as const } : {}),
        };
      },
      cursor: () => null,
    });
  }

  async patch(ctx: ServiceContext, id: string, body: MessagePatchBody): Promise<PatchResult> {
    const folder = body.folder !== undefined ? this.validFolder(body.folder) : undefined;
    if (body.unread !== undefined && typeof body.unread !== "boolean") {
      throw new ServiceError("validation_failed", 400, "unread must be a boolean");
    }
    const glance = this.validVia(body.via);
    let pending: PendingRequest | undefined;

    /* WHICH MAILBOX NOW OWES A MOVE — captured inside the transaction and rung AFTER it commits.
       `null` when this request wrote no desired folder. */
    let filed: string | null = null;
    /* …OR A `\Seen` PUSH. A read intent is work too: without a ring it waited for the mailbox's
       next turn, up to a whole pass (a web read reached the server 3 min later, 2026-10-09). */
    let seenOwed: string | null = null;
    /* ONE LOCK ORDER WITH THE MOVE AND THE APPROVAL: fenced at the top, the message's rows, then the
       change-log counter. Both halves' changes are recorded after the rows, so a patch never holds
       the counter while it waits for a `folder_state` row another writer holds. */
    /* THE PRESS'S FLOOR, per half: a half whose field was decided after the press is dropped, and
       a request whose every half is stale answers `409 stale_press`. Read before any write. */
    const floor = ctx.pressFloor ?? null;
    const aged = floor !== null && ctx.pressAged === true;
    let withdrewConsent = false;
    const seq = await withAccountTx(ctx, async (tx) => {
      const [msg] = await tx.select({
        deletedAt: messages.deletedAt, trash: mailboxes.trashFolder, desired: folderState.desiredFolder, trashedFrom: folderState.trashedFrom,
        id: messages.id, unread: messages.unread, nativeLocator: messages.nativeLocator,
        // Which mailbox this message is in, and the name BOTH installs have for the message —
        // the `folder` half below asks about the right row and, on a mailbox this install only
        // reads, names the message in the request. Mail 0083 added the mailbox id to `move`'s and
        // `delete`'s own selects for the same reason.
        mailboxId: messages.mailboxId, dedupKey: messages.dedupKey,
      }).from(messages)
        .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
        .leftJoin(folderState, eq(folderState.messageId, messages.id))
        .where(and(eq(messages.id, id), eq(messages.accountId, ctx.accountId))).limit(1);
      if (!msg) throw new ServiceError("not_found", 404, "message not found");

      let last: bigint | null = null;
      let read = false;
      /** The read's instant, when this request read the message: the place a spent pin takes. */
      let readAt: Date | null = null;
      let movedFrom: string | null = null;
      const staleRead = aged && body.unread !== undefined
        && (await readDecidedAfter(bridgeTx(tx), [id], floor!)).has(id);
      let staleFolder = folder !== undefined && (msg.deletedAt !== null || hasTrashOrigin(msg.trash, msg));

      if (body.unread !== undefined && !staleRead) {
        // ONE instant for this decision, read once. The reading stamp, the row's `updated_at`
        // and the `\Seen` intent are one event; three `ctx.now()` calls made them three times
        // that disagree whenever the calls cross a millisecond, and a client then reads a row
        // whose `updatedAt` is later than the reading that caused it. `screener-apply.ts` has
        // always written the three from one `now`.
        const at = ctx.now();
        await tx.update(messages).set({
          unread: body.unread,
          // WHEN reading happened, stamped by the statement that decides THAT it happened.
          // Marking unread clears it: the message has no reading to be ordered by any more, and
          // leaving the old instant behind would file a message the user deliberately put back
          // into "Earlier" as recently finished with. See `messages.lastReadAt`.
          lastReadAt: body.unread ? null : at,
          updatedAt: at,
          // An unread clears the open read; this route never stamps one (it has no hold fact).
          ...(body.unread ? { openReadAt: null } : {}),
        }).where(and(eq(messages.id, id), eq(messages.accountId, ctx.accountId)));
        // The read model AND the intent, in the same transaction. Writing only `messages.unread`
        // was the original bug: the flag never reached the mailbox, so it survived nothing.
        await upsertDesiredSeen(bridgeTx(tx), id, !msg.unread, !body.unread, at, decisionInstant(floor, at));
        read = true;
        readAt = body.unread ? null : at;
        seenOwed = msg.mailboxId;
      }

      if (folder !== undefined && !staleFolder) {
        /**
         * This is the move door under another name, and it was not gated (mail 0094). `move` and
         * this branch write the SAME row the SAME way, and the reconciler turns either into a
         * physical IMAP move — mail 0083 gated `move` and `delete` and missed this one, so a
         * reader could re-file mail by spelling the request differently: a false state now, and a
         * QUEUE of moves that fires on promotion. The census could not see it (it asks whether a
         * FILE calls the refusal, and this file does at the other doors); it now pins call sites
         * per file. The `unread` half is NOT inside this branch: `\Seen` is the reader's one
         * legitimate IMAP write.
         */
        const route = await routeMailboxWrite(
          bridgeTx(tx), ctx.accountId, msg.mailboxId, "message.move",
        );
        if (route.route === "request") {
          pending = await writeReaderRequest(bridgeTx(tx), ctx, {
            mailboxId: msg.mailboxId,
            kind: "message.move",
            // The press instant rides in the payload (see `requestMove`), never as the record's stamp.
            payload: {
              dedupKey: msg.dedupKey, destination: moveDestinationWord(folder),
              ...(floor !== null ? { pressedAt: floor.toISOString() } : {}),
            },
            holder: route.holder,
          });
        } else {
          // The locked re-check, on `move`'s argument exactly — the routing read above takes no
          // lock, so a demotion can commit between the two.
          await assertOrganizerRole(bridgeTx(tx), dialect(ctx.db), ctx.accountId, msg.mailboxId, { requireOrganizerFolders: true });
          staleFolder = aged && await placementDecidedAfter(bridgeTx(tx), id, floor!);
        }
        const at = route.route !== "request" && !staleFolder ? await this.placement(tx, id, msg.nativeLocator, true) : null;
        if (at && hasTrashOrigin(msg.trash, at)) staleFolder = true;
        if (at && !staleFolder) {
          const { observed, desired } = at;
          const written = await this.upsertDesired(
            tx, id, observed, folder, ctx.now(), null, decisionInstant(floor, ctx.now()), msg.trash,
          );
          staleFolder = !written;
          if (written) {
            movedFrom = desired ?? observed;
            withdrewConsent = movedFrom === "INBOX" && folder !== "INBOX";
            filed = msg.mailboxId;
          }
        }
      }
      // Every half this request asked for was decided after its press: nothing was written.
      if ((body.unread === undefined || staleRead) && (folder === undefined || staleFolder)
          && (staleRead || staleFolder)) {
        return this.stalePress(tx, ctx, id);
      }

      // The counter, after every row this patch writes (the read first, then the move, as before).
      if (read) {
        last = await recordChange(tx, {
          accountId: ctx.accountId, entityType: "message", entityId: id, op: "update", meta: null,
        });
      }
      if (folder !== undefined && movedFrom !== null) {
        last = await recordChange(tx, {
          accountId: ctx.accountId, entityType: "message", entityId: id, op: "move",
          meta: { from: movedFrom, to: folder },
        });
      }

      // A DELIBERATE read — or a re-file — spends the resurface. The batch route has always
      // cleared it; this route marking the same message read through a different verb must not
      // leave the pin standing, or which client a user reads in decides whether their Ohbox stays
      // pinned. A GLANCE (`via: "glance"`) marks read WITHOUT spending: the read sticks, and the
      // pin is answered by dealing with the row. Re-filing is dealing with it, so `folder` spends
      // regardless — and only when it actually re-filed: a QUEUED re-file has moved nothing here,
      // so spending the pin would be a local write about a move that has not happened, leaving
      // the row unpinned if the organizer refuses. `move`'s request path spends nothing for the
      // same reason.
      if ((body.unread === false && !glance && !staleRead)
          || (folder !== undefined && pending === undefined && !staleFolder)) {
        // Only the read half places the row: a re-file takes it out of the Ohbox altogether.
        const placeAt = body.unread === false && !glance && !staleRead && folder === undefined ? readAt : null;
        const spent = await this.spendResurface(tx, ctx, [id], placeAt);
        if (spent !== null) last = spent;
      }

      return last;
    });
    /* THE DOORBELL, AFTER THE COMMIT. See {@link MessageService.ringFiledMailbox}: inside the
       transaction this deadlocked against every other writer of the mailbox row — measured on
       real Postgres as `40P01`, with a 500 to one of two concurrent decisions. */
    if (withdrewConsent) await undoWithdrawnThreadAdmissions(bridgeTx(ctx.db), ctx.accountId, { messageId: id });
    const owed = filed ?? seenOwed;
    if (owed !== null) await this.ringFiledMailbox(ctx, owed);

    const dto = await materializeMessage(ctx.db, ctx.accountId, id);
    if (!dto) throw new ServiceError("internal", 500, "message vanished after write");
    return {
      dto, seq: seq === null ? null : Number(seq),
      ...(pending === undefined ? {} : { pending }),
    };
  }

  /**
   * `PATCH /messages { ids, unread }` — ONE read-state decision over up to {@link
   * MARK_SEEN_MAX_IDS} messages; the single PATCH could not express a selection, so a lost
   * network left half of one flipped. Four load-bearing properties: ONE transaction (a partial
   * batch is unrepresentable); account scoping is a REJECTION — one foreign id fails the whole
   * request with 404, since skipping would let a probe learn from the response length which ids
   * exist elsewhere; one change row PER MESSAGE (the delta feed is per-entity), written with the
   * update and the read intent in three statements for the whole request, in the order sent;
   * `flag_state` desired-state only, NO IMAP — `reconcileFlags` applies `\Seen` at the mailbox's
   * next turn, brought forward by the filing doorbell rung once per mailbox after the commit. */
  async markSeen(ctx: ServiceContext, body: MarkSeenBody): Promise<MarkSeenResult> {
    if (typeof body.unread !== "boolean") {
      throw new ServiceError("validation_failed", 400, "unread must be a boolean");
    }
    if (!Array.isArray(body.ids) || body.ids.length === 0) {
      throw new ServiceError("validation_failed", 400, "ids must be a non-empty array of message ids");
    }
    if (body.ids.length > MARK_SEEN_MAX_IDS) {
      throw new ServiceError(
        "payload_too_large", 413,
        `ids must contain at most ${MARK_SEEN_MAX_IDS} message ids`,
      );
    }
    for (const id of body.ids) {
      if (typeof id !== "string" || !UUID_RE.test(id)) {
        throw new ServiceError("validation_failed", 400, "ids must be message ids");
      }
    }
    const unread = body.unread;
    const glance = this.validVia(body.via);
    /* The mailboxes whose `\Seen` intents this request wrote, rung ONCE each after the commit — a
       whole selection in one mailbox is one ring, and the doorbell's own 5 s floor absorbs a run. */
    const seenOwed = new Set<string>();
    if (body.openRead !== undefined && typeof body.openRead !== "boolean") {
      throw new ServiceError("validation_failed", 400, "openRead must be a boolean");
    }
    if (body.openRead === true && unread) {
      throw new ServiceError("validation_failed", 400, "openRead is a read; it cannot mark unread");
    }
    const openRead = body.openRead === true;
    const restore = this.validRestore(body.restoreOpenReadAt);
    if (restore !== null && unread) {
      throw new ServiceError("validation_failed", 400, "restoreOpenReadAt is a read; it cannot mark unread");
    }
    if (restore !== null && openRead) {
      throw new ServiceError("validation_failed", 400, "an Undo's read places nothing anew: openRead is refused beside restoreOpenReadAt");
    }
    // De-duplicated but ORDER-PRESERVING: the same id twice is one update and one change, and
    // the caller's order is the order the deltas land in.
    const ids = [...new Set(body.ids as string[])];

    const floor = ctx.pressFloor ?? null;
    const aged = floor !== null && ctx.pressAged === true;
    const seq = await asTx(ctx).transaction(async (tx) => {
      const owned = await tx.select({
        id: messages.id, unread: messages.unread, threadId: messages.threadId, triage: messageStates.state,
        mailboxId: messages.mailboxId,
      })
        .from(messages)
        .leftJoin(messageStates, eq(messageStates.messageId, messages.id))
        .where(and(inArray(messages.id, ids), eq(messages.accountId, ctx.accountId)));
      // The scoping predicate above is the whole of account scoping here. If the count does not match, at
      // least one id is missing or belongs to someone else — throw, and the transaction takes
      // every other write with it.
      if (owned.length !== ids.length) {
        throw new ServiceError("not_found", 404, "message not found");
      }
      const observedById = new Map(owned.map((m) => [m.id, !m.unread]));
      /* PER ID: an id whose read state was decided after this press keeps it; the rest apply. A
         batch with no id left is the stale press itself, refused before any write. */
      const stale = !aged ? new Set<string>() : await readDecidedAfter(tx, ids, floor!);
      const live = ids.filter((id) => !stale.has(id));
      for (const r of owned) if (!stale.has(r.id)) seenOwed.add(r.mailboxId);
      if (live.length === 0) {
        const current = await materializeMessagesInOrder(asDb(tx), ctx.accountId, ids, { deleted: "include" });
        throw new ServiceError("stale_press", 409, "a newer read decision about these messages stands", { current }, false);
      }

      let last: bigint | null = null;
      // ONE instant for the whole batch, read once HERE rather than per row inside the loop. A
      // selection marked read in a single gesture is one reading event, so its members must not
      // spread themselves across the order by however long the transaction took: they tie, and
      // the sort's own id tiebreak keeps them in a stable order among themselves.
      // `updatedAt` and the `\Seen` intent are that same event and take that same instant; while
      // they were minted per row, one gesture stamped its rows however far apart they landed.
      const at = ctx.now();
      const readAt = unread ? null : at;
      // THREE STATEMENTS FOR THE WHOLE BATCH, whatever its size (one more for an open read): the
      // message rows, their `\Seen` intents, then the account's seq row, taken last and held to
      // commit. One change per message still, allocated in one block in the caller's order.
      await tx.update(messages).set({ unread, lastReadAt: readAt, updatedAt: at, ...(unread ? { openReadAt: null } : {}) })
        .where(and(inArray(messages.id, live), eq(messages.accountId, ctx.accountId)));
      // THE OPEN READ: the rows that WERE unread, one conversation only, at this same instant. A
      // row already read is never restamped (a re-execution stamps nothing), and a parked or pinned
      // member is not in Earlier, so it is never stamped. Over several conversations nothing is placed.
      // Only an id whose read landed here: one a newer read decision kept is neither read nor stamped.
      const wasUnread = owned
        .filter((r) => r.unread && !stale.has(r.id) && (r.triage == null || r.triage === "none")).map((r) => r.id);
      const oneConversation = new Set(owned.map((r) => r.threadId ?? `msg:${r.id}`)).size === 1;
      if (!unread && openRead && oneConversation && wasUnread.length > 0) {
        // Asked AT THE STATEMENT, not from the select above: a park committed in between leaves the row unstamped.
        await tx.update(messages).set({ openReadAt: at })
          .where(and(
            inArray(messages.id, wasUnread), eq(messages.accountId, ctx.accountId),
            notExists(tx.select({ id: messageStates.id }).from(messageStates)
              .where(and(
                eq(messageStates.messageId, messages.id), eq(messageStates.accountId, ctx.accountId),
                ne(messageStates.state, "none"),
              ))),
          ));
      }
      // AN UNDO PUTS BACK EACH ROW'S OPEN READ, in one statement whatever the count: the stamp's
      // scopes plus `is null` (a newer open read wins), never after this read's instant.
      const restoredIds = restore === null ? [] : live.filter((id) => restore.has(id));
      if (!unread && restoredIds.length > 0) {
        const d = dialect(ctx.db);
        const arms = restoredIds.map((id) => sql`when ${d.castUuid(id)} then ${d.ts(new Date(Math.min(restore!.get(id)!, at.getTime())))}`);
        const restoredAt = sql`(case ${messages.id} ${sql.join(arms, sql` `)} end)`;
        await tx.update(messages).set({ openReadAt: restoredAt })
          .where(and(
            inArray(messages.id, restoredIds), eq(messages.accountId, ctx.accountId),
            eq(messages.unread, false), isNull(messages.openReadAt),
            notExists(tx.select({ id: messageStates.id }).from(messageStates)
              .where(and(
                eq(messageStates.messageId, messages.id), eq(messageStates.accountId, ctx.accountId),
                ne(messageStates.state, "none"),
              ))),
          ));
      }
      await upsertDesiredSeenMany(
        tx, live.map((id) => ({ id, observedSeen: observedById.get(id) ?? false })), !unread, at,
        decisionInstant(floor, at),
      );
      const seqs = await recordChanges(tx, live.map((id): ChangeInput => ({
        accountId: ctx.accountId, entityType: "message", entityId: id, op: "update", meta: null,
      })));
      last = seqs[seqs.length - 1] ?? null;

      // A DELIBERATE read spends the resurface — see `spendResurface`. Only when marking read
      // (`unread === false`), and never for a GLANCE (`via: "glance"` — the Ohbox dwell commit):
      // the glance's read lands like any other (owner ruling 2026-08-26), but the pin is
      // answered by dealing with the row, and nobody pressed anything to get here. Marking
      // unread must not touch triage either way. An Undo's read is not dealing with the row either.
      if (!unread && !glance && restore === null) {
        const spent = await this.spendResurface(tx, ctx, live, at);
        if (spent !== null) last = spent;
      }
      return last;
    });

    for (const mailboxId of seenOwed) await this.ringFiledMailbox(ctx, mailboxId);

    // The batch: this route accepts up to 200 ids, and the singular form made that 200 x 6
    // statements awaited one after another. `deleted: "include"` is the receipt reader's rule —
    // these are rows the transaction above just wrote.
    const items = await materializeMessagesInOrder(
      ctx.db, ctx.accountId, ids, { deleted: "include" },
    );
    return { items, seq: seq === null ? null : Number(seq) };
  }

  async move(
    ctx: ServiceContext, id: string, body: MoveBody,
    /** `putBackAutoFiling` — the Screener's automatic filing undone (mail 0138), in this transaction. */
    opts: {
      idempotency?: MoveIdempotency | null;
      putBackAutoFiling?: boolean;
      /** A caller composing this move in a larger transaction rings these after its commit. */
      wakeAfter?: Set<string>;
    } = {},
  ): Promise<MoveResult | MoveRequestResult> {
    const target = this.moveTarget(body);
    const from = body.from === undefined ? null : this.validFolder(body.from);

    /* WHICH MAILBOX NOW OWES A MOVE — captured inside the transaction and rung AFTER it commits.
       `null` when this request wrote no desired folder, so the organizer is not woken for work
       that does not exist. */
    let filed: string | null = null;
    /** The route this move's override demoted: switched off after the commit, never inside it. */
    let owedDemotion: string | null = null;
    let withdrewConsent = false;
    const floor = ctx.pressFloor ?? null;
    const aged = floor !== null && ctx.pressAged === true;
    // Fenced at the top, as every writer under a sender's key opens.
    const answer = await withAccountTx(ctx, async (tx) => {
      const [msg] = await tx.select({
        deletedAt: messages.deletedAt, trash: mailboxes.trashFolder, desired: folderState.desiredFolder, trashedFrom: folderState.trashedFrom,
        id: messages.id, nativeLocator: messages.nativeLocator,
        // The sender the route keyed on, for the override below. Read HERE rather than in a
        // second statement: this select already loads the row the move is about.
        fromAddress: messages.fromAddress,
        // Mail 0083 — which mailbox this message is in, so the role is asked about the right row.
        mailboxId: messages.mailboxId,
        // Mail 0094 — the name BOTH installs have for this message. A request travels between two
        // stores with different primary keys, so the record names the message by its dedup key.
        dedupKey: messages.dedupKey,
      }).from(messages)
        .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
        .leftJoin(folderState, eq(folderState.messageId, messages.id))
        .where(and(eq(messages.id, id), eq(messages.accountId, ctx.accountId))).limit(1);
      if (!msg) throw new ServiceError("not_found", 404, "message not found");
      if (msg.deletedAt !== null || hasTrashOrigin(msg.trash, msg)) return this.stalePress(tx, ctx, id);
      /* A CONDITIONAL MOVE (a Screener card's, by id) applies only while the letter is still where
         the card counted it: a person's placement since then stands, here or in another mail app. */
      if (from !== null) {
        const at = await this.placement(tx, id, msg.nativeLocator);
        if ((at.desired ?? at.observed) !== from) return this.stalePress(tx, ctx, id);
      }
      /**
       * A reader moves nothing here — it ASKS (mail 0083, then 0094). This door writes
       * `desired_folder` with `last_set_by='us'`, and the reconciler turns that into a physical
       * IMAP move — on a mailbox another install organizes, two organizers moving one person's
       * mail, reached through a button. Mail 0083 refused outright; 0094 keeps the refusal of the
       * LOCAL WRITE — nothing below this branch runs for a reader — and replaces the dead end
       * with a request the holder applies. No `folder_state` row is written here, so a later
       * promotion inherits no queue of moves. The skip stops a reader EXECUTING an intent; this
       * stops one being RECORDED.
       */
      /* A person's own folder travels as a kind of its own, so the holder is asked for the word that
         kind needs (`folder_moves`): a holder without it refuses at this door, and nothing is queued. */
      const route = await routeMailboxWrite(
        bridgeTx(tx), ctx.accountId, msg.mailboxId, "place" in target ? "message.move" : "message.file",
      );
      if (route.route === "request") {
        return this.requestMove(tx, ctx, {
          messageId: id, mailboxId: msg.mailboxId, dedupKey: msg.dedupKey, holder: route.holder,
          destination: "place" in target
            ? { word: moveDestinationWord(target.place), ...(body.pressRule === true ? { pressRule: true as const } : {}) }
            // Checked against THIS store's list first; the organizer checks its own again.
            : { folder: await this.folderDestination(tx, ctx, msg.mailboxId, target.name) },
        }, opts);
      }
      /* THE LOCKED RE-CHECK, AND IT IS NOT REDUNDANT WITH THE BRANCH ABOVE.
       * `routeMailboxWrite` is a PLAIN read — right for choosing a branch, and not evidence about
       * a write that has not started. Under READ COMMITTED the worker's lease gate can commit a
       * demotion between the two, so the share lock is what actually stands between this write and
       * a reader crossing the door. See `assertOrganizerRole`'s own header for the interleaving. */
      await assertOrganizerRole(bridgeTx(tx), dialect(ctx.db), ctx.accountId, msg.mailboxId, { requireOrganizerFolders: true });
      // THE STALE PRESS, before any write: a placement decided after this press stands.
      if (aged && await placementDecidedAfter(bridgeTx(tx), id, floor!)) return this.stalePress(tx, ctx, id);
      /* A person's own folder, found under the share lock a folder command's enqueue takes FOR
         UPDATE: no command on it can commit between this answer and the write below. */
      const folder: string = "place" in target
        ? target.place : await this.folderDestination(tx, ctx, msg.mailboxId, target.name);

      // Write DESIRED state only. observedFolder is the worker's truth — read
      // and PRESERVE it (never overwrite on conflict); the worker flips it when the
      // physical IMAP move lands. NO adapter, NO IMAP here.
      const at = await this.placement(tx, id, msg.nativeLocator, true);
      // Delete may have committed while we waited for this row. Only Restore can take it out of Trash.
      if (hasTrashOrigin(msg.trash, at)) return this.stalePress(tx, ctx, id);
      const { observed, desired } = at;
      if (from !== null && (desired ?? observed) !== from) return this.stalePress(tx, ctx, id);
      withdrewConsent = (desired ?? observed) === "INBOX" && folder !== "INBOX";
      filed = msg.mailboxId;
      // `null` — see the `patch` arm above and `upsertDesired`'s parameter block: a move CLEARS
      // the delete origin, which is what makes a second delete from a new folder honest.
      // A rule press's own letter is filed the way the walk files the rest: no decision of its own.
      const written = await this.upsertDesired(
        tx, id, observed, folder, ctx.now(), null, body.pressRule === true ? "rule" : decisionInstant(floor, ctx.now()), msg.trash,
      );
      if (!written) return this.stalePress(tx, ctx, id);
      // The auto-apply pass's sixth exclusion: a message put back is never filed automatically again.
      if (opts.putBackAutoFiling === true) {
        // scoped-by: the message row was read above under eq(messages.accountId, ctx.accountId)
        await tx.update(folderState).set({ autoFilingUndoneAt: ctx.now() }).where(eq(folderState.messageId, id));
      }
      if (folder === "ohmail/Screener" && (opts.putBackAutoFiling || desired === "ohmail/Quarantine")) {
        await refreshReturnedAdvice(tx, ctx.accountId, msg.fromAddress);
      }
      let seqBig = await recordChange(tx, {
        accountId: ctx.accountId, entityType: "message", entityId: id, op: "move",
        // An Undo can change placement before the physical move reaches the mailbox.
        meta: { from: desired ?? observed, to: folder },
      });
      /* ── THE MOVE MADE IN OHMAIL FEEDS THE ROUTE THAT FILED IT ────────────────────────────
       * The commonest way a person corrects a rule is this press, and it used to teach the
       * rule nothing: only the move observed from another mail client reached the predicate.
       * Same function, same operands, same window as the ingest's adopt arm — read
       * `@trafficflow/db#recordMoveOverride`. The route contradicted is the DESIRED folder,
       * never the observed one: a message the organizer filed and the server has not moved yet
       * sits in the arrival folder, and asking about that folder asks about nothing. `null`
       * desired means nothing ever filed it, and a person's first placement contradicts no
       * route. A demotion it owes runs after the commit, through the one door that records the
       * rule's delta: this transaction writes no `rules` row and ends at the graduation's.
       * A press that also writes the sender's rule (`pressRule`) rewrites the route itself, so its
       * move is not counted against it: that count switched the rule off under the PATCH. */
      const override = desired === null || desired === folder || body.pressRule === true ? null : await recordRouteOverride(
        bridgeTx(tx), ctx.accountId, {
          ...senderPatternFromAddress(msg.fromAddress),
          filedTo: desired, previous: at.previous,
          triggeringActionId: routeOverrideActionId(id, String(seqBig)),
        },
      );
      if (override?.demoted) owedDemotion = override.patternKey;
      if (desired && desired !== folder && body.pressRule !== true && !opts.putBackAutoFiling) {
        await reviseScreenerMessage(bridgeTx(tx), { accountId: ctx.accountId, mailboxId: msg.mailboxId }, id, ctx.now(),
          folder === "ohmail/Screener" ? undefined : { previous: desired, chosen: folder, actionId: String(seqBig) });
      }
      // Re-filing spends the resurface (see `spendResurface`) — BEFORE the materialize below,
      // so the DTO this route answers (and stores for idempotent replay) already says `none`.
      const spent = await this.spendResurface(tx, ctx, [id]);
      if (spent !== null) seqBig = spent;
      const seq = Number(seqBig);

      const dto = await materializeMessage(asDb(tx), ctx.accountId, id);
      if (!dto) throw new ServiceError("internal", 500, "message vanished after write");

      // Store the verbatim response IN this tx so a commit-then-crash retry
      // replays the same 200 + seq (never re-executing the move). Copied from
      // PushService — services can't import packages/api, so we insert directly.
      if (opts.idempotency) {
        const claimed = await claimIdempotencyKey(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: 200,
          responseJson: dto,
          seq: seq,
          now: ctx.now(),
        });
        // A LOST claim = a concurrent same-key request committed first. Throwing rolls THIS
        // transaction back (effect included) and the caller replays the winner's response.
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }

      return { dto, seq };
    });

    if (withdrewConsent) await undoWithdrawnThreadAdmissions(bridgeTx(ctx.db), ctx.accountId, { messageId: id });
    // The owed switch-off, after the commit: a person's pause meeting it queues, never deadlocks.
    if (owedDemotion !== null) await this.switchOffOwedRoute(ctx, owedDemotion);

    /* THE DOORBELL, AFTER THE COMMIT. See {@link MessageService.ringFiledMailbox}: inside the
       transaction this deadlocked against every other writer of the mailbox row — measured on
       real Postgres as `40P01`, with a 500 to one of two concurrent decisions. */
    if (filed !== null) {
      if (opts.wakeAfter) opts.wakeAfter.add(filed);
      else await this.ringFiledMailbox(ctx, filed);
    }

    return answer;
  }

  /**
   * DELETE — the message rides to the provider's native `\Trash` and leaves the living views.
   * NEVER an expunge, and refused when Trash does not exist: the physical move is desired state
   * drained by the worker, and a mailbox with NO discovered trash path gets a 422
   * `no_trash_folder` UP FRONT — the alternatives are the destructive write the product forbids,
   * or the mirror lying. The mirror side is one `delete` change: `deleted_at` stamps the row
   * (kept — it is the message's identity), and a restore in the user's own client re-appears
   * through the adopt path. A message with NO server copy is tombstoned without a folder_state
   * write: a pending move at a locator that never existed would hang the filing count for ever.
   */
  async delete(
    ctx: ServiceContext, id: string,
    opts: { idempotency?: MoveIdempotency | null } = {},
  ): Promise<MoveResult<number | null> | MoveRequestResult | AlreadyGoneResult> {
    /* WHICH MAILBOX NOW OWES A MOVE — captured inside the transaction and rung AFTER it commits.
       `null` when this request wrote no desired folder, so the organizer is not woken for work
       that does not exist. */
    let filed: string | null = null;
    const floor = ctx.pressFloor ?? null;
    const aged = floor !== null && ctx.pressAged === true;
    // Fenced at the top, as `move` opens: the key's claim reads the account row, and after the counter it deadlocked.
    const answer = await withAccountTx(ctx, async (tx) => {
      const [msg] = await tx.select({
        id: messages.id, nativeLocator: messages.nativeLocator, mailboxId: messages.mailboxId,
        dedupKey: messages.dedupKey, deletedAt: messages.deletedAt,
      }).from(messages)
        .where(and(eq(messages.id, id), eq(messages.accountId, ctx.accountId))).limit(1);
      if (!msg) throw new ServiceError("not_found", 404, "message not found");

      // Already gone from the server: a Trash move would list a letter no server holds.
      if (msg.deletedAt !== null && await this.goneEverywhere(tx, id, msg.mailboxId)) {
        const dto = await materializeMessage(asDb(tx), ctx.accountId, id);
        if (!dto) throw new ServiceError("not_found", 404, "message not found");
        return { dto, alreadyGone: true as const };
      }

      /**
       * A reader deletes nothing here — it ASKS. A delete is a move to Trash plus a tombstone, so
       * the argument above applies; what 0094 adds is that the press travels as a `message.move`
       * whose destination is the WORD `trash`. The Trash lookup below is deliberately NOT reached
       * on this path: `mailboxes.trash_folder` is discovered at connect by the install that is
       * CONNECTED — a reader's copy is a guess about somebody else's server, routinely NULL — so
       * asking it here would refuse a deliverable request with `422 no_trash_folder`, a
       * true-sounding sentence about the wrong machine. The word travels unresolved and
       * `applyMessageMove` resolves it on the organizer, the only place the answer exists.
       */
      const route = await routeMailboxWrite(
        bridgeTx(tx), ctx.accountId, msg.mailboxId, "message.move",
      );
      if (route.route === "request") {
        return this.requestMove(tx, ctx, {
          messageId: id, mailboxId: msg.mailboxId, dedupKey: msg.dedupKey,
          destination: { word: "trash" }, holder: route.holder,
        }, opts);
      }
      // The locked re-check — see `move`'s note on why the plain read above does not replace it.
      await assertOrganizerRole(bridgeTx(tx), dialect(ctx.db), ctx.accountId, msg.mailboxId, { requireOrganizerFolders: true });
      // THE STALE PRESS, before any write: a placement decided after this press (a restore, a move).
      if (aged && await placementDecidedAfter(bridgeTx(tx), id, floor!)) return this.stalePress(tx, ctx, id);

      const hasCopy = (msg.nativeLocator as NativeLocator | null) !== null;
      let trash: string | null = null;
      if (hasCopy) {
        const [mb] = await tx.select({ trashFolder: mailboxes.trashFolder }).from(mailboxes)
          .where(eq(mailboxes.id, msg.mailboxId)).limit(1);
        trash = mb?.trashFolder ?? null;
        if (trash === null) {
          throw new ServiceError(
            "no_trash_folder", 422,
            "this mailbox has no Trash folder, and ohmail never expunges — delete the message in your own mail client instead",
          );
        }
      }

      const now = ctx.now();
      const placement = trash === null ? null : await this.placement(tx, id, msg.nativeLocator);
      const observed = placement?.observed ?? null;
      // A forwarded delete records its origin without a tombstone. Either marks a prior delete.
      // Mail first found in Trash still needs its first tombstone and has no origin to record.
      const repeated = trash !== null && placement?.observed === trash && placement.desired === trash
        && (msg.deletedAt !== null || placement.trashedFrom !== null);
      let seq: number | null = null;
      if (!repeated) {
        if (observed !== null && trash !== null) {
          filed = msg.mailboxId;
          await this.upsertDesired(
            tx, id, observed, trash, now, observed === trash ? null : observed, decisionInstant(floor, now),
          );
        }
        await tx.update(messages).set({ deletedAt: now, updatedAt: now })
          .where(and(eq(messages.id, id), eq(messages.accountId, ctx.accountId)));
        const deleted = await recordChange(tx, {
          accountId: ctx.accountId, entityType: "message", entityId: id, op: "delete",
          // History only. Restore reads the durable origin from folder_state.
          meta: observed !== null && trash !== null ? { from: observed, to: trash } : null,
        });
        // Deleting is dealing with a resurfaced row, exactly as re-filing is.
        seq = Number(await this.spendResurface(tx, ctx, [id]) ?? deleted);
      }

      const dto = await materializeMessage(asDb(tx), ctx.accountId, id);
      if (!dto) throw new ServiceError("internal", 500, "message vanished after write");

      if (opts.idempotency) {
        const claimed = await claimIdempotencyKey(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: 200,
          responseJson: dto,
          seq,
          now: ctx.now(),
        });
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }

      return { dto, seq };
    });

    if (filed !== null) await undoWithdrawnThreadAdmissions(bridgeTx(ctx.db), ctx.accountId, { messageId: id });

    /* THE DOORBELL, AFTER THE COMMIT. See {@link MessageService.ringFiledMailbox}: inside the
       transaction this deadlocked against every other writer of the mailbox row — measured on
       real Postgres as `40P01`, with a 500 to one of two concurrent decisions. */
    if (filed !== null) await this.ringFiledMailbox(ctx, filed);

    return answer;
  }

  /** No copy on record, not filed to Trash and no filing owed: the store's own proof the letter is gone. */
  private async goneEverywhere(tx: Tx, id: string, mailboxId: string): Promise<boolean> {
    // scoped-by: delete(), the one caller, loaded id by (id, ctx.accountId); 0118 keys its instances to that account
    const [gone] = await tx.select({ id: messages.id }).from(messages)
      .where(and(
        eq(messages.id, id), eq(messages.mailboxId, mailboxId),
        goneEverywhereWhere({ messageId: messages.id, mailboxId: messages.mailboxId }),
      ))
      .limit(1);
    return gone !== undefined;
  }

  /**
   * RESTORE — put a deleted message back where it was (mail 0099). It does NOT un-delete: it
   * writes the desired folder, pending, `us` — never `messages.deleted_at`. The message is IN the
   * provider's Trash; clearing the tombstone here would show mail in a pile while the server
   * still has it in Trash. Sequence: intent → the organizer's move → the passive read observes →
   * `clearDeletedOnAdopt` un-deletes and re-emits the entity. A delete whose move has NOT landed
   * (observed still elsewhere, a watched copy on record) is CANCELLED instead: desired := observed,
   * the tombstone cleared, one `update` change, `pending: false`; the row stays pending, its origin
   * kept as the mark, until the organizer has confirmed the copy, which a move landed with its
   * answer lost took to Trash.
   * Refusals: a READER restores nothing (asked FIRST); 409 `not_in_trash` for a row not in this
   * mailbox's Trash path; a REPLAY is answered from the idempotency key.
   */
  async restore(
    ctx: ServiceContext, id: string,
    opts: { idempotency?: MoveIdempotency | null } = {},
  ): Promise<{ restoreTo: string; pending: boolean; seq: number }> {
    let filed: string | null = null;
    // Fenced at the top, as `delete` opens.
    const answer = await withAccountTx(ctx, async (tx) => {
      const [msg] = await tx.select({
        id: messages.id, nativeLocator: messages.nativeLocator, mailboxId: messages.mailboxId,
      }).from(messages)
        .where(and(eq(messages.id, id), eq(messages.accountId, ctx.accountId))).limit(1);
      if (!msg) throw new ServiceError("not_found", 404, "message not found");

      // A READER RESTORES NOTHING — see the header. First, so the sentence is the true one.
      await assertOrganizerRole(bridgeTx(tx), dialect(ctx.db), ctx.accountId, msg.mailboxId, { requireOrganizerFolders: true });
      // THE STALE PRESS, before the state check: a placement decided after it owns the sentence.
      const floor = ctx.pressFloor ?? null;
      const aged = floor !== null && ctx.pressAged === true;
      if (aged && await placementDecidedAfter(bridgeTx(tx), id, floor!)) return this.stalePress(tx, ctx, id);

      const [mb] = await tx.select({ trashFolder: mailboxes.trashFolder }).from(mailboxes)
        .where(eq(mailboxes.id, msg.mailboxId)).limit(1);
      const trash = mb?.trashFolder ?? null;
      /* THE UNLANDED DELETE IS CANCELLED, in one conditional write: the decision is the UPDATE,
         so a park the worker commits first makes it miss and the landed path below runs. Pending,
         not settled: the move may have landed with its answer lost, so the organizer looks for the
         copy (and in Trash) before the row settles, and the reaper leaves the letter until then.
         `trashed_from` stays: an origin equal to the desire marks this row. A move and a reader's
         request write none, so a move or its undo never sends the organizer to Trash. The organizer
         clears it when the row settles. */
      if (trash !== null) {
        const now = ctx.now();
        // scoped-by: msg was loaded by (id, accountId) above and the organizer just asserted
        const [kept] = await tx.update(folderState).set({
          desiredFolder: sql`${folderState.observedFolder}`, lastSetBy: "us",
          reconcileStatus: "pending", conflict: false, attempts: 0, nextAttemptAt: null, lastErrorClass: null,
          decidedAt: decisionInstant(floor, now), updatedAt: now,
        }).where(and(
          eq(folderState.messageId, id), eq(folderState.desiredFolder, trash),
          ne(folderState.observedFolder, trash), eq(folderState.reconcileStatus, "pending"),
          sql`exists (select 1 from ${messageInstances} where ${messageInstances.messageId} = ${id} and ${messageInstances.isPrimary})`,
        )).returning({ at: folderState.observedFolder });
        if (kept) {
          filed = msg.mailboxId;
          await tx.update(messages).set({ deletedAt: null, updatedAt: now })
            .where(and(eq(messages.id, id), eq(messages.accountId, ctx.accountId)));
          const seq = Number(await recordChange(tx, {
            accountId: ctx.accountId, entityType: "message", entityId: id, op: "update", meta: null,
          }));
          const restoreTo = canonicalDestination(kept.at);
          if (opts.idempotency) {
            const claimed = await claimIdempotencyKey(tx, {
              accountId: ctx.accountId, key: opts.idempotency.key, requestHash: opts.idempotency.requestHash,
              responseStatus: 200, responseJson: { restoreTo, pending: false }, seq, now: ctx.now(),
            });
            if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
          }
          return { restoreTo, pending: false, seq };
        }
      }
      // scoped-by: msg was loaded by (id, accountId) above and the organizer just asserted
      const [fs] = await tx.select({
        desiredFolder: folderState.desiredFolder, trashedFrom: folderState.trashedFrom,
      }).from(folderState).where(eq(folderState.messageId, id)).limit(1);
      /* THE ONE PREDICATE — "is this message in this mailbox's Trash". A missing `folder_state`
         row, a mailbox with no Trash path, and a desired folder that is anything else all answer the
         same 409, because all three mean the same thing to a caller: there is nothing here to
         restore. */
      if (trash === null || !fs || fs.desiredFolder !== trash) {
        throw new ServiceError("not_in_trash", 409, "this message is not in Trash");
      }

      // Read through this transaction: on a one-connection store a read on `ctx.db` waits for it.
      // NO-CREDENTIAL-REPORT: a context derived onto the transaction's handle, with the binding
      // `ctx.db` carries; `restoreTargets` reads folder rows and never reaches `noteCredentialAccount`.
      const target = (await this.restoreTargets({ ...ctx, db: carryBinding(ctx.db, tx) }, [{ mailboxId: msg.mailboxId, trashedFrom: fs.trashedFrom }]))(
        msg.mailboxId, fs.trashedFrom,
      );
      const now = ctx.now();
      filed = msg.mailboxId;
      /* `trashed_from: null` — the origin has been spent. A message restored and deleted again
         records its NEW origin at that delete; leaving this set would let the second delete
         inherit the first one's answer. Passed explicitly because `upsertDesired` requires it. */
      await this.upsertDesired(tx, id, trash, target, now, null, decisionInstant(floor, now));
      const seq = Number(await recordChange(tx, {
        accountId: ctx.accountId, entityType: "message", entityId: id, op: "move",
        meta: { from: trash, to: target },
      }));
      /* THE REPLAY OF A LOST RESPONSE IS ANSWERED AS APPLIED — see the header's own block on why
         the 409 was the wrong answer to it. The verbatim `{restoreTo, pending}` the route returns
         is stored IN this transaction, exactly as `move` and `delete` store theirs, so a commit
         followed by a lost response replays one answer rather than executing twice. */
      if (opts.idempotency) {
        const claimed = await claimIdempotencyKey(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: 200,
          responseJson: { restoreTo: target, pending: true },
          seq,
          now: ctx.now(),
        });
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }
      return { restoreTo: target, pending: true as const, seq };
    });

    /* THE DOORBELL, AFTER THE COMMIT — {@link MessageService.ringFiledMailbox}'s measured rule.
       A restore is the one filing where the wait is most visible: the row has left Trash and has
       not arrived anywhere, so asking the organizer to come sooner is worth a statement. */
    if (filed !== null) await this.ringFiledMailbox(ctx, filed);

    return answer;
  }

  // ── helpers ──

  /**
   * Reading — or re-filing — a resurfaced row SPENDS the resurface. The worker flips a due
   * `bubbled_up` to `resurfaced`, pinning the row at the top of the Ohbox; exactly two verbs deal
   * with it: deliberately marking it read (a settled reply counts) and filing it. Both clear the
   * state to `none` IN THE CALLER'S TRANSACTION, so "Resurfaced" never outlives the act that
   * answered it. A GLANCE is neither: the read lands, the pin stays. One implementation for every
   * route — the first defect was a route gap: only the batch route cleared, so which client a
   * user read in decided whether their pin came down. Scoped to `state = 'resurfaced'` alone.
   * Emitted as `message_state` updates so every client drops the pin on the next `/sync`.
   */
  // `LedgerTx`, not `Tx`: this writes the change log, and only a real transaction may.
  async spendResurface(
    tx: LedgerTx, ctx: ServiceContext, ids: string[],
    /**
     * DONE PLACES THE LETTER (2026-12-07): the instant of the deliberate read that spends the pin,
     * written as the row's `open_read_at`, so the letter stands at the top of Earlier by the moment
     * it was done and not at the day it arrived. `null` for a spend that files the row elsewhere
     * (a move, a delete): it leaves the Ohbox and has no place in Earlier to take. The caller has
     * recorded the message's change already (its read), so every device syncs the place with it.
     */
    placeAt: Date | null = null,
  ): Promise<bigint | null> {
    if (ids.length === 0) return null;
    // A pin placed after the press that spends it stands: the floor is the press's, when it named one.
    const floor = ctx.pressFloor ?? null;
    const aged = floor !== null && ctx.pressAged === true;
    const cleared = await tx
      .update(messageStates)
      .set({ state: "none", bubbleUpAt: null, updatedAt: ctx.now(), decidedAt: decisionInstant(floor, ctx.now()) })
      .where(and(
        inArray(messageStates.messageId, ids),
        eq(messageStates.accountId, ctx.accountId),
        eq(messageStates.state, "resurfaced"),
        ...(!aged ? [] : [or(isNull(messageStates.decidedAt), lte(messageStates.decidedAt, floor!))!]),
      ))
      .returning({ id: messageStates.id, messageId: messageStates.messageId });
    // One append for every pin cleared; none cleared appends nothing and names no seq.
    if (cleared.length === 0) return null;
    if (placeAt !== null) {
      /* ABOVE EVERY PLACE THE ACCOUNT HOLDS: two Done presses in one server millisecond would tie, and a tie
         files the later one under the earlier by arrival. Read inside this transaction after the caller took
         the account's change-log row (its read's `recordChange(s)`), so concurrent presses of one account read
         each other's committed place in turn; the engine's overlay floors the same way (`openReadFloor`).
         One aggregate over the account's rows, run only when a read spent a pin. */
      const [held] = await tx.select({ newest: max(messages.openReadAt) }).from(messages)
        .where(eq(messages.accountId, ctx.accountId));
      const newest = held?.newest == null ? Number.NEGATIVE_INFINITY : new Date(held.newest).getTime();
      const placedAt = new Date(Math.max(placeAt.getTime(), newest + 1));
      const spentIds = cleared.map((r) => r.messageId);
      await tx.update(messages).set({ openReadAt: placedAt })
        .where(and(inArray(messages.id, spentIds), eq(messages.accountId, ctx.accountId)));
    }
    const seqs = await recordChanges(tx, cleared.map((r) => ({
      accountId: ctx.accountId, entityType: "message_state", entityId: r.id, op: "update", meta: null,
    })));
    return seqs[seqs.length - 1]!;
  }

  /**
   * Where this message IS and where it was last DESIRED — one statement, because the move door
   * needs both and they are one row.
   *
   * `desired` is `null` when no `folder_state` row exists, and that is not the same as "desired
   * into the folder it sits in": nothing has ever filed this message, so there is no placement
   * for the person's move to contradict. Collapsing the two would hand the override seam the
   * arrival folder as though a route had chosen it.
   */
  private async placement(
    tx: Tx, id: string, nativeLocator: unknown, forWrite = false,
  ): Promise<{
    observed: string; desired: string | null; trashedFrom: string | null;
    previous?: { lastSetBy: string; decidedAt: Date | null };
  }> {
    // scoped-by: every caller passes an id it loaded by (id, accountId) in this transaction
    const placement = tx
      .select({
        observedFolder: folderState.observedFolder, desiredFolder: folderState.desiredFolder,
        trashedFrom: folderState.trashedFrom, lastSetBy: folderState.lastSetBy, decidedAt: folderState.decidedAt,
      })
      .from(folderState).where(eq(folderState.messageId, id)).limit(1);
    // Repeated moves must read the placement that the previous writer committed.
    const [fs] = await (forWrite ? dialect(tx).forUpdate(placement) : placement);
    if (fs) return { observed: fs.observedFolder, desired: fs.desiredFolder, trashedFrom: fs.trashedFrom, previous: fs };
    const loc = (nativeLocator as NativeLocator | null) ?? null;
    return { observed: loc?.folder ?? "INBOX", desired: null, trashedFrom: null };
  }

  // The `flag_state` intent writer lives in `@trafficflow/db` (`flag-intent.ts`) now — a second
  // copy would be a second answer to when a `\Seen` round trip is owed.

  /**
   * Upsert folder_state desired=<folder>, pending, us — preserving observedFolder on conflict.
   *
   * IT DOES NOT RING THE WORKER'S DOORBELL, and that is a correction rather than an omission:
   * {@link MessageService.ringFiledMailbox} does, after the transaction commits, for the measured
   * reason written out there.
   */
  private async upsertDesired(
    tx: Tx, id: string, observed: string, folder: string, now: Date,
    /**
     * WHERE THIS MESSAGE CAME FROM, for a delete — and `null` for everything else (mail 0099).
     *
     * REQUIRED rather than optional, and that is the whole design of this parameter. The column
     * has to be CLEARED by every non-Trash desired write, or a message filed out of Trash and
     * deleted again from somewhere else would restore to the origin of its previous life. An
     * optional argument makes forgetting the clear the default: a new door would write
     * `desired_folder` and leave a stale origin behind, and nothing would fail. Required, a
     * caller cannot write the desired folder without saying what this becomes.
     */
    trashedFrom: string | null,
    /**
     * When this decision was placed (`decided_at`): the press's floor, else `now`. Required. `"rule"`
     * writes none and keeps an existing row's, as the walk's own writer does (`null` would read as "clear").
     */
    decidedAt: Date | "rule",
    protectTrash: string | null = null,
  ): Promise<boolean> {
    const decided = decidedAt === "rule" ? {} : { decidedAt };

    // scoped-by: every caller passes an id it loaded by (id, accountId) in this transaction
    const [written] = await tx.insert(folderState).values({
      messageId: id, accountId: accountOfMessage(id), desiredFolder: folder, observedFolder: observed,
      lastSetBy: "us", reconcileStatus: "pending", conflict: false, trashedFrom, ...decided,
    }).onConflictDoUpdate({
      target: folderState.messageId,
      // observedFolder deliberately omitted → preserved (worker owns it).
      // `trashedFrom` is deliberately NOT omitted: it is written on every conflict, which is
      // what makes "every non-trash write clears it" true of an existing row and not only of a
      // fresh one. See the parameter's own block.
      set: {
        desiredFolder: folder, lastSetBy: "us", reconcileStatus: "pending", conflict: false, updatedAt: now, trashedFrom, ...decided,
        autoFilingUndoneAt: notSpamStampSql(bridgeTx(tx), folder, now),
      },
      setWhere: canFileOnConflict(protectTrash),
    }).returning({ id: folderState.messageId });
    return written !== undefined;
  }

  /**
   * `409 stale_press` — the field this press sets was decided after it. Thrown before any write, so
   * the transaction rolls back nothing; the body carries the message as it stands, and the client
   * settles the press silent (the newer decision owns the sentence). Not retryable.
   */
  private async stalePress(tx: Tx, ctx: ServiceContext, id: string): Promise<never> {
    const current = await materializeMessage(asDb(tx), ctx.accountId, id);
    throw new ServiceError("stale_press", 409, "a newer decision about this message stands", { current }, false);
  }

  /**
   * THE SWITCH-OFF A COMMITTED MOVE OWES. An erased account answers 410, as the fenced seam does;
   * any other failure is logged and the move answers its commit, because the move HAS committed and
   * the next override that crosses the window owes the switch-off again.
   */
  private async switchOffOwedRoute(ctx: ServiceContext, patternKey: string): Promise<void> {
    try {
      await demoteRoute(asTx(ctx), ctx.accountId, patternKey);
    } catch (err) {
      const refusal = asServiceRefusal(err);
      if (refusal !== err) throw refusal;
      doorbellLog.warn("route_switch_off_failed", {
        accountId: ctx.accountId,
        err,
        reason: "the move COMMITTED; only the learned rule's switch-off failed, and the next move "
          + "that contradicts the route owes it again",
      });
    }
  }

  /**
   * Ask the organizer to come sooner — AFTER the commit, never inside it. The ROTATION decides
   * the wait, so one pending move waited minutes; every other filing verb rings this doorbell and
   * the move door did not. Inside the transaction it DEADLOCKED, measured: the transaction
   * already holds row locks on `messages` and `folder_state`, so adding a `mailboxes` lock closed
   * a cycle — real Postgres answered `40P01` for two concurrent decisions over ONE mailbox; three
   * pg suites caught it, PGlite saw none. Post-commit and best-effort: a crash between commit and
   * ring costs ONE ROTATION, and a throw is swallowed — a committed decision must not be reported
   * as failed by the thing that was only trying to make it faster.
   */
  async ringFiledMailbox(ctx: ServiceContext, mailboxId: string): Promise<void> {
    try {
      await ringFilingDoorbell(bridgeTx(ctx.db), mailboxId, ctx.now());
    } catch (err) {
      /* SWALLOWED FOR THE CALLER, NEVER FOR THE LOG. The decision has committed and the poll is
         the floor beneath this either way — so the throw must not reach the person who filed the
         message. What it must not do is vanish: a bare `catch {}` here makes a doorbell that
         THREW and a doorbell that was never rung read identically from outside, which is the
         shape that turns a slow rotation into an unfalsifiable report. One warn line, and the
         `err` field rather than a hand-extracted class: this logger derives `errorClass` and the
         cause at the emit site and refuses the driver's own message by design. */
      doorbellLog.warn("filing_doorbell_failed", {
        accountId: ctx.accountId,
        mailboxId,
        err,
        reason: "the filing itself COMMITTED; only the ask-the-organizer-sooner stamp failed, so "
          + "the move lands on the next rotation instead of within seconds",
      });
    }
  }

  private validView(v: string): MessageView {
    if (!(v in VIEW_FOLDER)) {
      throw new ServiceError("validation_failed", 400, "view must be one of imbox, feed, paper_trail, screened, quarantine, new_for_you, previously_seen");
    }
    return v as MessageView;
  }

  private validFolder(v: unknown): Folder {
    // Canonicalized first: a pre-0.22 client still names the News pile `ohmail/Reads`, and its
    // ask is the same pile — admitted, and answered in the one spelling new rows carry.
    const canon = typeof v === "string" ? canonicalDestination(v) : v;
    if (typeof canon !== "string" || !FOLDER_SET.has(canon)) {
      throw new ServiceError("validation_failed", 400, "folder is not a canonical folder");
    }
    return canon as Folder;
  }

  /**
   * WHERE A MOVE GOES: one of the six places, exactly as {@link validFolder} reads them, or one of the
   * person's own folders by its exact name. Here the name is checked for its shape alone (a fixed
   * sentence, never the name); whether it is a destination is the mailbox's own list's answer
   * ({@link folderDestination}). A press that also writes the sender's rule files to a place only.
   */
  private moveTarget(body: MoveBody): { place: Folder } | { name: string } {
    const v: unknown = body.folder;
    const canon = typeof v === "string" ? canonicalDestination(v) : v;
    if (typeof canon === "string" && FOLDER_SET.has(canon)) return { place: canon as Folder };
    if (folderMoveNameError(v) !== null) {
      throw new ServiceError("validation_failed", 400, "folder is not a canonical folder");
    }
    if (body.pressRule === true) {
      throw new ServiceError("validation_failed", 400, "a press that writes the sender's rule files to one of ohmail's places");
    }
    return { name: v as string };
  }

  /**
   * One of the person's own folders of this mailbox, as THIS store lists it, or the refusal: 422
   * `no_such_folder` for a folder the mailbox does not list or that is not the person's own (the
   * Imbox, a pile, Sent, Trash, Junk), 409 `conflict` while a folder command overlaps it. In the
   * caller's transaction; the organizer's arm asks it under `assertOrganizerRole`'s share lock.
   */
  private async folderDestination(tx: Tx, ctx: ServiceContext, mailboxId: string, name: string): Promise<InventoryFolder> {
    const found = await resolveFolderDestination(bridgeTx(tx), { accountId: ctx.accountId, mailboxId }, name, userFolderExclusion);
    if (found.ok) return found.folder;
    if (found.refusal === "busy") {
      throw new ServiceError(
        "conflict", 409,
        "another change to that folder is still being made on your mail server — it settles in seconds",
      );
    }
    if (found.refusal === "unusable") throw new ServiceError("validation_failed", 400, "folder is not a canonical folder");
    throw new ServiceError("no_such_folder", 422, "that folder is not one of this mailbox's own folders");
  }


  /**
   * Write the move request and answer `pending`. No local write of any kind happens here. Shared
   * by `move` and `delete` because the two differ only in which word they name, and two copies of
   * "compose the payload, claim the idempotency key, materialize the unmoved row" is how one of
   * them ends up claiming the key with the wrong status. The idempotency claim stores `202` — the
   * status the live call returns — so a replay answers what the first press answered. `seq: null`
   * because nothing changed in this store; a seq here would advance every client's cursor past a
   * change that does not exist.
   */
  private async requestMove(
    tx: Tx, ctx: ServiceContext,
    r: {
      messageId: string; mailboxId: string; dedupKey: string;
      /** A place by its word (`message.move`), or a person's own folder this store lists (`message.file`). */
      destination: { word: string; pressRule?: true } | { folder: InventoryFolder };
      holder: OrganizedBy;
    },
    opts: { idempotency?: MoveIdempotency | null; putBackAutoFiling?: boolean },
  ): Promise<MoveRequestResult> {
    const requestId = randomUUID();
    // The press instant rides in the payload; the record keeps its creation instant, which the
    // request windows age by. The organizer compares it only when it is aged.
    const pressedAt = ctx.pressFloor ? { pressedAt: ctx.pressFloor.toISOString() } : {};
    const d = r.destination;
    // EXACTLY what `validateMovePayload` (or `validateFolderMovePayload`) re-checks on the other
    // side, and nothing else. The payload crosses an install boundary through a header another
    // machine wrote, so the organizer validates it again independently — this is the door's half.
    const travel = "word" in d
      ? { kind: "message.move" as const, payload: { dedupKey: r.dedupKey, destination: d.word, ...pressedAt,
          ...(opts.putBackAutoFiling ? { putBackAutoFiling: true } : {}), ...(d.pressRule ? { pressRule: true } : {}) } }
      : { kind: "message.file" as const, payload: { dedupKey: r.dedupKey, folder: d.folder, ...pressedAt } };
    // A folder move the organizer's own validator would refuse is never queued.
    if (travel.kind === "message.file" && validateFolderMovePayload(travel.payload) === null) {
      throw new ServiceError("validation_failed", 400, "this move cannot travel to the install that organizes this mailbox");
    }
    const pending = await writeReaderRequest(tx, ctx, {
      mailboxId: r.mailboxId,
      kind: travel.kind,
      payload: travel.payload,
      holder: r.holder,
      requestId,
    });

    const dto = await materializeMessage(asDb(tx), ctx.accountId, r.messageId);
    if (!dto) throw new ServiceError("internal", 500, "message vanished after write");
    const result: MoveRequestResult = { ...pending, dto };

    if (opts.idempotency) {
      const claimed = await claimIdempotencyKey(tx, {
        accountId: ctx.accountId,
        key: opts.idempotency.key,
        requestHash: opts.idempotency.requestHash,
        responseStatus: 202,
        responseJson: result,
        seq: null,
        now: ctx.now(),
      });
      if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
    }
    return result;
  }

  /**
   * `via` is `"glance"` or absent — anything else is a 400, not a silent "deliberate", because
   * a client that misspells the label would otherwise spend pins it meant to protect and nothing
   * would ever fail. Returns whether this request is a glance.
   */
  private validVia(v: unknown): boolean {
    if (v === undefined) return false;
    if (v !== "glance") {
      throw new ServiceError("validation_failed", 400, "via must be \"glance\" when present");
    }
    return true;
  }

  /** `restoreOpenReadAt` as id -> epoch ms, or null when absent; anything malformed is a 400. */
  private validRestore(v: unknown): Map<string, number> | null {
    if (v === undefined || v === null) return null;
    if (typeof v !== "object" || Array.isArray(v)) {
      throw new ServiceError("validation_failed", 400, "restoreOpenReadAt must map message ids to ISO datetimes");
    }
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length > MARK_SEEN_MAX_IDS) {
      throw new ServiceError("payload_too_large", 413, `restoreOpenReadAt names at most ${MARK_SEEN_MAX_IDS} messages`);
    }
    const out = new Map<string, number>();
    for (const [id, at] of entries) {
      const t = typeof at === "string" ? Date.parse(at) : Number.NaN;
      if (!UUID_RE.test(id) || !Number.isFinite(t)) {
        throw new ServiceError("validation_failed", 400, "restoreOpenReadAt must map message ids to ISO datetimes");
      }
      out.set(id, t);
    }
    return out;
  }
}

export const messageService = new MessageService();
