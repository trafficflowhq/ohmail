import { cleanPeople, cleanPerson } from "@trafficflow/core/mailbox-address";
import { calendarSettlementExpiry, type CalendarSettlement } from "./calendar-receipts.js";
import type { Cursor, EngineMessage } from "@ohmail/wire";
import { applyToRecords, flattenResponse, maxSeqOf, recordKey, type MirrorRecord } from "./apply.js";
import { cascadeCalendarRemoval, forgetBusyCalendarDetails } from "./calendar-cascade.js";
import { beginDerive, noteMirrorMessages } from "./client-vitals.js";
import { CALENDAR_OUTBOX_TYPE, CALENDAR_SETTLEMENT_TYPE, DRAFT_CREATE_RECEIPT_TYPE, INLINE_DRAFT_WRITE_TYPE, isCalendarQueueType, MAILBOX_TYPE, OUTBOX_ABANDONED_TYPE, OUTBOX_TYPE, isCarriedLocalType, isProtectedMessage } from "./types.js";
import type { SyncChange, SyncResponse } from "./types.js";

/** Claims inspect the current calendar queue in the same transaction as the row they change. */
export type CalendarDecision = ((entity: unknown) => unknown) | {
  claim: (rows: readonly Pick<MirrorRecord, "id" | "entity">[]) => object | undefined;
};

/**
 * WHAT THE WINDOWS OVER ONE SHARED DISK SAY TO EACH OTHER about its outbox. `changed`: a write or
 * delete of an outbox row committed; every other window re-reads the outbox's key range. `withdraw`:
 * a window's Cancel of a row it does not own, posted after the SERVER answered and carrying that
 * answer (an older build's notice carries none, and the owning engine then asks the server itself).
 * `ended`: the owning engine says how a send it dropped ended, first. `sync-committed`:
 * a confirmed server write wakes the other windows’ existing delta readers. Nothing persisted.
 */
export type OutboxNotice =
  | { t: "changed" }
  | { t: "calendar-changed" }
  | { t: "sync-committed" }
  | { t: "withdraw"; key: string; outcome?: "withdrawn" }
  | { t: "ended"; key: string; how: "confirmed" | "refused" | "withdrawn" };

/**
 * THE ROW'S PROTOCOL: a row stamped with it is written by an engine that claims the row on disk
 * before every send, so another window's Cancel can be decided by the row alone. 2: a mark means a
 * Cancel the server decides (`withdrawOwed` until it answers) and the row carries the wire fact;
 * a protocol-1 engine reads any mark as final. A row of another protocol is never marked from
 * another window, in either direction.
 */
export const OUTBOX_PROTOCOL = 2;

/**
 * WHO WINS A WAITING SEND, decided on the disk row inside one write transaction: the owning engine's claim
 * before the wire, or another window's Cancel. Each side's answer is what its own transaction saw.
 * `claimed` (stamped `sending`, and `wired` unless the claim was taken offline: this disk may have put it
 * on the wire), `withdrawn` (the claim met a
 * mark, or the mark was there already), `owed` (marked, and the server not yet answered the Cancel),
 * `marked` (the Cancel won, or a settle act wrote), `sending` (a claim was there first), `sent` (the row
 * is confirmed), `gone` (no such row), `unstamped` (an older build's row: no Cancel from here).
 */
export type OutboxRowVerdict = "claimed" | "withdrawn" | "owed" | "marked" | "sending" | "sent" | "gone" | "unstamped";
/**
 * `withdraw` marks the row withdrawn AND owed: the mark stops every window's send at once, and the
 * debt keeps the row until the server has answered the Cancel. `answered`: the server said
 * withdrawn, so nothing is owed. `unmark`: the server holds the send; the owning engine asks under its key.
 */
export type OutboxRowAct =
  | { kind: "claim"; me: string; wire: boolean } | { kind: "withdraw" } | { kind: "answered" } | { kind: "unmark" };

/** The decision itself, the same in every store: the verdict and the entity to write, if any. */
export function decideOutboxRow(entity: unknown, act: OutboxRowAct): { verdict: OutboxRowVerdict; next: Record<string, unknown> | null } {
  if (typeof entity !== "object" || entity === null) return { verdict: "gone", next: null };
  const e = entity as Record<string, unknown>;
  if (act.kind === "claim") {
    if (e.withdrawn === true) return { verdict: e.withdrawOwed === true ? "owed" : "withdrawn", next: null };
    return { verdict: "claimed", next: { ...e, sending: act.me, ...(act.wire ? { wired: true } : {}) } };
  }
  if (act.kind === "answered" || act.kind === "unmark") {
    if (e.withdrawn !== true) return { verdict: e.confirmed === true ? "sent" : "sending", next: null };
    const { withdrawOwed: _owed, ...rest } = e;
    if (act.kind === "answered") return { verdict: "marked", next: rest };
    const { withdrawn: _mark, ...open } = rest;
    return { verdict: "marked", next: open };
  }
  if (e.confirmed === true) return { verdict: "sent", next: null };
  if (e.withdrawn === true) return { verdict: e.withdrawOwed === true ? "owed" : "withdrawn", next: null };
  if (typeof e.sending === "string") return { verdict: "sending", next: null };
  if (e.protocol !== OUTBOX_PROTOCOL) return { verdict: "unstamped", next: null };
  return { verdict: "marked", next: { ...e, withdrawn: true, withdrawOwed: true } };
}

/**
 * WHAT A WRITE OF AN OUTBOX ROW MAY NOT TAKE BACK, read off the row on disk inside the write's own
 * transaction: another window's withdrawn mark with its debt, and the fact this disk put the send on
 * the wire. No later put of the row, the owning engine's included, removes either; only the settle
 * acts above and a delete do. `null` when nothing is carried.
 */
export function carriedOutboxMarks(next: Record<string, unknown>, prior: unknown): Record<string, unknown> | null {
  const was = (typeof prior === "object" && prior !== null ? prior : {}) as Record<string, unknown>;
  const carried: Record<string, unknown> = {};
  if (was.withdrawn === true && next.withdrawn !== true) {
    carried.withdrawn = true;
    if (was.withdrawOwed === true) carried.withdrawOwed = true;
  }
  if (was.wired === true && next.wired !== true) carried.wired = true;
  return Object.keys(carried).length > 0 ? { ...next, ...carried } : null;
}

/** One channel per shared disk: a post reaches every OTHER window's listeners, never its own. */
export interface OutboxNotices {
  post(n: OutboxNotice): void;
  listen(cb: (n: OutboxNotice) => void): () => void;
}

/** The two outbox types, as `type:` key prefixes. */
const OUTBOX_PREFIXES = [`${OUTBOX_TYPE}:`, `${OUTBOX_ABANDONED_TYPE}:`];

/** Does a `type:id` key name an outbox row of either type. */
export function isOutboxKey(key: string): boolean {
  return OUTBOX_PREFIXES.some((p) => key.startsWith(p));
}

/**
 * The durable baseline this store was writing against is gone. Thrown by a
 * `persist` that reads a generation stamp inside its own write transaction
 * and finds a different one — another tab wiped the shared database between
 * this store's last read and this write. Not a storage failure and not the
 * caller's: the baseline was superseded, and {@link BaseMirrorStore.flush}
 * turns it into a recovery rather than an error (see the persistence
 * contract). A store with no such stamp (memory, single-process) never throws.
 */
export class MirrorGenerationChanged extends Error {
  constructor(readonly expected: number, readonly found: number) {
    super(`mirror generation changed: this store was writing against ${expected}, the database holds ${found}`);
    this.name = "MirrorGenerationChanged";
  }
}

/**
 * THE ONE CLASSIFIER FOR WHAT RIDES THROUGH A WIPE, imported by every store rather than spelled
 * twice. A 410 is a statement about the CURSOR, never about the user's queued intents: everything
 * with a seq comes back from the server, and so do most seq-0 rows (a body is re-fetched). The
 * outbox rows derive from nothing a re-bootstrap can return. A tombstone is not an intent —
 * memory put that row down, and a wipe may not pick it back up.
 */
export function isCarried(rec: MirrorRecord): boolean {
  return rec.seq === 0 && rec.entity !== null && isCarriedLocalType(rec.type);
}

/**
 * Could a `type:id` key name a row {@link isCarried} admits? The read-side narrowing and nothing
 * else: a store loads the few rows whose key carries a carried type instead of materialising a
 * mailbox to save an outbox, and `isCarried` still decides. The prefix IS `rec.type` — that is
 * how every put spells the key.
 */
export function keyMayCarry(key: string): boolean {
  const sep = key.indexOf(":");
  return sep > 0 && isCarriedLocalType(key.slice(0, sep));
}

function isSharedDraftReceipt(type: string): boolean {
  return type === INLINE_DRAFT_WRITE_TYPE || type === DRAFT_CREATE_RECEIPT_TYPE;
}

/**
 * THE KEEP SET A WIPE RE-PUTS — the carried rows already ON DISK, unioned with the caller's
 * in-memory set. The mirror is per ACCOUNT, so a send another tab queued after this store loaded
 * is on disk and in nobody's memory here; deriving `keep` from memory alone erased it, and the
 * person's mail never went. The caller's set stays the authority for the keys it names, since
 * that is the state its own reader is showing — the disk read only ADDS keys.
 */
export function wipeKeepUnion(
  onDisk: readonly MirrorRecord[], keep: readonly MirrorRecord[],
): MirrorRecord[] {
  const union = new Map<string, MirrorRecord>();
  for (const rec of onDisk) if (isCarried(rec)) union.set(recordKey(rec.type, rec.id), rec);
  for (const rec of keep) {
    if (!isSharedDraftReceipt(rec.type)) union.set(recordKey(rec.type, rec.id), rec);
  }
  return [...union.values()];
}

