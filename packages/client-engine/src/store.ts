import { cleanPeople, cleanPerson } from "@trafficflow/core/mailbox-address";
import { calendarSettlementExpiry, type CalendarSettlement } from "./calendar-receipts.js";
import type { Cursor, EngineMessage } from "@ohmail/wire";
import { applyToRecords, flattenResponse, maxSeqOf, recordKey, type MirrorRecord } from "./apply.js";
import { cascadeCalendarRemoval, forgetBusyCalendarDetails } from "./calendar-cascade.js";
import { beginDerive, noteMirrorMessages } from "./client-vitals.js";
import { CALENDAR_OUTBOX_TYPE, CALENDAR_SETTLEMENT_TYPE, DRAFT_CREATE_RECEIPT_TYPE, INLINE_DRAFT_WRITE_TYPE, isCalendarQueueType, MAILBOX_TYPE, OUTBOX_ABANDONED_TYPE, OUTBOX_TYPE, isCarriedLocalType, isProtectedMessage } from "./types.js";
import type { FirstAsk, SyncChange, SyncResponse } from "./types.js";

/** Claims inspect the current calendar queue in the same transaction as the row they change. */
export type CalendarDecision = ((entity: unknown) => unknown) | {
  claim: (rows: readonly Pick<MirrorRecord, "id" | "entity">[]) => object | undefined;
};

/**
 * What the windows over one shared disk tell each other about its outbox; nothing here is stored.
 * - `changed`: a write or delete of an outbox row committed, so every other window re-reads that range.
 * - `withdraw`: a window's Cancel of a row it does not own, posted after the server answered, with that answer. An
 *   older build's notice carries none, and the owning engine then asks the server itself.
 * - `ended`: how the owning engine ended a send it dropped.
 * - `sync-committed`: a confirmed server write wakes the other windows' delta readers.
 */
export type OutboxNotice =
  | { t: "changed" }
  | { t: "calendar-changed" }
  | { t: "sync-committed" }
  | { t: "withdraw"; key: string; outcome?: "withdrawn" }
  | { t: "ended"; key: string; how: "confirmed" | "refused" | "withdrawn" };

/**
 * The outbox row's protocol. A stamped row is claimed on disk before every send, so another window's Cancel can be
 * decided by the row alone. In 2 a mark means a Cancel the server decides (`withdrawOwed` until it answers) and the
 * row says whether it was on the wire; an engine of protocol 1 reads any mark as final. A row of another protocol
 * is never marked from another window, in either direction.
 */
export const OUTBOX_PROTOCOL = 2;

/**
 * Who wins a waiting send, decided on the disk row inside one write transaction: the owning engine's claim before
 * the wire, or another window's Cancel. Each side's answer is what its own transaction saw. `claimed` (stamped
 * `sending`, and `wired` unless taken offline: this disk may have put it on the wire), `withdrawn` (the mark was
 * there), `owed` (marked, the server has not answered the Cancel yet), `marked` (the Cancel won, or a settle act
 * wrote), `sending` (a claim was first), `sent` (confirmed), `gone` (no such row), `unstamped` (an older build's
 * row: no Cancel from here).
 */
export type OutboxRowVerdict = "claimed" | "withdrawn" | "owed" | "marked" | "sending" | "sent" | "gone" | "unstamped";
/**
 * `withdraw` marks the row withdrawn and owed: the mark stops every window's send at once, the debt keeps the row
 * until the server answers. `answered`: the server said withdrawn. `unmark`: the server holds the send, and the
 * owning engine asks under its key.
 */
export type OutboxRowAct =
  | { kind: "claim"; me: string; wire: boolean; firstAsk?: FirstAsk } | { kind: "withdraw" } | { kind: "answered" } | { kind: "unmark" };