/**
 * Synchronous, read-only access to the mirror — what selectors and the search
 * index consume. Both the stores and the engine's optimistic overlay implement
 * it, so every view computes with zero network AND zero await in the hot path
 * (brief §6: instant navigation).
 */
export interface EntityReader {
  get<T = unknown>(type: string, id: string): T | undefined;
  list<T = unknown>(type: string): T[];
  /**
   * Like list(), but with the record id (some DTOs — message_state — carry no `id`) and the
   * record's last-applied `seq`. The seq is what lets a reader tell a row that arrived in the page
   * it is looking at from one that was already here — the windowed prune's one-page grace.
   */
  entries<T = unknown>(type: string): Array<{ id: string; entity: T; seq: number }>;
  /** Monotonic change stamp — bump ⇒ any derived cache (search index…) is stale. */
  version(): number;
  /**
   * WHEN A RECORD OF THIS TYPE LAST MOVED — the narrow twin of {@link version}, and the whole of
   * why it exists: {@link version} moves for ANY record write, and most writes are bodies. An
   * open writes three `message_body` records (the loading marker, the answer, the cache trim)
   * and the eager pass writes one per message. Keyed on the global version, every whole-mirror
   * derivation the window holds rebuilt for a fact none of them reads — measured at 20
   * whole-mirror passes for one body publish, against 23 for a full page of newly arrived mail.
   * Same monotonic sequence as {@link version}, so the MAXIMUM over several types is itself a
   * valid stamp: a type that moves takes the newest version, which exceeds every other type's.
   */
  stampOf(type: string): number;
  /**
   * The newest stamp of anything OUTSIDE `ignore` — a DENY list, and that direction is the
   * point. An allow list would go quietly stale the day a derivation learns a new entity type:
   * the stamp would stop moving for it and the window would hold a projection of a mirror that
   * had changed. With a deny list a new type is watched by default and only a named one can be
   * dropped, so the failure mode is a needless rebuild rather than a stale screen.
   */
  stampExcept(ignore: readonly string[]): number;
}

/**
 * The local mirror: entities by (type,id), the /sync cursor, and meta. Writes
 * are async (IndexedDB); reads are sync from the in-memory cache. The cursor is
 * persisted ONLY together with its fully-applied page (contract §3.3 step 3) —
 * a crash mid-page re-fetches, never skips.
 */
export interface MirrorStore extends EntityReader {
  /** Hydrate the in-memory cache from persistence. Must be called once before use. */
  load(): Promise<void>;
  /** Browser mirrors can restore bodies separately, after their list commits. */
  readonly bodiesAfterList?: Promise<void>;
  beforePrefetch?: (first: boolean) => Promise<void>;
  onBodiesHydrated?(): void;
  /** The local sidecar can serve an evicted copy without a provider fetch. */
  readonly localBodySource?: boolean;
  /** Release decoded values while retaining their committed IndexedDB records. */
  parkBodies?(ids: readonly string[]): void;
  residentBody?(id: string): boolean;
  loadResidentBody?(id: string): Promise<void>;
  loadResidentBodies?(ids?: readonly string[]): Promise<void>;
  getCursor(): Cursor;
  /** Highest seq ever applied (0 on a fresh mirror). */
  maxSeq(): number;
  /** Apply one /sync page AND advance the cursor, atomically. */
  applyResponse(resp: SyncResponse): Promise<void>;
  /** Apply changes without touching the cursor (optimistic echo, §3.4). */
  applyChanges(changes: SyncChange[]): Promise<void>;
  /**
   * Write — or, with `entity: null`, tombstone — ONE CLIENT-LOCAL record: a record whose type `/sync` has no
   * vocabulary for, so the server can neither send it nor contradict it. `message_body` is the first. It bypasses
   * `applyToRecords` on purpose. That function's job is the seq contract — ordering, replay, "never let an
   * older-or-equal seq overwrite" — and a client-local record has no seq to order it by: it did not come from the
   * log. Pushing one through with a synthetic seq would either be refused by the guard on the second write (same id,
   * same seq) or move `maxSeq()` past deltas the mirror never applied. So these records sit at `seq: 0` and are
   * simply overwritten, which is what "local, latest wins" means. There is no risk of collision with the log:
   * `applyToRecords` only ever writes types the server sent, and the server has never heard of this one.
   */

  /**
   * If `/sync` ever DOES learn a type written here, its `create` carries a real seq and wins over the 0 — which is
   * the right outcome and needs no special case.
   */
  putLocal(type: string, id: string, entity: unknown | null): Promise<void>;
  /** Read a record committed by another window without replacing this window's mirror. */
  readPersistedLocal?<T>(type: string, id: string): Promise<T | undefined>;
  getMeta<T = unknown>(key: string): T | undefined;
  setMeta(key: string, value: unknown): Promise<void>;
  /**
   * Hard-delete records the client has chosen not to keep — the windowed-store eviction pass. Hard delete, NOT a
   * tombstone, and that is the whole design: every other removal writes `entity: null` at the deleting change's seq,
   * because the seq guard in `applyToRecords` makes a replayed page converge. A prune is the opposite case — the row
   * is dropped for LOCAL storage reasons, the server still has it, and the client wants it back the moment it is
   * interesting again. A tombstone would carry a seq, and the guard would then refuse every later delta at or below
   * it: an update to a pruned message silently dropped, the row invisible forever. Deleting outright leaves no seq to
   * guard, so the next `/sync` change naming the id re-materializes it — sound only because `/sync` changes carry
   * FULL DTOs (contract §3.1), so `applyToRecords`'s upsert rebuilds a row from nothing.
   */

  /**
   * `message_body` cascades: raw body text must not sit at rest without its message. A
   * `message_body` is client-local — `/sync` has no vocabulary for it, so nothing else will ever
   * remove one — and it is the largest thing the mirror holds; pruning a `message` without its
   * body would evict the row and keep the payload. The cascade is structural here, exactly as
   * in {@link cascadeLocalDeletes}, rather than a rule each caller remembers. `maxSeq()` and
   * the cursor are NOT touched: pruning is a statement about local storage, never about how
   * much of the log this client has seen, and moving either backwards would re-request deltas
   * already applied to the kept rows.
   */
  prune(keys: ReadonlyArray<{ type: string; id: string }>): Promise<void>;
  /**
   * {@link prune}, taking its turn on the same durable-write lane as {@link commitLocal}.
   *
   * For a terminal delete that must not race a re-bootstrap: the reset decides which rows to
   * carry by reading memory, and an unsequenced purge can land between that read and the wipe,
   * so the wipe writes back a row the purge just removed.
   */
  pruneSerialized(keys: ReadonlyArray<{ type: string; id: string }>): Promise<void>;

  /**
   * The outbox's own write: atomic across keys, and write-then-publish. Every put and delete lands or none does — one
   * storage transaction — and memory changes only once it has committed; on rejection nothing in memory moved and
   * nothing entered the unflushed set. That inversion is why this exists beside `putLocal` rather than replacing it:
   * `putLocal` is memory-first (set, bump, then flush), which is correct for a /sync row — re-derivable, with
   * carry-forward keeping the durable cursor behind its rows. For the OUTBOX it is exactly wrong: a queued verb
   * derives from nothing, it IS the user's intent, and its Idempotency-Key is the only thing between "retry" and
   * "second delivery" — a row live in memory but not on disk is a verb dispatched and then forgotten by the next
   * boot, which is how a fresh key and a second delivery happen.
   */

  /**
   * Atomic ACROSS KEYS because transitions move a record between two collections (abandoning writes one row and
   * deletes another; two calls leave a window, one transaction leaves none). Refuses any put with `seq !== 0`, takes
   * no cursor and no meta: it cannot move the sync cursor even by mistake — the same statement `purge` makes.
   */
  commitLocal(
    puts: ReadonlyArray<{ type: string; id: string; entity: unknown }>,
    deletes: ReadonlyArray<{ type: string; id: string }>,
  ): Promise<void>;
  /**
   * THE DISK OTHER ENGINES SHARE, by name — `null` for a store no other engine opens (memory, the
   * phone's own database). Only an engine over a shared disk stamps and adopts outbox owners.
   */
  sharedDiskName?(): string | null;
  /**
   * ADOPT THE OUTBOX ENTRIES WHOSE OWNER IS GONE: every entry naming an owner that is neither `me`
   * nor in `live`, and not in `exclude`, is re-stamped to `me` inside ONE write transaction and
   * handed back — so of two engines adopting at once exactly one takes each entry. An entry naming
   * no owner is never taken. See `OhmailEngine`'s outbox adoption.
   */
  adoptOrphanedOutbox?(me: string, live: ReadonlySet<string>, exclude: ReadonlySet<string>): Promise<unknown[]>;
  /** The shared disk's notice channel — `null` for a store no other window opens. */
  outboxNotices?(): OutboxNotices | null;
  /**
   * FOLLOW THE DISK: re-read the outbox's two types and replace them in memory, except the outbox
   * rows `exclude` names (this engine's own queue, wire and overlays: its memory is newer). `true`
   * when memory moved. On the write lane, so it never reads behind this store's own writes.
   */
  refreshOutbox?(exclude: () => ReadonlySet<string>): Promise<boolean>;
  /**
   * Decide against the current calendar outbox row, then publish it after the transaction commits.
   * The callback returns undefined to leave it alone, or null to remove it.
   */
  decideCalendarRow(id: string, decide: CalendarDecision, receipt?: CalendarSettlement): Promise<boolean>;
  /** A persistent calendar queue can be shared independently of the mail outbox. */
  readonly calendarClaims?: boolean;
  /** Reconcile the account's calendar outbox from disk on the mirror write lane. */
  refreshCalendarOutbox?(now: number): Promise<boolean>;
  /** {@link decideOutboxRow} over the disk row, inside one write transaction. */
  decideOutboxRow?(id: string, act: OutboxRowAct): Promise<OutboxRowVerdict>;
  /**
   * HARD-DELETE EVERY RECORD CARRYING EXACTLY `seq` — the abandoned-snapshot-prefix sweep. A snapshot stamps every
   * row it emits with the SAME `seq` (its `asOfSeq`), so one seq value names one snapshot's output exactly. That
   * makes "drop the prefix a previous, abandoned bootstrap left behind" expressible as a single predicate over the
   * mirror rather than as a list somebody has to have kept — which is the point, because the list would itself be
   * in-memory state that a crash destroys. `seq` must be greater than zero and this refuses otherwise: CLIENT-LOCAL
   * records live at seq 0 ({@link MirrorStore.putLocal}), and the durable outbox is one of them. A sweep that
   * accepted 0 would delete the user's queued intents to clean up after a failed bootstrap. Returns how many records
   * went, INCLUDING the cascaded bodies, so a caller can assert the sweep did something rather than assume it.
   */
  pruneBySeq(seq: number): Promise<number>;
  /**
   * DID THIS MIRROR PUT THAT ROW DOWN — the ONE question the reader cannot answer. `get` is
   * `undefined` for both absences and they mean opposite things: a TOMBSTONE (`entity: null`,
   * {@link prune}'s note) is this device's record that the row is GONE; NO RECORD AT ALL is what
   * a prune leaves and says only that the window stopped keeping it. Settling a confirmed
   * deletion on absence alone settles it against an eviction.
   *
   * Reads the record and nothing else — no recent-tombstone ledger, so the bound is the mirror's
   * own. `false` for a live row and for one this mirror never held.
   */
  isTombstoned(type: string, id: string): boolean;
  /** Discard all local state and reset the cursor to "0" (410 re-bootstrap, §3.2). */
  resetForBootstrap(): Promise<void>;
  /** Overwrite the in-memory cursor (dev/test only — e.g. forcing a 410 path). */
  forceCursor(cursor: Cursor): void;
  /** Live entities keyed "type:id", tombstones dropped — the convergence oracle view. */
  snapshot(): Map<string, unknown>;
  /**
   * The RAW record, tombstone included — the one read that can tell "this row was deleted" from
   * "this mirror never held it". {@link get} folds both into `undefined`, and the difference is
   * load-bearing: a delete writes `entity: null` at the deleting seq, while {@link prune} removes
   * the record outright, so an ABSENT record is a row outside this device's window and says
   * nothing about the server. Anything that acts on "gone" reads this and never mere absence.
   */
  record(type: string, id: string): MirrorRecord | undefined;
}

export abstract class BaseMirrorStore implements MirrorStore {
  protected readonly records = new Map<string, MirrorRecord>();
  protected readonly meta = new Map<string, unknown>();
  protected cursor: Cursor = "0";
  protected highSeq = 0;
  protected ver = 0;

  /**
   * THE PERSISTENCE CONTRACT — the durable cursor moves only after the page it covers is durably committed. What was
   * wrong: `applyResponse` advanced the in-memory cursor and records, THEN awaited a persist that can fail. IndexedDB
   * makes the single failed flush harmless (page and cursor land in one transaction or neither does); the NEXT one
   * was not — on retry `applyToRecords` refuses the same-seq changes (the seq guard doing its job), the dirty set is
   * empty, and the flush writes the newer cursor over a disk that never received the earlier page's rows. Reload, and
   * the mirror asks `/sync` for changes after a cursor whose rows it does not hold — permanently, since deltas are
   * only sent once. Nothing in memory is ever wrong, which is why no assertion about the reader could see it: the
   * defect is a claim about DISK, visible only after a restart.
   */

  /**
   * The contract: a record applied in memory is UNFLUSHED until a `persist` that carried it has resolved. The
   * unflushed set survives a failed flush and rides the next one, so a cursor is never written without every row it
   * covers in the same transaction. Two consequences: the in-memory cursor is deliberately NOT rolled back on a
   * failed flush — it is what the next `/sync` asks from, memory genuinely holds the page, and rolling it back would
   * re-request a page the seq guard would refuse, which is how the hole was reachable in the first place (what must
   * not run ahead is the DURABLE cursor, and now it cannot). And a repeatedly failing flush accumulates — bounded by
   * the mirror itself, and the alternative is dropping a row on the floor.
   */

  /*
   * The wipe owes the same promise. `resetForBootstrap` cleared memory and then awaited a wipe
   * that can fail: on failure the disk kept the OLD rows while memory was empty, the 410
   * re-bootstrap wrote a fresh cursor over them, and mail the server had deleted came back on
   * the next restart and stayed. So a failed wipe is REMEMBERED (`wipeOwed`) and retried ahead
   * of the next flush; until it succeeds nothing is written at all — the safe direction, since
   * a mirror that cannot clear itself must not advance past the state it failed to clear.
   */

  /** Records applied in memory whose flush has not yet resolved, newest per key. */
  private readonly unflushed = new Map<string, MirrorRecord>();
  /** Meta entries in the same state. */
  private readonly unflushedMeta = new Map<string, unknown>();
  /** The cursor waiting to become durable, or `null` when the durable one is current. */
  private unflushedCursor: Cursor | null = null;
  /** A `wipe()` that was asked for and did not complete. Nothing may be written while it stands. */
  private wipeOwed = false;

  /** Until the write lands, this copy may be the only readable one. */
  protected pendingWrite(key: string): boolean {
    return this.wipeOwed || this.unflushed.has(key);
  }

  /** The seq-0 rows an owed wipe must carry back through — see {@link resetForBootstrap}. */
  private wipeKeep: MirrorRecord[] = [];

  /**
   * HYDRATE FROM STORAGE, AND DROP THE CARRY THE OLD MEMORY OWED. A TEMPLATE METHOD, and the clearing is the whole of
   * it. The carry-forward contract above keeps a failed page's rows in `unflushed` so the next flush takes them with
   * the cursor — correct while memory holds those rows. `readPersisted()` REPLACES memory from disk, so the carried
   * cursor now names a page this store no longer has: the identity sweep in `flush` drops the rows (memory has
   * disowned them) and would then write the cursor alone, past a page disk never received. Unreachable today — the
   * engine's single-flight hydrates once, before its first drain — and the clearing is what keeps it so if that ever
   * changes.
   */
  async load(): Promise<void> {
    await this.readPersisted();
    // Older mirrors still carry quoted header names. Only the in-memory view changes.
    for (const record of this.records.values()) {
      if (record.type !== "message" || !record.entity) continue;
      const message = record.entity as EngineMessage;
      const from = message.from && cleanPerson(message.from);
      const to = message.to && cleanPeople(message.to);
      const cc = message.cc && cleanPeople(message.cc);
      const sentBcc = message.sentBcc && cleanPeople(message.sentBcc);
      if (from !== message.from || to !== message.to || cc !== message.cc || sentBcc !== message.sentBcc) {
        record.entity = { ...message, from, to, cc, ...(sentBcc && { sentBcc }) };
      }
    }
    // HYDRATION REPLACED THE RECORDS WHOLESALE, so EVERY type moved — the wipe's own stamp rule.
    // `readPersisted` bumps `ver` without naming types, and every stamp-keyed derivation (the
    // shell's `useDerivedVersion`, the selectors' date-order cache) then reads a full mirror as
    // still empty until the next real write: INCIDENT-021, three piles asserting "Nothing here"
    // over thousands of hydrated rows, healed only when new mail happened to arrive.
    this.stampAll();
    this.unflushed.clear();
    this.unflushedMeta.clear();
    this.unflushedCursor = null;
    // A claim a mirror kept over a letter it already holds as deleted — written before the
    // cascade below existed — leaves at the first load. A failed write rides the next flush.
    const healed = [...this.cascadeGoneLetterClaims(null), ...forgetBusyCalendarDetails(this.records, null)];
    if (healed.length > 0) await this.flush(healed, null, []).catch(() => undefined);
  }

  /** Read persisted state into `records`/`meta`/`cursor`. Reached only through {@link load}. */
  protected abstract readPersisted(): Promise<void>;
  /** Flush a dirty set + (optionally) the new cursor + meta entries atomically. */
  protected abstract persist(
    dirty: MirrorRecord[],
    cursor: Cursor | null,
    metaEntries: Array<[string, unknown]>,
  ): Promise<void>;
  /** Drop ALL persisted state. */
  /** `keep` are the seq-0 rows that must survive the clear, written inside the same transaction. */
  protected abstract wipe(keep?: MirrorRecord[]): Promise<void>;
  /**
   * HARD-DELETE persisted records by "type:id" key — the persistence half of {@link prune}.
   *
   * Separate from `persist` because it is the one write in this class that REMOVES rather than
   * upserts, and folding it into the dirty-set flush would mean encoding "gone" as a sentinel
   * record that every reader would then have to know about. It carries no cursor and no meta on
   * purpose: a prune must never be able to move the sync cursor.
   */
  protected abstract purge(keys: string[]): Promise<void>;

  /** A disk-only loading marker is never a local write to carry through a wipe. */
  protected discardResidents(): void {}