/** The decision itself, the same in every store: the verdict and the entity to write, if any. */
export function decideOutboxRow(entity: unknown, act: OutboxRowAct): { verdict: OutboxRowVerdict; next: Record<string, unknown> | null } {
  if (typeof entity !== "object" || entity === null) return { verdict: "gone", next: null };
  const e = entity as Record<string, unknown>;
  if (act.kind === "claim") {
    if (e.withdrawn === true) return { verdict: e.withdrawOwed === true ? "owed" : "withdrawn", next: null };
    return {
      verdict: "claimed",
      next: { ...e, sending: act.me, ...(act.wire ? { wired: true, ...(act.firstAsk ? { firstAsk: act.firstAsk } : {}) } : {}) },
    };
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
 * What a later write of an outbox row may not take back, read off the disk inside the write's own transaction:
 * another window's withdrawn mark with its debt, and the fact that this disk put the send on the wire. Only the
 * settle acts above and a delete remove them. `null`: nothing is carried.
 */
export function carriedOutboxMarks(next: Record<string, unknown>, prior: unknown): Record<string, unknown> | null {
  const was = (typeof prior === "object" && prior !== null ? prior : {}) as Record<string, unknown>;
  const carried: Record<string, unknown> = {};
  if (was.withdrawn === true && next.withdrawn !== true) {
    carried.withdrawn = true;
    if (was.withdrawOwed === true) carried.withdrawOwed = true;
  }
  if (was.wired === true && next.wired !== true) carried.wired = true;
  if (was.firstAsk !== undefined && next.firstAsk === undefined) carried.firstAsk = was.firstAsk;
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
 * Another tab wiped the shared database between this store's last read and this write; thrown by a `persist` that
 * reads the generation stamp inside its own transaction. Neither a storage failure nor the caller's:
 * {@link BaseMirrorStore.flush} recovers from it. A store without a stamp never throws it.
 */
export class MirrorGenerationChanged extends Error {
  constructor(readonly expected: number, readonly found: number) {
    super(`mirror generation changed: this store was writing against ${expected}, the database holds ${found}`);
    this.name = "MirrorGenerationChanged";
  }
}

/**
 * The one rule for what survives a wipe. A 410 speaks about the cursor, never about what a person queued: every row
 * with a seq comes back from the server and a body is fetched again, but an outbox row derives from nothing a new
 * bootstrap returns. A tombstone is not carried: memory put that row down.
 */
export function isCarried(rec: MirrorRecord): boolean {
  return rec.seq === 0 && rec.entity !== null && isCarriedLocalType(rec.type);
}

/**
 * Could a `type:id` key name a row {@link isCarried} admits? Only narrows the read, so a store need not load a
 * whole mailbox to save an outbox; `isCarried` still decides.
 */
export function keyMayCarry(key: string): boolean {
  const sep = key.indexOf(":");
  return sep > 0 && isCarriedLocalType(key.slice(0, sep));
}

function isSharedDraftReceipt(type: string): boolean {
  return type === INLINE_DRAFT_WRITE_TYPE || type === DRAFT_CREATE_RECEIPT_TYPE;
}

/**
 * The rows a wipe puts back: the carried rows on disk, joined with the caller's in-memory set. The mirror is shared
 * by an account's tabs, so a send another tab queued is on disk and in nobody's memory here; kept from memory
 * alone, that letter would never go. The caller's set wins for the keys it names.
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
 * Synchronous, read-only access to the mirror. The stores and the engine's optimistic overlay both implement it, so
 * every view computes without network or await.
 */
export interface EntityReader {
  get<T = unknown>(type: string, id: string): T | undefined;
  list<T = unknown>(type: string): T[];
  /**
   * Like list(), with the record's id (message_state carries none in its DTO) and the `seq` it was last applied at.
   * The windowed prune uses the seq to spare rows that arrived in the page it looks at.
   */
  entries<T = unknown>(type: string): Array<{ id: string; entity: T; seq: number }>;
  /** Monotonic change stamp — bump ⇒ any derived cache (search index…) is stale. */
  version(): number;
  /**
   * When a record of this type last moved. {@link version} moves for any write, and most writes are bodies (three
   * per open, one per letter of an eager pass), so a derivation keyed on it rebuilds the whole mirror for nothing.
   * Stamps come from the same rising sequence, so the maximum over several types is a valid stamp too.
   */
  stampOf(type: string): number;
  /**
   * The newest stamp of anything outside `ignore`. A deny list on purpose: a new entity type is watched by default,
   * so a mistake costs a needless rebuild and never a stale screen.
   */
  stampExcept(ignore: readonly string[]): number;
}

/**
 * The local mirror: entities by (type, id), the /sync cursor and meta. Writes are async, reads come from memory.
 * The cursor is persisted only together with its fully applied page, so a crash inside a page fetches again and
 * never skips.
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
   * Write one client-local record, or tombstone it with `entity: null`: a type `/sync` has no word for
   * (`message_body` was the first), so the server can neither send nor contradict it. It bypasses `applyToRecords`,
   * whose job is the order of seqs: a made-up seq would be refused on the second write or push `maxSeq()` past
   * deltas never applied. These records sit at `seq: 0` and the latest wins. Should `/sync` learn such a type, its
   * real seq wins over the 0.
   */
  putLocal(type: string, id: string, entity: unknown | null): Promise<void>;
  /** Read a record committed by another window without replacing this window's mirror. */
  readPersistedLocal?<T>(type: string, id: string): Promise<T | undefined>;
  getMeta<T = unknown>(key: string): T | undefined;
  setMeta(key: string, value: unknown): Promise<void>;
  /**
   * Hard-delete records this device chose not to keep (the windowed store's eviction). Not a tombstone: a tombstone
   * carries a seq, and the seq guard would then refuse every later delta at or below it, so an update to an evicted
   * letter would be lost for good. With nothing left to guard, the next `/sync` change rebuilds the row, because
   * changes carry full DTOs.
   *
   * A `message` takes its `message_body` with it: nothing else would ever remove it, and it is the largest thing
   * the mirror holds. `maxSeq()` and the cursor do not move; moving them back would ask again for deltas the kept
   * rows already have.
   */
  prune(keys: ReadonlyArray<{ type: string; id: string }>): Promise<void>;
  /**
   * {@link prune} on the same durable-write lane as {@link commitLocal}, for a terminal delete that must not race a
   * re-bootstrap: the reset reads memory to decide what to carry, and a purge landing between that read and the
   * wipe would be written back.
   */
  pruneSerialized(keys: ReadonlyArray<{ type: string; id: string }>): Promise<void>;

  /**
   * The outbox's own write: all puts and deletes in one storage transaction, and memory changes only once it has
   * committed. `putLocal` is the other way round, memory first, which is right for a row the server can send again.
   * A queued verb derives from nothing, and its Idempotency-Key is all that stands between a retry and a second
   * delivery, so it must never be live in memory and missing on disk.
   *
   * One transaction across keys, because giving up a verb writes one row and deletes another. Refuses any put with
   * `seq !== 0` and takes no cursor and no meta, so it cannot move the sync cursor.
   */
  commitLocal(
    puts: ReadonlyArray<{ type: string; id: string; entity: unknown }>,
    deletes: ReadonlyArray<{ type: string; id: string }>,
  ): Promise<void>;
  /**
   * The name of the disk other engines share, `null` where none does (memory, the phone's own database). Only an
   * engine over a shared disk stamps and adopts outbox owners.
   */
  sharedDiskName?(): string | null;
  /**
   * Take over the outbox entries whose owner is gone: every entry naming an owner that is neither `me` nor in
   * `live`, and not in `exclude`, is stamped to `me` inside one write transaction and handed back, so of two
   * engines adopting at once exactly one takes each. An entry without an owner is never taken.
   */
  adoptOrphanedOutbox?(me: string, live: ReadonlySet<string>, exclude: ReadonlySet<string>): Promise<unknown[]>;
  /** The shared disk's notice channel — `null` for a store no other window opens. */
  outboxNotices?(): OutboxNotices | null;
  /**
   * Re-read the outbox's two types from disk into memory, except the rows `exclude` names: this engine's own queue,
   * wire and overlays, where memory is newer. `true` when memory moved. On the write lane, so it never reads behind
   * this store's own writes.
   */
  refreshOutbox?(exclude: () => ReadonlySet<string>): Promise<boolean>;
  /**
   * Decide against the calendar outbox row on disk, and publish after the transaction commits. The callback answers
   * `undefined` to leave the row alone and `null` to remove it.
   */
  decideCalendarRow(id: string, decide: CalendarDecision, receipt?: CalendarSettlement): Promise<boolean>;
  /** A persistent calendar queue can be shared independently of the mail outbox. */
  readonly calendarClaims?: boolean;
  /** Reconcile the account's calendar outbox from disk on the mirror write lane. */
  refreshCalendarOutbox?(now: number): Promise<boolean>;
  /** {@link decideOutboxRow} over the disk row, inside one write transaction. */
  decideOutboxRow?(id: string, act: OutboxRowAct): Promise<OutboxRowVerdict>;
  /**
   * Hard-delete every record carrying exactly `seq`. A snapshot stamps all its rows with one seq (`asOfSeq`), so
   * this drops the prefix an abandoned bootstrap left without a list that a crash would lose. Refuses 0:
   * client-local records live there, the durable outbox among them. Answers how many went, bodies included.
   */
  pruneBySeq(seq: number): Promise<number>;
  /**
   * Did this mirror put that row down? `get` is `undefined` for two opposite things: a tombstone (`entity: null`)
   * says the row is gone, no record at all only says the window stopped keeping it. A confirmed deletion must never
   * be settled on mere absence. `false` for a live row and for one never held.
   */
  isTombstoned(type: string, id: string): boolean;
  /** Discard all local state and reset the cursor to "0" (410 re-bootstrap, §3.2). */
  resetForBootstrap(): Promise<void>;
  /** Overwrite the in-memory cursor (dev/test only — e.g. forcing a 410 path). */
  forceCursor(cursor: Cursor): void;
  /** Live entities keyed "type:id", tombstones dropped — the convergence oracle view. */
  snapshot(): Map<string, unknown>;
  /**
   * The raw record, tombstone included: what tells "deleted" from "never held here". {@link get} answers
   * `undefined` for both, and an absent record says nothing about the server.
   */
  record(type: string, id: string): MirrorRecord | undefined;
}

export abstract class BaseMirrorStore implements MirrorStore {
  protected readonly records = new Map<string, MirrorRecord>();
  protected readonly meta = new Map<string, unknown>();
  protected cursor: Cursor = "0";
  protected highSeq = 0;
  protected ver = 0;

  /*
   * The persistence contract: the durable cursor moves only after the page it covers is durably committed.
   *
   * A record applied in memory is unflushed until a `persist` that carried it has resolved; the unflushed set
   * survives a failed flush and rides the next one. Without that, a retry finds nothing dirty (the seq guard
   * refuses the same changes) and writes the newer cursor over a disk that never got the page: mail missing for
   * good after a restart, because deltas are sent once. The in-memory cursor is not rolled back on a failure:
   * memory really holds the page. Repeated failures pile up in the set, bounded by the mirror itself.
   *
   * The wipe owes the same promise. A failed wipe is remembered (`wipeOwed`) and retried ahead of the next flush,
   * and nothing is written until it succeeds; otherwise a fresh cursor would stand over old rows and mail the
   * server had deleted would come back.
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
   * Hydrate from storage and drop what the old memory still owed. `readPersisted()` replaces memory, so a carried
   * cursor would name a page this store no longer has, and the next flush would write it alone. The engine hydrates
   * once, before its first drain; the clearing keeps it safe if that changes.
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
    // Hydration replaced every record, so every type moved. `readPersisted` names none; without this, every
    // derivation keyed on a stamp reads a full mirror as empty until new mail happens to arrive.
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
  /** Drop all persisted state. `keep`: the seq-0 rows that must survive, written inside the same transaction. */
  protected abstract wipe(keep?: MirrorRecord[]): Promise<void>;
  /**
   * Hard-delete persisted records by "type:id" key: the durable half of {@link prune}, and the one write here that
   * removes. It takes no cursor and no meta, so a prune can never move the sync cursor.
   */
  protected abstract purge(keys: string[]): Promise<void>;

  /** A disk-only loading marker is never a local write to carry through a wipe. */
  protected discardResidents(): void {}

  /**
   * The durable half of {@link BaseMirrorStore.commitLocal}: one transaction, all or nothing. It publishes nothing
   * to memory; its caller does, and only on success.
   */
  protected abstract transact(puts: MirrorRecord[], deletes: string[]): Promise<void>;

  getCursor(): Cursor {
    return this.cursor;
  }

  /**
   * The way to disk for every page, so that the carry-forward above holds. Only {@link adoptWipedBaseline} calls
   * `persist` past it, and hands it no cursor. Only the entries this flush wrote are retired, matched by identity and
   * not by key: a record applied meanwhile under the same key stays owed.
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
     * Written only while it is still the record in memory. `load()` and `resetForBootstrap` replace the records,
     * and a carried row from before would come back on disk while the reader shows it gone. Identity is the test,
     * because every writer leaves the object it made as the map's value.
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
   * A wipe that failed is owed. Retried ahead of every flush and thrown on failure, so a store that cannot clear
   * itself writes nothing at all.
   */
  private async settleWipe(): Promise<void> {
    if (!this.wipeOwed) return;
    await this.wipe(this.wipeKeep);
    this.wipeOwed = false;
    this.wipeKeep = [];
  }

  /**
   * Another tab wiped the shared database: take its baseline instead of writing over it. The mirror belongs to the
   * account, so a 410 in one tab empties the disk while this memory still holds a full mirror and a high cursor. A
   * flush would then leave a few rows under a cursor that claims thousands: a mailbox with a hole that looks
   * healthy. Only the write transaction sees both tabs, so the fence is there ({@link MirrorGenerationChanged}).
   *
   * This is no error. This store becomes the fresh mirror: it drops what it held, reads as cold and lets its next
   * drain bootstrap again. The client-local rows (seq 0, the outbox among them) are written onto the new baseline;
   * if that fails they stay unflushed and ride the next flush.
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
    // Every kept record goes back, also those whose flush had succeeded: the database they were written to has been
    // emptied, so memory holds the only copy. Marked unflushed, they survive a second failure here.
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
   * Rows by type, built lazily once per version: one walk serves every query of a render, and each call copies its
   * own bucket (callers sort it in place). Anything that adds, removes or replaces a record must bump `ver`, or a
   * bucket serves old rows. `setMeta` and a page without changes move no record and do not bump.
   */
  private typeBuckets: { v: number; byType: Map<string, MirrorRecord[]> } | null = null;

  /**
   * Which type last moved, and at which version ({@link EntityReader.stampOf}). Written beside every `ver++`, never
   * read off the buckets: building those is the whole-mailbox pass this saves.
   */
  private typeStamp = new Map<string, number>();
  /** The least every stamp answers. A wipe moves every type, also those without rows, which the map cannot name. */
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
      /* Timed: this is the one pass over the whole mailbox, once per version, and `ui_vitals` reports the worst
         one. The clock is read per rebuild, never per call. */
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
   * A meta write is no entity change, so it does not bump {@link version}: every derived cache is keyed on that and
   * would rebuild. `drain()` stamps its time after every drain, also the empty one every few seconds. A reader
   * takes a value with `getMeta` and never watches it through `version()`; `useFreshness` listens to the drain's own
   * `notify()`.
   */
  async setMeta(key: string, value: unknown): Promise<void> {
    this.meta.set(key, value);
    await this.flush([], null, [[key, value]]);
  }

  /**
   * A deleted or newly protected letter sheds its cached body. `/sync` has no word for `message_body`, so nothing
   * else would remove one: the text of a deleted letter would stay on the device for ever, and a letter that turns
   * sensitive would keep the plain body from before. A body the server can fill again is shed too, so the next open
   * fetches it.
   *
   * Read from the mirror after the page was applied, so a replayed or older change that lost cannot purge anything.
   * The tombstones join the page's own dirty set and turn durable with it.
   */
  private cascadeLocalDeletes(changes: SyncChange[], applied: MirrorRecord[]): MirrorRecord[] {
    // Only a change that won the seq guard may cascade: `applied` is what `applyToRecords` accepted, and the
    // accepted change for a key carries the seq its record now has. A replayed or equal-seq change would otherwise
    // purge a body that was just fetched again.
    const acceptedSeq = new Map<string, number>();
    for (const r of applied) acceptedSeq.set(recordKey(r.type, r.id), r.seq);
    const out: MirrorRecord[] = [];
    for (const ch of changes) {
      if (ch.type !== "message") continue;
      if (acceptedSeq.get(recordKey("message", ch.id)) !== ch.seq) continue;
      const key = recordKey("message_body", ch.id);
      const held = this.records.get(key);
      if (!held || held.entity === null) continue;
      // Any other change sheds the body in two cases, read from the mirror: the letter is protected now, or the
      // cached body is a husk (`junk_filed`, `expunged`, `storage_cap`) that the server can fill again. A restored
      // letter announces itself with the very change in hand.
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
   * A mailbox the server no longer holds takes everything keyed by it. By structure, not by a list of types: first
   * every record naming the mailbox in `mailboxId`, then what hangs off those letters (a `messageId`, or an id that
   * is one). Threads stay: one conversation can hold another mailbox's letters, and the server keeps them too.
   * Tombstoned in the page's own dirty set, so removal and cursor turn durable together; a client-local row stays
   * at seq 0.
   */
  private cascadeMailboxRemoval(applied: MirrorRecord[]): MirrorRecord[] {
    /* Only a receipt that won the seq guard: `applied` is what `applyToRecords` accepted. */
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
      /* Written after the receipt: a draft that a standalone removal keeps is sent again at a later seq
         (`local-mirror.ts#wipeLocalMirror`), maybe in this page. Seq 0 rows still go. */
      if (rec.seq > seq) continue;
      if (rec.type === "message") goneMessages.add(rec.id);
      tombstone(rec, seq);
    }
    if (goneMessages.size === 0) return out;

    /* Dependents are tombstoned at the highest receipt of this page, which keeps the seq guard rising. */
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
   * The threads of the letters a page deletes, read before it applies because the delete erases `threadId`. The
   * server keeps a thread row when its only letter is expunged, so a conversation would stand here with nothing to
   * show. It leaves when every id it names is a tombstone here; an id without a record is outside the window and
   * keeps it.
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
   * See {@link threadsOfDeletes}. Threads this page wrote are asked too, so the order the two facts arrive in does
   * not matter; the tombstone takes the highest seq among them, which every replay converges on.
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
   * A deleted letter takes its place in a pile with it. The server keeps the `message_states` row so that a letter
   * coming back returns to its pile; kept here alone, it showed as a row without a letter. A claim whose letter is
   * a tombstone goes, at the higher of the two seqs; an absent letter keeps it. `scope` names the letters a page
   * touched, `null` asks of all; a page that deleted none asks only the claims it wrote.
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
   * See {@link MirrorStore.commitLocal}: write, then publish. `settleWipe()` first, or the write would land on a
   * baseline about to be cleared.
   */
  /**
   * The durable-write lane: `commitLocal` and `resetForBootstrap` never run at once. A reset reads `records` to
   * decide what survives, and a commit is not in `records` before its transaction ends. Interleaved, the wipe would
   * erase a send that had already answered success, and the next press would deliver it a second time under a fresh
   * key. Callers queue; none is refused.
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
    // The disk first. A rejection leaves this store as it was, with nothing in `unflushed` that a later flush could
    // carry behind the caller's back.
    await this.transact(recs, deletes.map((d) => recordKey(d.type, d.id)));
    for (const rec of recs) this.records.set(recordKey(rec.type, rec.id), rec);
    for (const d of deletes) this.records.delete(recordKey(d.type, d.id));
    this.ver++;
    this.stampTypes([...recs.map((r) => r.type), ...deletes.map((d) => d.type)]);
  }

  /**
   * See {@link MirrorStore.adoptOrphanedOutbox}. On the write lane; memory learns only what the disk's own
   * transaction took.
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
   * See {@link MirrorStore.refreshOutbox}. Reads only the outbox's key ranges, and memory moves, with one stamp,
   * only when a row differs.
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
   * See {@link MirrorStore.decideOutboxRow}. On the write lane, under the generation fence; memory learns only what
   * the disk's own transaction wrote.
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
     * The version moves for rows, not for the cursor. Most polls answer an empty page, and every whole-mirror
     * derivation of the shell is keyed on `version()`. The cursor still has to become durable, so the flush below
     * always runs. `dirty` holds the cascades too: a page that only purged a body counts as a change.
     */
    if (dirty.length > 0) {
      this.ver++;
      this.stampTypes(dirty.map((r) => r.type));
    }
    // Page and cursor in one flush, with every page an earlier flush failed to write.
    await this.flush(dirty, resp.cursor, []);
  }

  /**
   * {@link prune} on the durable-write lane, so its purge cannot land between a reset's read and its wipe: the
   * reset would write back a verb that had ended, to be sent again at the next boot.
   */
  async pruneSerialized(keys: ReadonlyArray<{ type: string; id: string }>): Promise<void> {
    // The eviction happens now, before any await: three callers read the store on their next line.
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
   * The memory half of a prune: evicts the rows with their bodies, drops them from the unflushed set, and answers
   * the storage keys to purge and the types that moved. The types are answered because the body cascade removes one
   * the caller never named. Synchronous for both callers: {@link prune} purges at once, {@link pruneSerialized}
   * queues the purge.
   */
  private evictLocally(
    keys: ReadonlyArray<{ type: string; id: string }>,
  ): { keys: string[]; types: Set<string> } {
    const gone: string[] = [];
    const types = new Set<string>();
    for (const { type, id } of keys) {
      const key = recordKey(type, id);
      if (this.records.delete(key)) { gone.push(key); types.add(type); }
      // Out of the unflushed set too, or the next flush would write back the row just evicted.
      this.unflushed.delete(key);
      if (type !== "message") continue;
      this.unflushed.delete(recordKey("message_body", id));
      // Also when the letter's own record is already gone: that body is the orphan this must not leave.
      const bodyKey = recordKey("message_body", id);
      if (this.records.delete(bodyKey)) { gone.push(bodyKey); types.add("message_body"); }
    }
    return { keys: gone, types };
  }

  /**
   * See {@link MirrorStore.pruneBySeq}. Scans memory, which holds every record on disk after `load()`, and leaves
   * the deletion to {@link prune}, which knows the body cascade and the unflushed set.
   */
  async pruneBySeq(seq: number): Promise<number> {
    // Seq 0 is where client-local records live, the outbox included, and an account with an empty log answers
    // `asOfSeq` 0.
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
    // On the lane of the durable commits (`serializeWrite`): the snapshot below holds only while no commit is
    // mid-way.
    return this.serializeWrite(() => this.resetForBootstrapInner());
  }

  private async resetForBootstrapInner(): Promise<void> {
    /**
     * The carried seq-0 rows survive the 410, inside the wipe's own transaction, so there is no moment without
     * them. Only the outbox kinds: a body is fetched again, by design ({@link isCarriedLocalType}). Read from
     * `records` at call time so an owed wipe carries them too. This is memory's half; the wipe adds the carried
     * rows it finds on its own disk ({@link wipeKeepUnion}), because a send another tab queued is not in this
     * memory.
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
    // A record left unflushed from before the 410 must not come back into the emptied database.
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
 * The mirror in memory: server rendering, tests, and where IndexedDB is missing. The IndexedDB store without
 * persistence.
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
    /* In memory only. This store can never refuse, so it cannot test `commitLocal`'s rejection: use
       `IndexedDbMirrorStore` with a faulty factory for that. */
  }
  protected async purge(): Promise<void> {
    /* in-memory only — the base class already dropped the records from the map */
  }
}