  /**
   * The persistence half of {@link BaseMirrorStore.commitLocal} — ONE transaction, all of it or
   * none. Mirrors the `persist`/`purge` split; unlike either, it must not publish anything to
   * memory (its caller does that, and only on success).
   */
  protected abstract transact(puts: MirrorRecord[], deletes: string[]): Promise<void>;

  getCursor(): Cursor {
    return this.cursor;
  }

  /**
   * THE ONE WRITE PATH — see the persistence contract above. Everything that persists goes through here rather than
   * calling `persist` directly, because the carry-forward is only a contract if there is no second door. On success
   * only the entries THIS flush actually wrote are retired, matched by IDENTITY rather than by key. **That last part
   * is defence in depth and is labelled as such rather than counted as coverage.** Every flush adds its records and
   * captures its batch with only `settleWipe` between them, so a concurrent apply is captured by its own flush and a
   * key-wise delete would lose nothing today — mutating it reddens nothing, which is written here rather than left
   * for somebody to find and read as a tested guard. It stays because it makes "a flush retires exactly what it
   * wrote" true LOCALLY, without a reader having to trace which awaits sit between the add and the capture.
   */

  /**
   * That trace is what a future edit will get wrong.
   */
  private async flush(
    dirty: MirrorRecord[],
    cursor: Cursor | null,
    metaEntries: Array<[string, unknown]>,
  ): Promise<void> {
    for (const rec of dirty) this.unflushed.set(recordKey(rec.type, rec.id), rec);
    for (const [k, v] of metaEntries) this.unflushedMeta.set(k, v);
    if (cursor !== null) this.unflushedCursor = cursor;
    if (this.unflushed.size === 0 && this.unflushedMeta.size === 0 && this.unflushedCursor === null) {
      // Still settle an owed wipe: a reset with nothing to write afterwards must not leave the
      // old database standing because the next caller happened to have no rows.
      await this.settleWipe();
      return;
    }
    await this.settleWipe();
    /**
     * AN UNFLUSHED RECORD IS WRITTEN ONLY WHILE IT IS STILL *THE* RECORD IN MEMORY. The carry-forward's own failure
     * mode, and it is not hypothetical: `load()` REPLACES `this.records` from disk, and `resetForBootstrap` empties
     * it. A carried record from before either one is a row memory has since disowned, and writing it back would
     * resurrect it on disk while the reader shows it gone — the exact inversion of the defect this contract closes.
     * Identity is the right test rather than presence: every writer here (`applyToRecords`, the body cascade,
     * `putLocal`) leaves the object it produced AS the map's value, so a key whose value is no longer this object has
     * been superseded by a newer apply — which flushed itself — or dropped.
     */
    for (const [key, rec] of [...this.unflushed]) {
      if (this.records.get(key) !== rec) this.unflushed.delete(key);
    }
    const batch = [...this.unflushed.entries()];
    const metaBatch = [...this.unflushedMeta.entries()];
    const batchCursor = this.unflushedCursor;
    try {
      await this.persist(batch.map(([, r]) => r), batchCursor, metaBatch);
    } catch (err) {
      if (!(err instanceof MirrorGenerationChanged)) throw err;
      await this.adoptWipedBaseline();
      return;
    }
    for (const [key, rec] of batch) {
      if (this.unflushed.get(key) === rec) this.unflushed.delete(key);
    }
    for (const [key, val] of metaBatch) {
      if (this.unflushedMeta.get(key) === val) this.unflushedMeta.delete(key);
    }
    if (this.unflushedCursor === batchCursor) this.unflushedCursor = null;
  }

  /**
   * A WIPE THAT DID NOT HAPPEN IS OWED, NOT FORGOTTEN.
   *
   * Retried ahead of every flush and re-thrown on failure, so a store that cannot clear itself
   * writes nothing at all rather than writing a fresh cursor over rows it meant to delete.
   */
  private async settleWipe(): Promise<void> {
    if (!this.wipeOwed) return;
    await this.wipe(this.wipeKeep);
    this.wipeOwed = false;
    this.wipeKeep = [];
  }

  /**
   * Another tab wiped the database under us — adopt its baseline instead of writing over it. The mirror is per
   * ACCOUNT, not per tab: a `410` in tab A calls {@link resetForBootstrap} and empties the shared database while tab
   * B's memory still holds the whole mirror and a cursor at, say, seq 9 000. Tab B's next flush would write its dirty
   * page AND that cursor onto the wiped baseline: a handful of rows under a cursor claiming nine thousand seqs, a
   * permanent hole (`/sync` sends a delta once), and a truncated mailbox that looks healthy. It is the same defect as
   * arm 1 — the cursor advancing on an intent rather than a fact — falsified by another process instead of a failed
   * write, and no in-memory answer exists: nothing in tab B's memory is wrong.
   */

  /**
   * So the fence lives in the WRITE TRANSACTION (a generation stamp read where the write happens, {@link
   * MirrorGenerationChanged}) — the only place the tabs are serialized.
   */

  /**
   * Recovery is not an error: the disk is now a fresh mirror at cursor "0" and tab A is already re-bootstrapping it,
   * so the honest thing for tab B is to BE that mirror — drop the disowned state, present itself as cold, let its
   * next drain re-bootstrap. Reporting a write failure would be false (nothing failed), and rolling back only the
   * cursor is arm 1 from the other side. The client-local records survive, and that is the one carve-out: they live
   * at seq 0 ({@link MirrorStore.putLocal}) and the durable outbox is one of them — a wipe is a statement about the
   * CURSOR, never about the user's queued intents, the same rule the engine's own `410` branch writes down. They are
   * re-persisted onto the new baseline, so a kill right after the fence still finds them on the next boot; a failed
   * re-persist leaves them in the unflushed set for the next flush — the contract above doing its job.
   */
  private async adoptWipedBaseline(): Promise<void> {
    this.discardResidents();
    const kept: MirrorRecord[] = [];
    for (const [key, rec] of [...this.records]) {
      // These writes commit before publication. The shared disk already has the current state.
      if (isCalendarQueueType(rec.type) || isSharedDraftReceipt(rec.type)) continue;
      if (rec.seq === 0) kept.push(rec);
      else this.records.delete(key);
    }
    this.meta.clear();
    this.unflushedMeta.clear();
    this.unflushedCursor = null;
    for (const [key, rec] of [...this.unflushed]) {
      if (this.records.get(key) !== rec) this.unflushed.delete(key);
    }
    this.cursor = "0";
    this.highSeq = 0;
    this.ver++;
    this.stampAll();
    if (kept.length === 0) return;
    // EVERY kept record goes back, not merely the ones whose flush had not resolved. That
    // distinction is the whole of the outbox case: a verb written before the wipe was flushed
    // successfully and retired from the unflushed set, so it exists ONLY in this process's
    // memory now that the database it was written to has been emptied. Re-marking them unflushed
    // is what makes a second failure here harmless — they ride the next flush like anything else.
    for (const rec of kept) this.unflushed.set(recordKey(rec.type, rec.id), rec);
    const batch = [...this.unflushed.entries()];
    try {
      await this.persist(batch.map(([, r]) => r), null, []);
    } catch {
      return; // still unflushed; the next flush carries them (the carry-forward contract)
    }
    for (const [key, rec] of batch) {
      if (this.unflushed.get(key) === rec) this.unflushed.delete(key);
    }
  }

  forceCursor(cursor: Cursor): void {
    this.cursor = cursor;
  }

  maxSeq(): number {
    return this.highSeq;
  }

  version(): number {
    return this.ver;
  }

  get<T = unknown>(type: string, id: string): T | undefined {
    const rec = this.records.get(recordKey(type, id));
    return rec && rec.entity !== null ? (rec.entity as T) : undefined;
  }

  /** See {@link MirrorStore.isTombstoned} — the record, read straight, nothing remembered. */
  isTombstoned(type: string, id: string): boolean {
    const rec = this.records.get(recordKey(type, id));
    return rec !== undefined && rec.entity === null;
  }

  /**
   * PER-TYPE BUCKETS, REBUILT LAZILY ONCE PER VERSION — `list`/`entries` used to walk EVERY record for EVERY query,
   * so on a mailbox tens of thousands deep a `list("tag")` over three tags cost a whole-mirror pass, and one render's
   * dozen small-type queries cost a dozen of them. One walk per version builds every type's bucket; each call then
   * copies its own bucket only (a fresh array per call — callers sort the result in place, and that contract predates
   * this cache). Keyed on `ver`, which every write path that MOVES A RECORD bumps — a record write between two reads
   * of the same version cannot exist, so a bucket can never serve stale rows. "Every write path already bumps" is
   * what this used to say, and it is no longer true: `setMeta` writes without bumping, and `applyResponse` bumps only
   * when its dirty set is non-empty.
   */

  /**
   * Neither weakens the invariant this cache needs, because the invariant is about RECORDS. Meta lives in its own map
   * and `bucketsOf` never reads it; a page that applied no changes left every record exactly where it was. The
   * distinction is worth keeping sharp: anything that adds, removes or replaces a `MirrorRecord` must bump, and
   * nothing else has to.
   */
  private typeBuckets: { v: number; byType: Map<string, MirrorRecord[]> } | null = null;

  /**
   * WHICH TYPE LAST MOVED, AND AT WHICH VERSION — {@link EntityReader.stampOf}'s record.
   *
   * Written beside every `ver++` rather than derived from the buckets: a bucket rebuild is the
   * O(mailbox) pass this exists to avoid asking for, so a stamp computed from one would cost
   * exactly what it saves. Absent from the map means "no record of this type has ever moved",
   * which reads as the wipe floor below.
   */
  private typeStamp = new Map<string, number>();
  /**
   * The floor every stamp answers at least. A wipe moves EVERY type — including the ones
   * holding no rows, which the map cannot name — so it raises this rather than enumerating.
   */
  private allStamp = 0;

  /** Record that these types moved. Called AFTER `this.ver++`, so it stamps the new version. */
  protected stampTypes(types: Iterable<string>): void {
    for (const t of types) this.typeStamp.set(t, this.ver);
  }

  /** Every type moved — the wipe's stamp. Called after `this.ver++`, like {@link stampTypes}. */
  private stampAll(): void {
    this.allStamp = this.ver;
  }

  stampOf(type: string): number {
    const own = this.typeStamp.get(type) ?? 0;
    return own > this.allStamp ? own : this.allStamp;
  }

  stampExcept(ignore: readonly string[]): number {
    let out = this.allStamp;
    for (const [type, at] of this.typeStamp) {
      if (at > out && !ignore.includes(type)) out = at;
    }
    return out;
  }

  private bucketsOf(type: string): MirrorRecord[] {
    if (this.typeBuckets === null || this.typeBuckets.v !== this.ver) {
      /* TIMED, because this is the O(mailbox) pass and nothing measured it. On the large mailbox
         the incident came from it ran 180–236 ms, and it runs once per version bump — the
         shell's five-minute `ui_vitals` line reports the worst one and how many bumps asked for
         it. The clock is read twice per REBUILD, never per call. */
      const done = beginDerive();
      const byType = new Map<string, MirrorRecord[]>();
      for (const rec of this.records.values()) {
        if (rec.entity === null) continue;
        const arr = byType.get(rec.type);
        if (arr) arr.push(rec);
        else byType.set(rec.type, [rec]);
      }
      this.typeBuckets = { v: this.ver, byType };
      noteMirrorMessages(byType.get("message")?.length ?? 0);
      done?.();
    }
    return this.typeBuckets.byType.get(type) ?? [];
  }

  list<T = unknown>(type: string): T[] {
    return this.bucketsOf(type).map((rec) => rec.entity as T);
  }

  entries<T = unknown>(type: string): Array<{ id: string; entity: T; seq: number }> {
    return this.bucketsOf(type).map((rec) => ({ id: rec.id, entity: rec.entity as T, seq: rec.seq }));
  }

  getMeta<T = unknown>(key: string): T | undefined {
    return this.meta.get(key) as T | undefined;
  }

  /**
   * A meta write is not an entity change, so it does not bump {@link version}. `version()` is the stamp that says a
   * derived cache is stale, and every consumer derives over entities: the shell re-runs `consentPartition`, the
   * projection and all four pile selectors when it moves, and `messagesByDateDesc` drops its shared order. The
   * namespace is three keys — `LAST_DRAIN_AT_META` for {@link OhmailEngine.freshness} and the stale-resume verdict,
   * `SNAPSHOT_PREFIX_SEQ_META` for the bootstrap's bookkeeping, `RECEIVED_MESSAGES_META` for how much mail this
   * reader has taken in — and `idb.ts`/`sql-store.ts` keep their internal keys out of it so a selector cannot reach one.
   */

  /**
   * The cost of bumping was measured: `drain()` stamps the completion time after EVERY drain, including the common
   * empty one, so an idle desktop window over a large mailbox re-derived and re-rendered the entire mirror every
   * eight seconds to record a timestamp nothing on screen reads through this stamp.
   */

  /**
   * "Nothing reads meta" was never the reason: a reader may read `getMeta(LAST_DRAIN_AT_META)`
   * directly. What matters is that it does not derive that value THROUGH `version()`. The
   * freshness label is likewise unaffected: the drain announces its settle with its own
   * `notify()`, and `useFreshness` subscribes to notifies rather than to this number, so "as of
   * 14:32 · catching up" still clears at the settle.
   */
  async setMeta(key: string, value: unknown): Promise<void> {
    this.meta.set(key, value);
    await this.flush([], null, [[key, value]]);
  }

  /**
   * A deleted — or newly protected — message sheds its hydrated body. `message_body` is
   * client-local, so `/sync` can never delete or overwrite one; the flip side is that nothing
   * else will remove one either, so two transitions must cascade here or the raw text sits in
   * IndexedDB (and the local search index) unreferenced: a `message` DELETE — the full text of a
   * deleted message would otherwise survive forever, against the promise that a person's mail is
   * theirs to delete — and a message that BECOMES PROTECTED, where a body cached while the
   * message was ordinary is the raw secret sensitive mail is stored redacted to avoid
   * (`hydrateBody` refuses to cache one going forward; this purges one already cached).
   */

  /**
   * The protected test reads the POST-APPLY mirror state — this runs after `applyToRecords` has
   * mutated the map — so a replayed or older-seq update that did not win cannot trigger a purge,
   * and no false `message` delete is emitted (the DTO stays; only the local body goes). The
   * cascade is structural rather than a cleanup somebody runs: the tombstones join the page's
   * own dirty set and land in the SAME `persist` flush — the atomicity contract §3.3 step 3
   * already gives the cursor. One pass over the changes, touching the map only for ids with a
   * live body; the ordinary drain allocates nothing.
   */
  private cascadeLocalDeletes(changes: SyncChange[], applied: MirrorRecord[]): MirrorRecord[] {
    // ONLY CHANGES THAT WON THE SEQ GUARD MAY CASCADE. `applied` is `applyToRecords`' own dirty
    // set, and the accepted change for a key is exactly the one whose seq the applied record now
    // carries — an equal-seq mutation echo or an out-of-order replay was REFUSED there, and a
    // cascade that read the raw page anyway would purge a body for a change that changed
    // nothing, violating the idempotent-apply contract (rehydrate between the
    // optimistic echo and the sync replay, and the replay deleted the fresh body again).
    const acceptedSeq = new Map<string, number>();
    for (const r of applied) acceptedSeq.set(recordKey(r.type, r.id), r.seq);
    const out: MirrorRecord[] = [];
    for (const ch of changes) {
      if (ch.type !== "message") continue;
      if (acceptedSeq.get(recordKey("message", ch.id)) !== ch.seq) continue;
      const key = recordKey("message_body", ch.id);
      const held = this.records.get(key);
      if (!held || held.entity === null) continue;
      // A delete always sheds the body. A non-delete sheds it in exactly two cases, both read from the mirror rather
      // than the raw delta:
      // · the message is now PROTECTED — a cached body flipped sensitive must not survive;

      // · the cached body is a RESTORABLE husk (mail 0065) — `junk_filed`/`expunged`/`storage_cap` records are
      //   terminal on the client ("ready", never re-asked), but the SERVER can refill all three: a message restored
      //   from the provider's Junk/Trash, or a letter the storage refill gave its text back once there was room,
      //   announces itself with the very message change in hand. Shedding the husk here is the invalidation signal —
      //   the next open re-fetches and finds either the restored body or the same husk again.
      if (ch.op !== "delete") {
        const cached = held.entity as { state?: string; withheld?: string | null };
        const withheldHusk = cached.state === "ready"
          && (cached.withheld === "junk_filed" || cached.withheld === "expunged" || cached.withheld === "storage_cap");
        if (!withheldHusk && !isProtectedMessage(this.get<EngineMessage>("message", ch.id))) continue;
      }
      const tombstone: MirrorRecord = { type: "message_body", id: ch.id, seq: 0, entity: null };
      this.records.set(key, tombstone);
      out.push(tombstone);
    }
    return out;
  }

  /** A removed calendar connection or calendar takes what hangs on it (`calendar-cascade.ts`). */
  private cascadeCalendarRemovals(applied: MirrorRecord[]): MirrorRecord[] {
    const out: MirrorRecord[] = [];
    cascadeCalendarRemoval(this.records, applied, (rec, seq) => {
      const next: MirrorRecord = { type: rec.type, id: rec.id, seq: rec.seq === 0 ? 0 : Math.max(rec.seq, seq), entity: null };
      this.records.set(recordKey(rec.type, rec.id), next);
      out.push(next);
    });
    return out;
  }

  /**
   * A MAILBOX THE SERVER NO LONGER HOLDS TAKES EVERYTHING KEYED BY IT — the receipt's cascade, on
   * ONE `mailbox` delete. STRUCTURAL, not a list of types: pass one takes every record naming the
   * removed mailbox in `mailboxId`; pass two takes what hangs off those messages (a `messageId`,
   * or an id that IS one — `message_body`, `message_state`). Threads are deliberately NOT reachable
   * — account-scoped, and one conversation can hold a sibling mailbox's messages, so the server's
   * own wipe leaves them standing too. Tombstoned in the page's own dirty set so removal and cursor
   * turn durable in ONE flush; a record keeps the HIGHER of its seq and the receipt's, and a
   * client-local row (seq 0) stays at 0.
   */
  private cascadeMailboxRemoval(applied: MirrorRecord[]): MirrorRecord[] {
    /* ONLY A RECEIPT THAT WON THE SEQ GUARD — `applied` is `applyToRecords`' own dirty set, so a
       replayed page whose delete was refused there cascades nothing. */
    const removed = new Map<string, number>();
    for (const r of applied) {
      if (r.type === MAILBOX_TYPE && r.entity === null) removed.set(r.id, r.seq);
    }
    if (removed.size === 0) return [];

    const out: MirrorRecord[] = [];
    const goneMessages = new Set<string>();
    const tombstone = (rec: MirrorRecord, seq: number): void => {
      const next: MirrorRecord = {
        type: rec.type, id: rec.id,
        seq: rec.seq === 0 ? 0 : Math.max(rec.seq, seq),
        entity: null,
      };
      this.records.set(recordKey(rec.type, rec.id), next);
      out.push(next);
    };

    for (const rec of [...this.records.values()]) {
      if (rec.entity === null) continue;
      const owner = (rec.entity as { mailboxId?: unknown }).mailboxId;
      if (typeof owner !== "string") continue;
      const seq = removed.get(owner);
      if (seq === undefined) continue;
      /* WRITTEN AFTER THE RECEIPT — a draft the standalone removal keeps is re-sent at a later seq
         (`local-mirror.ts#wipeLocalMirror`), maybe in this same page. Seq 0 rows still go. */
      if (rec.seq > seq) continue;
      if (rec.type === "message") goneMessages.add(rec.id);
      tombstone(rec, seq);
    }
    if (goneMessages.size === 0) return out;

    /* The seq every dependent is tombstoned at: the highest receipt in this page. A dependent
       belongs to exactly one message, and that message belongs to exactly one removed mailbox, so
       any receipt in the page dates it — taking the highest keeps the guard monotone. */
    let at = 0;
    for (const seq of removed.values()) if (seq > at) at = seq;
    for (const rec of [...this.records.values()]) {
      if (rec.entity === null || rec.type === "message") continue;
      const named = (rec.entity as { messageId?: unknown }).messageId;
      const owns = typeof named === "string" ? named : rec.id;
      if (!goneMessages.has(owns)) continue;
      tombstone(rec, at);
    }
    return out;
  }

  /**
   * A CONVERSATION WHOSE LAST LETTER LEFT LEAVES WITH IT. The server keeps a thread row when its
   * only message is expunged, so the mirror kept its subject and participants with nothing to
   * render. Read BEFORE the page applies (the delete erases `threadId`): the thread of each
   * message a delete names. After it, a thread leaves when every id it names is a TOMBSTONE here,
   * a confirmed deletion; an id with no record is an eviction or outside the window, and keeps it.
   */
  private threadsOfDeletes(changes: SyncChange[]): Set<string> | null {
    let out: Set<string> | null = null;
    for (const ch of changes) {
      if (ch.type !== "message" || ch.op !== "delete") continue;
      const held = this.records.get(recordKey("message", ch.id))?.entity as { threadId?: unknown } | null | undefined;
      if (typeof held?.threadId === "string") (out ??= new Set()).add(held.threadId);
    }
    return out;
  }

  /**
   * See {@link threadsOfDeletes}. A thread this page wrote is asked too, so the order the two
   * facts arrive in does not decide; the tombstone takes the highest seq among the thread and
   * the letters it names, which is what a replay or a shuffled stream converges on.
   */
  private cascadeEmptiedThreads(deleted: Set<string> | null, applied: MirrorRecord[]): MirrorRecord[] {
    let candidates = deleted;
    for (const r of applied) if (r.type === "thread" && r.entity !== null) (candidates ??= new Set()).add(r.id);
    if (candidates === null) return [];
    const out: MirrorRecord[] = [];
    for (const id of candidates) {
      const key = recordKey("thread", id);
      const rec = this.records.get(key);
      const named = (rec?.entity as { messageIds?: unknown } | null | undefined)?.messageIds;
      if (!rec || !Array.isArray(named) || named.length === 0) continue;
      let seq = rec.seq;
      const allGone = named.every((m) => {
        const gone = typeof m === "string" ? this.records.get(recordKey("message", m)) : undefined;
        if (gone === undefined || gone.entity !== null) return false;
        seq = Math.max(seq, gone.seq);
        return true;
      });
      if (!allGone) continue;
      const next: MirrorRecord = { type: "thread", id, seq, entity: null };
      this.records.set(key, next);
      out.push(next);
    }
    return out;
  }

  /**
   * A LETTER THAT LEFT TAKES ITS PILE CLAIM WITH IT. The server keeps a letter's `message_states`
   * row when it tombstones the letter, so a letter that comes back returns to its pile; the
   * mirror kept the standalone record as well, and the piles filed it with no letter — a row
   * titled by its id, counted on the rail. A claim whose letter is a TOMBSTONE here goes, at the
   * higher of the two seqs; an absent letter is an eviction or one not yet arrived, and keeps it.
   * `scope` names the letters a page touched (a delete, or a claim written), `null` asks of all;
   * a page that deleted no letter asks only the claims it wrote, never the whole mirror.
   */
  private cascadeGoneLetterClaims(
    scope: ReadonlySet<string> | null, written: readonly MirrorRecord[] | null = null,
  ): MirrorRecord[] {
    if (scope !== null && scope.size === 0) return [];
    const out: MirrorRecord[] = [];
    const rows = written === null ? this.records.values() : written;
    for (const rec of rows) {
      if (rec.type !== "message_state" || rec.entity === null) continue;
      const key = recordKey(rec.type, rec.id);
      if (this.records.get(key) !== rec) continue;
      const named = (rec.entity as { messageId?: unknown }).messageId;
      const letter = typeof named === "string" ? named : rec.id;
      if (scope !== null && !scope.has(letter)) continue;
      const held = this.records.get(recordKey("message", letter));
      if (held === undefined || held.entity !== null) continue;
      const seq = rec.seq === 0 ? 0 : Math.max(rec.seq, held.seq);
      const next: MirrorRecord = { type: rec.type, id: rec.id, seq, entity: null };
      this.records.set(key, next);
      out.push(next);
    }
    return out;
  }

  /** {@link cascadeGoneLetterClaims} over one page: the letters it deleted or wrote a claim for. */
  private claimsOfGoneLetters(applied: MirrorRecord[]): MirrorRecord[] {
    const scope = new Set<string>();
    let deleted = false;
    for (const r of applied) {
      if (r.type === "message" && r.entity === null) { scope.add(r.id); deleted = true; }
      if (r.type !== "message_state" || r.entity === null) continue;
      const named = (r.entity as { messageId?: unknown }).messageId;
      scope.add(typeof named === "string" ? named : r.id);
    }
    return this.cascadeGoneLetterClaims(scope, deleted ? null : applied);
  }

  async applyChanges(changes: SyncChange[]): Promise<void> {
    const threads = this.threadsOfDeletes(changes);
    const applied = applyToRecords(this.records, changes);
    const dirty = [
      ...applied, ...this.cascadeLocalDeletes(changes, applied), ...this.cascadeMailboxRemoval(applied),
      ...this.cascadeCalendarRemovals(applied), ...forgetBusyCalendarDetails(this.records, applied),
      ...this.cascadeEmptiedThreads(threads, applied), ...this.claimsOfGoneLetters(applied),
    ];
    this.highSeq = Math.max(this.highSeq, maxSeqOf(changes));
    if (dirty.length > 0) {
      this.ver++;
      this.stampTypes(dirty.map((r) => r.type));
      await this.flush(dirty, null, []);
    }
  }

  /**
   * See {@link MirrorStore.commitLocal}. Write, THEN publish.
   *
   * `settleWipe()` first, for the reason `flush` does it: nothing may be written while an owed
   * wipe stands, or the write lands on a baseline that is about to be cleared.
   */
  /**
   * The durable-write lane: `commitLocal` and `resetForBootstrap` never interleave. They are the store's two
   * write-then-publish operations and they contradict each other — a reset decides which rows survive by reading
   * `records`, and a commit does not appear in `records` until its transaction has committed. Run concurrently: a
   * send's `commitLocal` opens its transaction; a 410 makes `resetForBootstrap` snapshot `records`, which does not
   * hold the send; the commit lands and publishes; the wipe re-puts only its snapshot — the send's row is gone from
   * disk while `putOutbox` already answered success, and a kill before the server's answer lets the next press mint a
   * fresh key and deliver twice. Sequencing is the fix rather than re-reading before the clear, because a re-read
   * only narrows the window; ordering removes it. Whichever runs first, the other sees a settled world.
   */

  /**
   * Same promise-chain shape as the engine's outbox lane: callers queue rather than being refused.
   */
  private writeChain: Promise<unknown> = Promise.resolve();

  private serializeWrite<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(fn, fn);
    this.writeChain = run.then(() => undefined, () => undefined);
    return run;
  }

  async commitLocal(
    puts: ReadonlyArray<{ type: string; id: string; entity: unknown }>,
    deletes: ReadonlyArray<{ type: string; id: string }>,
  ): Promise<void> {
    if (puts.length === 0 && deletes.length === 0) return;
    return this.serializeWrite(() => this.commitLocalInner(puts, deletes));
  }

  private async commitLocalInner(
    puts: ReadonlyArray<{ type: string; id: string; entity: unknown }>,
    deletes: ReadonlyArray<{ type: string; id: string }>,
  ): Promise<void> {
    const recs: MirrorRecord[] = puts.map((p) => {
      const rec: MirrorRecord = { type: p.type, id: p.id, seq: 0, entity: p.entity };
      return rec;
    });
    await this.settleWipe();
    // The persistence FIRST, and nothing touched until it resolves. A rejection therefore leaves
    // this store exactly as it was — no record, no version bump, nothing in `unflushed` for a
    // later flush to carry to disk behind the caller's back.
    await this.transact(recs, deletes.map((d) => recordKey(d.type, d.id)));
    for (const rec of recs) this.records.set(recordKey(rec.type, rec.id), rec);
    for (const d of deletes) this.records.delete(recordKey(d.type, d.id));
    this.ver++;
    this.stampTypes([...recs.map((r) => r.type), ...deletes.map((d) => d.type)]);
  }

  /**
   * ADOPT THE OUTBOX ENTRIES A DEAD OWNER LEFT — see {@link MirrorStore.adoptOrphanedOutbox}. Serialized with every
   * other local write, and memory learns only what the disk's own transaction took.
   */
  async adoptOrphanedOutbox(
    me: string, live: ReadonlySet<string>, exclude: ReadonlySet<string>,
  ): Promise<unknown[]> {
    return this.serializeWrite(async () => {
      await this.settleWipe();
      let taken: MirrorRecord[];
      try {
        taken = await this.adoptOrphans(me, live, exclude);
      } catch (err) {
        // Another tab wiped the disk under this store: take its baseline, as a flush would, and ask once more.
        if (!(err instanceof MirrorGenerationChanged)) throw err;
        await this.adoptWipedBaseline();
        taken = await this.adoptOrphans(me, live, exclude);
      }
      for (const rec of taken) this.records.set(recordKey(rec.type, rec.id), rec);
      if (taken.length > 0) {
        this.ver++;
        this.stampTypes([OUTBOX_TYPE]);
      }
      return taken.map((r) => r.entity);
    });
  }

  /** The disk's half of {@link adoptOrphanedOutbox}. A store no other engine shares adopts nothing. */
  protected async adoptOrphans(
    _me: string, _live: ReadonlySet<string>, _exclude: ReadonlySet<string>,
  ): Promise<MirrorRecord[]> {
    return [];
  }

  /** The shared disk's notice channel; a store no other window opens has none. */
  outboxNotices(): OutboxNotices | null {
    return null;
  }

  /**
   * FOLLOW THE DISK — see {@link MirrorStore.refreshOutbox}. Only the outbox's two key ranges are
   * read, never the mirror, and memory moves (with one stamp) only when a row differs.
   */
  async refreshOutbox(exclude: () => ReadonlySet<string>): Promise<boolean> {
    return this.serializeWrite(async () => {
      const disk = await this.readOutboxRange();
      if (disk === null) return false;
      const held = exclude();
      const keep = (rec: { type: string; id: string }): boolean => !(rec.type === OUTBOX_TYPE && held.has(rec.id));
      const onDisk = new Map<string, MirrorRecord>();
      // A row this store has evicted and not yet purged is not read back: its delete is queued behind this.
      for (const rec of disk) if (keep(rec) && !this.outboxEvicting.has(recordKey(rec.type, rec.id))) onDisk.set(recordKey(rec.type, rec.id), rec);
      return this.reconcileOutboxRows(onDisk, this.records.values(), (key, rec) => isOutboxKey(key) && keep(rec),
        [OUTBOX_TYPE, OUTBOX_ABANDONED_TYPE]);
    });
  }

  async refreshCalendarOutbox(now: number): Promise<boolean> {
    return this.serializeWrite(async () => {
      await this.settleWipe();
      const disk = await this.readCalendarOutboxRange(now);
      const settlements = this.bucketsOf(CALENDAR_SETTLEMENT_TYPE);
      if (disk === null) {
        const expired = settlements.filter((rec) => calendarSettlementExpiry(rec.entity) <= now);
        if (expired.length === 0) return false;
        await this.commitLocalInner([], expired.map(({ id, type }) => ({ id, type })));
        return true;
      }
      const rows = new Map(disk.map((rec) => [recordKey(rec.type, rec.id), rec]));
      return this.reconcileOutboxRows(rows, [...this.bucketsOf(CALENDAR_OUTBOX_TYPE), ...settlements],
        () => true, [CALENDAR_OUTBOX_TYPE, CALENDAR_SETTLEMENT_TYPE]);
    });
  }

  private reconcileOutboxRows(
    disk: ReadonlyMap<string, MirrorRecord>,
    current: Iterable<MirrorRecord>,
    includes: (key: string, rec: MirrorRecord) => boolean,
    types: string[],
  ): boolean {
    let moved = false;
    for (const rec of current) {
      const key = recordKey(rec.type, rec.id);
      if (!includes(key, rec) || disk.has(key)) continue;
      this.records.delete(key);
      moved = true;
    }
    for (const [key, rec] of disk) {
      const mine = this.records.get(key);
      if (mine !== undefined && JSON.stringify(mine.entity) === JSON.stringify(rec.entity)) continue;
      this.records.set(key, rec);
      moved = true;
    }
    if (moved) {
      this.ver++;
      this.stampTypes(types);
    }
    return moved;
  }

  protected async readCalendarOutboxRange(_now: number): Promise<MirrorRecord[] | null> {
    return null;
  }

  /** The disk's outbox rows of both types, or `null` for a store with no disk to read. */
  protected async readOutboxRange(): Promise<MirrorRecord[] | null> {
    return null;
  }

  /**
   * See {@link MirrorStore.decideOutboxRow}. Serialized with every other local write, under the
   * generation fence, and memory learns only what the disk's own transaction wrote.
   */
  async decideOutboxRow(id: string, act: OutboxRowAct): Promise<OutboxRowVerdict> {
    return this.serializeWrite(async () => {
      await this.settleWipe();
      let out: { verdict: OutboxRowVerdict; rec: MirrorRecord | null };
      try {
        out = await this.decideOnDisk(id, act);
      } catch (err) {
        if (!(err instanceof MirrorGenerationChanged)) throw err;
        await this.adoptWipedBaseline();
        out = await this.decideOnDisk(id, act);
      }
      if (out.rec !== null) {
        this.records.set(recordKey(out.rec.type, out.rec.id), out.rec);
        this.ver++;
        this.stampTypes([OUTBOX_TYPE]);
      }
      return out.verdict;
    });
  }

  /** The disk's half of {@link decideOutboxRow}: the verdict and the record written, if any. */
  protected async decideOnDisk(_id: string, _act: OutboxRowAct): Promise<{ verdict: OutboxRowVerdict; rec: MirrorRecord | null }> {
    return { verdict: "gone", rec: null };
  }

  async decideCalendarRow(id: string, decide: CalendarDecision, receipt?: CalendarSettlement): Promise<boolean> {
    return this.serializeWrite(async () => {
      await this.settleWipe();
      const key = recordKey(CALENDAR_OUTBOX_TYPE, id);
      let result: { changed: boolean; rec: MirrorRecord | null };
      try {
        result = await this.decideCalendarOnDisk(id, decide, receipt);
      } catch (err) {
        if (!(err instanceof MirrorGenerationChanged)) throw err;
        await this.adoptWipedBaseline();
        result = await this.decideCalendarOnDisk(id, decide, receipt);
      }
      const prior = this.records.get(key);
      if (result.rec === null) this.records.delete(key);
      else this.records.set(key, result.rec);
      const settled = result.changed && result.rec === null && receipt !== undefined;
      if (settled) {
        const rec = { type: CALENDAR_SETTLEMENT_TYPE, id, seq: 0, entity: receipt };
        this.records.set(recordKey(rec.type, id), rec);
      }
      if (settled || prior?.entity !== result.rec?.entity) {
        this.ver++;
        this.stampTypes(settled ? [CALENDAR_OUTBOX_TYPE, CALENDAR_SETTLEMENT_TYPE] : [CALENDAR_OUTBOX_TYPE]);
      }
      return result.changed;
    });
  }

  protected async decideCalendarOnDisk(
    id: string, decide: CalendarDecision, receipt?: CalendarSettlement,
  ): Promise<{ changed: boolean; rec: MirrorRecord | null }> {
    const prior = this.records.get(recordKey(CALENDAR_OUTBOX_TYPE, id));
    const next = typeof decide === "function" ? decide(prior?.entity ?? null)
      : decide.claim(this.entries(CALENDAR_OUTBOX_TYPE));
    if (next === undefined) return { changed: false, rec: prior ?? null };
    const rec: MirrorRecord = { type: CALENDAR_OUTBOX_TYPE, id, seq: 0, entity: next };
    const puts = next !== null ? [rec] : receipt === undefined ? [] :
      [{ type: CALENDAR_SETTLEMENT_TYPE, id, seq: 0, entity: receipt }];
    await this.transact(puts, next === null ? [recordKey(rec.type, id)] : []);
    return { changed: true, rec: next === null ? null : rec };
  }

  /** See {@link MirrorStore.putLocal} — seq 0, latest wins, never through the seq guard. */
  async putLocal(type: string, id: string, entity: unknown | null): Promise<void> {
    const rec: MirrorRecord = { type, id, seq: 0, entity };
    this.records.set(recordKey(type, id), rec);
    this.ver++;
    this.stampTypes([type]);
    await this.flush([rec], null, []);
  }

  async applyResponse(resp: SyncResponse): Promise<void> {
    const changes = flattenResponse(resp);
    // The body cascade rides in this page's dirty set — see `cascadeLocalDeletes`.
    const threads = this.threadsOfDeletes(changes);
    const applied = applyToRecords(this.records, changes);
    const dirty = [
      ...applied, ...this.cascadeLocalDeletes(changes, applied), ...this.cascadeMailboxRemoval(applied),
      ...this.cascadeCalendarRemovals(applied), ...forgetBusyCalendarDetails(this.records, applied),
      ...this.cascadeEmptiedThreads(threads, applied), ...this.claimsOfGoneLetters(applied),
    ];
    this.highSeq = Math.max(this.highSeq, maxSeqOf(changes));
    this.cursor = resp.cursor;
    /**
     * THE VERSION MOVES FOR ROWS, NOT FOR THE CURSOR — {@link applyChanges}'s guard, which this method was missing.
     * An idle poll is the common case, not the rare one: the drain loop asks every eight seconds and almost every
     * answer is an empty page. This bumped anyway, and `version()` is what the shell's whole-mirror derivation keys
     * on — so a mailbox that had not changed in hours still paid `consentPartition` + the presentation projection +
     * every pile selector, over every message it holds, on every poll. At an eight-second cadence that is one
     * pointless whole-mirror pass per poll for as long as the window stays open, each one also re-rendering the
     * shell. An empty page still moves the CURSOR, and the cursor still has to become durable — hence the flush below
     * is unconditional.
     */

    /**
     * What the version promises is only that a derived cache over ENTITIES is stale, and an empty page makes none of
     * them stale. `dirty` covers the body cascade as well as the page's own rows, so a page that changed nothing
     * visible but purged a body still counts as a change.
     */
    if (dirty.length > 0) {
      this.ver++;
      this.stampTypes(dirty.map((r) => r.type));
    }
    // One atomic flush: page + cursor together (contract §3.3 step 3) — and, since the
    // persistence contract above, every page an earlier flush failed to write goes with it, so
    // the durable cursor can never run ahead of the rows it covers.
    await this.flush(dirty, resp.cursor, []);
  }

  /**
   * {@link prune}, ON THE DURABLE-WRITE LANE. `prune` is memory-first: it evicts, then purges. That direction is
   * right for a terminal delete — gone from memory, still on disk, replayed under the same key — but its persisted
   * half raced `resetForBootstrap` in the same way `commitLocal` did before the lane existed: the reset snapshots
   * which rows to carry, the purge lands, and the wipe writes back a row the purge has just removed. The verb had
   * reached its terminal outcome and comes back on the next boot to be sent again. The memory eviction stays
   * synchronous — three callers depend on it landing before their first await — and only the durable half takes its
   * turn.
   */
  async pruneSerialized(keys: ReadonlyArray<{ type: string; id: string }>): Promise<void> {
    // THE EVICTION HAPPENS HERE, synchronously, before any await — three callers are `void`
    // functions that read the store on the next line. Wrapping the whole of `prune` in the lane
    // pushed it a microtask later and those callers saw the row they had just removed; that is
    // the same defect, in the same three places, that kept this method off `commitLocal`.
    const gone = this.evictLocally(keys);
    if (gone.keys.length === 0) return;
    this.ver++;
    this.stampTypes(gone.types);
    // Only the DURABLE half takes its turn; until it has, a re-read of the disk must not put the row back.
    const outbox = gone.keys.filter(isOutboxKey);
    for (const k of outbox) this.outboxEvicting.add(k);
    return this.serializeWrite(() => this.purge(gone.keys))
      .finally(() => { for (const k of outbox) this.outboxEvicting.delete(k); });
  }

  /** Outbox rows evicted from memory whose durable delete is still queued — see {@link refreshOutbox}. */
  private readonly outboxEvicting = new Set<string>();

  /** See {@link MirrorStore.prune} — hard delete, body cascade, cursor and maxSeq untouched. */
  async prune(keys: ReadonlyArray<{ type: string; id: string }>): Promise<void> {
    const gone = this.evictLocally(keys);
    if (gone.keys.length === 0) return;
    this.ver++;
    this.stampTypes(gone.types);
    await this.purge(gone.keys);
  }

  /**
   * The MEMORY half of a prune: evict, evict the body cascade, drop them from the unflushed set.
   * Answers the storage keys that must now be purged.
   *
   * Split out because two callers need the eviction to happen at different moments relative to
   * the durable delete — {@link prune} purges immediately, {@link pruneSerialized} queues the
   * purge behind the write lane — and both need the eviction itself to be synchronous.
   */
  /**
   * The storage keys removed AND the types they belonged to. The types are answered rather than
   * re-derived from the keys by the caller, because the body cascade below removes a type the
   * caller never named — a `message` prune that stamped only `message` would leave every body
   * derivation reading a stamp from before the bodies went.
   */
  private evictLocally(
    keys: ReadonlyArray<{ type: string; id: string }>,
  ): { keys: string[]; types: Set<string> } {
    const gone: string[] = [];
    const types = new Set<string>();
    for (const { type, id } of keys) {
      const key = recordKey(type, id);
      if (this.records.delete(key)) { gone.push(key); types.add(type); }
      // A pruned row must leave the UNFLUSHED set too, or the next carry-forward would write back
      // a record the pass has just decided this device does not keep — the eviction undone by the
      // very mechanism that exists to stop writes going missing.
      this.unflushed.delete(key);
      if (type !== "message") continue;
      this.unflushed.delete(recordKey("message_body", id));
      // The cascade. Note it runs whether or not the message record itself was present: a body
      // whose message is already gone is precisely the orphan this must not leave behind.
      const bodyKey = recordKey("message_body", id);
      if (this.records.delete(bodyKey)) { gone.push(bodyKey); types.add("message_body"); }
    }
    return { keys: gone, types };
  }

  /**
   * See {@link MirrorStore.pruneBySeq} — one predicate over the mirror, then the ordinary prune.
   *
   * The scan is over the in-memory map rather than over storage because the map IS the mirror:
   * every record on disk is in it after `load()`, and {@link prune} is what keeps the two in
   * step. Delegating rather than reimplementing is deliberate — the body cascade and the
   * unflushed-set eviction are both properties of `prune`, and a second deletion path would have
   * to remember them.
   */
  async pruneBySeq(seq: number): Promise<number> {
    // seq 0 is where every CLIENT-LOCAL record lives, the durable outbox included. Refusing is
    // not defensiveness: the one caller computes this from a server-supplied `asOfSeq`, and an
    // account whose log is empty answers 0.
    if (!Number.isFinite(seq) || seq <= 0) return 0;
    const victims: Array<{ type: string; id: string }> = [];
    for (const rec of this.records.values()) {
      if (rec.seq === seq) victims.push({ type: rec.type, id: rec.id });
    }
    if (victims.length === 0) return 0;
    const before = this.records.size;
    await this.prune(victims);
    return before - this.records.size;
  }

  async resetForBootstrap(): Promise<void> {
    // THE SAME LANE the durable commits take — see `serializeWrite`. The snapshot below is only
    // trustworthy because no commit can be mid-transaction while this runs.
    return this.serializeWrite(() => this.resetForBootstrapInner());
  }

  private async resetForBootstrapInner(): Promise<void> {
    /**
     * THE SEQ-0 ROWS SURVIVE THE 410, AND THEY SURVIVE IT INSIDE THE WIPE: A 410 is a statement about the CURSOR,
     * never about the user's intents. Everything with a seq came from the server and comes back from it, and so do
     * most of the seq-0 rows — a `message_body` is re-fetched, a `view_meta` waterline costs one re-mark. The OUTBOX
     * rows derive from nothing a re-bootstrap can return, and they are the whole carve-out: see {@link
     * isCarriedLocalType}. Keeping every seq-0 row instead would be the wider rule `adoptWipedBaseline` uses for the
     * cross-tab case, and it is wrong here — bodies are discarded by a re-bootstrap by design, which
     * `body-hydration.test.ts` pins. The engine used to do this by hand: snapshot the outbox rows, call the wipe,
     * write them back one at a time.
     */

    /**
     * That has a durable zero-row window — a kill after the clear, or one refused re-put, and the verbs are gone —
     * and it made the engine a second writer of a rule the store already owns for the cross-tab case
     * (`adoptWipedBaseline` partitions exactly this way). The partition happens here now, and `wipe` puts them back
     * inside its own transaction, so there is no window at all. Computed at call time from `records`, so a `wipeOwed`
     * retry carries them too — and it is memory's HALF: the wipe unions it with the carried rows it finds on its own
     * disk ({@link wipeKeepUnion}), because a send another tab queued is in neither this memory nor this retry.
     */
    this.wipeKeep = [...this.records.values()].filter(isCarried);
    for (const [k, v] of [...this.records]) {
      if (!isCarried(v)) this.records.delete(k);
    }
    this.meta.clear();
    this.cursor = "0";
    this.highSeq = 0;
    this.ver++;
    this.stampAll();
    // Nothing carried forward may survive a reset: an unflushed record from before the 410 would
    // be written back into the database the reset exists to empty.
    this.unflushed.clear();
    this.unflushedMeta.clear();
    this.unflushedCursor = null;
    this.wipeOwed = true;
    await this.settleWipe();
  }

  snapshot(): Map<string, unknown> {
    const out = new Map<string, unknown>();
    for (const [k, v] of this.records) {
      if (v.entity !== null) out.set(k, v.entity);
    }
    return out;
  }

  /** See {@link MirrorStore.record} — the tombstone-vs-absent read, and seq inspection in tests. */
  record(type: string, id: string): MirrorRecord | undefined {
    return this.records.get(recordKey(type, id));
  }
}

/**
 * The in-memory mirror — SSR, tests, and the fallback when IndexedDB is
 * unavailable. Identical semantics to the IndexedDB store minus persistence.
 */
export class MemoryMirrorStore extends BaseMirrorStore {
  protected async readPersisted(): Promise<void> {
    /* nothing to hydrate */
  }
  protected async persist(): Promise<void> {
    /* in-memory only */
  }
  protected async wipe(): Promise<void> {
    /* in-memory only */
  }
  protected async transact(): Promise<void> {
    /* in-memory only — the base publishes to the map once this resolves, which it always does.
       NOTE for anyone reaching for this store in a durability test: it CANNOT refuse, so it
       cannot exercise `commitLocal`'s rejection path at all. That is the blindness that let the
       first cut of this work go green; use `IndexedDbMirrorStore` with a faulty factory. */
  }
  protected async purge(): Promise<void> {
    /* in-memory only — the base class already dropped the records from the map */
  }
}
