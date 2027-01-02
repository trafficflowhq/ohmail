import { epochOf, sameEpoch } from "@trafficflow/core/adapters/imap";
import type { KnownEntry } from "@trafficflow/core/adapters/imap-types";
import type { KnownLocator, WorkerRepo } from "@trafficflow/core/adapters/drizzle-repo";
import { KnownSetDoorkeeper } from "./known-set-doorkeeper.js";

/**
 * THE KNOWN-SET, HELD IN MEMORY FOR AS LONG AS NOTHING COULD HAVE CHANGED IT. `buildCursor` reads
 * `listKnownLocators(mailboxId)` (the whole mailbox) every cycle to decide which UIDs the adapter need not
 * re-fetch — thousands of rows re-read, paid for by the row on a hosted install. An in-process copy is
 * sound on three legs read in code: exactly one process organizes a mailbox (the `ohmail/_meta` lease
 * `index.ts#mayOrganize`, the fence `sync.ts#SyncWriteFence`/`mailboxes.ts#makeSyncWriteFence`); every
 * writer of the projection (`message_instances`, mail 0028 — `insertMessage`/`setPrimaryInstance`,
 * `recordInstance`, `updateLocator`, `forgetInstanceAt`; the `observed_seen ?? !messages.unread` baseline)
 * is in-process, and the API's `messages.unread` writes cannot move it; leadership changes are explicit.
 * It is a MEMO — a write DROPS it (eagerly, before the write) and the next cycle re-reads. Dirty-by-default: {@link KNOWN_SET_NEUTRAL} names what cannot move it, everything else drops. */

/** The per-cycle census this cache contributes to the worker's log. */
export interface KnownSetCensus {
  /** Reads of `listKnownLocators` this cycle that reached Postgres. 0 or 1 in practice. */
  dbReads: number;
  /** Reads this cycle answered from memory. */
  hits: number;
  /** Rows the last database read returned. */
  rows: number;
  /** Estimated wire bytes of the last database read — see {@link estimateWireBytes}. */
  bytes: number;
  /** Estimated wire bytes NOT read since this cache was created, i.e. what the memo has saved. */
  bytesSaved: number;
  /** Why the memo was last dropped, or `null` if it never has been. */
  droppedBy: string | null;
  /**
   * Rows the INGEST added to the memo this cycle instead of dropping it — see
   * {@link KnownSetCache.noteInserted}. During a first import this is the whole batch, and a
   * cycle that appends is a cycle that did not re-read the mailbox.
   */
  appended: number;
  /** Rows the filing move REPOINTED in the memo this cycle instead of dropping it. */
  moved: number;
  /** Heap bytes this memo is charged against the process budget, 0 when it holds nothing. */
  retainedBytes: number;
  /** Heap bytes every memo in this process is charged, and the budget they share. */
  processRetainedBytes: number;
  processBudgetBytes: number;
}

/**
 * The `DataRow` width of one projected row, as postgres.js receives it in TEXT mode. Six columns —
 * `folder`, `uid`, `uidvalidity`, `message_id_header`, `observed_seen`, `unread` — each preceded by a
 * four-byte length, plus the row's field-count and message-length overhead. A NULL column is a bare `-1`
 * length with no data, which is why `message_id_header` contributes only overhead when absent. An
 * ESTIMATE: the payload the server puts on the wire for this projection, ignoring TLS framing and
 * non-`DataRow` protocol messages — it makes the before/after comparable, not an invoice.
 */
const ROW_OVERHEAD_BYTES = 6;
const FIELD_OVERHEAD_BYTES = 4;

export function estimateWireBytes(rows: ReadonlyArray<KnownLocator>): number {
  let total = 0;
  for (const r of rows) {
    total += ROW_OVERHEAD_BYTES
      + FIELD_OVERHEAD_BYTES + Buffer.byteLength(r.folder, "utf8")
      + FIELD_OVERHEAD_BYTES + String(r.uid).length
      + FIELD_OVERHEAD_BYTES + r.uidValidity.length
      + FIELD_OVERHEAD_BYTES + (r.messageId === null ? 0 : Buffer.byteLength(r.messageId, "utf8"))
      // `observed_seen` and `unread`, one byte each — the projection selects both and
      // `KnownLocator.seen` is the coalesce of them.
      + FIELD_OVERHEAD_BYTES + 1
      + FIELD_OVERHEAD_BYTES + 1;
  }
  return total;
}

/**
 * ══════════════════════════════════════════════════════════════════════════════════════════════
 *  THE BUDGET EVERY LOCATOR MEMO IN THIS PROCESS SHARES
 * ══════════════════════════════════════════════════════════════════════════════════════════════
 *
 * What this process retains has to grow with the WORK, not with the roster. A memo per attachment
 * with no eviction makes the ceiling the number of mailboxes served: on the rig's synthetic
 * projections (`test/rigs/known-set-peak-rig.mjs`, heap read at the peak with every memo warm) the
 * retained figure was flatly linear in the attachment count — 128 MiB at four, 1 022 MiB at
 * thirty-two — and a full roster wanted several times the whole heap.
 *
 * THE ARITHMETIC, so the next heap change is a decision and not a surprise:
 *   heap        the RUNNING process's JS heap limit (`heap_size_limit`), which the image's
 *               entrypoint sets from the container's memory (`apps/worker/entrypoint.sh`: half
 *               of it, 512 to 2048 MiB, plus the young generation) unless NODE_OPTIONS names one
 *   budget      a QUARTER of it — the rest is the scan window, the adapter's fetch
 *               buffers, the dead-letter ledgers, the postgres pool and the runtime
 *   entry         374 B   one remembered locator, index included — CHARGED; the same entry
 *                         measured 360 bytes against rows a real Postgres minted, so the charge
 *                         sits about 4% above what the heap actually holds
 *   so a 512 MiB heap holds about three hundred and ninety thousand remembered locators IN TOTAL,
 *   and a 2 GiB heap about 1.5 million, over however many mailboxes are attached: the sixty-fifth
 *   costs what the fifth costs, which is the property the per-attachment version lacked.
 * Derived rather than stated: a constant that the deployed heap outgrew left the budget a quarter
 * of a heap nobody ran, and one mailbox larger than that quarter is read cold every cycle.
 */
export const WORKER_HEAP_LIMIT_BYTES = runtimeHeapLimitBytes();
export const WORKER_HEAP_MIB = WORKER_HEAP_LIMIT_BYTES / (1024 * 1024);
/** The budget is this fraction of the heap — a quarter. */
export const KNOWN_SET_BUDGET_DIVISOR = 4;

/**
 * The JS engine's heap limit for this process, asked at run time and never imported: this module
 * is in the phone's engine, which carries no Node builtin. A runtime that cannot say is charged
 * the image's 512 MiB floor.
 */
function runtimeHeapLimitBytes(): number {
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const v8 = proc?.getBuiltinModule?.("node:v8") as { getHeapStatistics?: () => { heap_size_limit: number } } | undefined;
  return v8?.getHeapStatistics?.().heap_size_limit ?? 512 * 1024 * 1024;
}
/** The locator budget a process with this heap limit gives its memos. */
export function knownSetBudgetBytes(heapLimitBytes: number): number {
  return Math.floor(heapLimitBytes / KNOWN_SET_BUDGET_DIVISOR);
}
export const KNOWN_SET_BUDGET_BYTES = knownSetBudgetBytes(WORKER_HEAP_LIMIT_BYTES);

/**
 * WHAT ONE REMEMBERED LOCATOR COSTS THE HEAP, charged high rather than exactly.
 *
 * Per entry: the `KnownLocator` object with its five fields and its slot in the entries array, a
 * string header plus characters for every string it holds, and the entry's key in the lazily-built
 * membership index with its slot in that `Set`. The index is charged whether or not it has been
 * built, because the charge is what the memo MAY hold — a budget that admits on the smaller figure
 * and then grows into the index is no budget.
 *
 * Characters are charged at two bytes: a folder name that survives IMAP UTF-7 decoding is two-byte
 * in the runtime, so an ASCII-only mailbox is over-charged for its strings. The per-entry constants
 * go the other way and had to be MEASURED rather than reasoned: against rows the driver itself
 * minted (`test/rigs/known-set-real-rows-rig.mjs`, on a lane database) an entry costs 360 bytes,
 * where the first draft of these constants charged 334 — a budget under-charging by 7% is a bound
 * that is quietly exceeded, so they were raised until the charge sits ABOVE the measurement with
 * room. Synthetic rows read lower than real ones; the real figure is the one that governs.
 */
const LOCATOR_OBJECT_BYTES = 128;
const STRING_HEADER_BYTES = 16;
const BYTES_PER_CHAR = 2;
const INDEX_SLOT_BYTES = 24;
// Charge the driver result and the overlapping cursor projections before reading either.
const WORKING_LOCATOR_ROW_BYTES = 8192;
export const KNOWN_WORKING_PAGE_ROWS = 512;
export const KNOWN_COLD_PROJECTION_ROWS = 4096;
/** How long {@link KnownSetCache.heldCounts} may answer without a read, for a write this process did not make. */
const HELD_COUNTS_MS = 10 * 60_000;

export function estimateRetainedBytes(rows: ReadonlyArray<KnownLocator>): number {
  let total = 0;
  for (const r of rows) {
    const uidDigits = String(r.uid).length;
    total += LOCATOR_OBJECT_BYTES
      + STRING_HEADER_BYTES + BYTES_PER_CHAR * r.folder.length
      + STRING_HEADER_BYTES + BYTES_PER_CHAR * r.uidValidity.length
      + (r.messageId === null ? 0 : STRING_HEADER_BYTES + BYTES_PER_CHAR * r.messageId.length)
      // the membership key `folder<NUL>uidValidity:uid` and its slot in the index Set
      + STRING_HEADER_BYTES + BYTES_PER_CHAR * (r.folder.length + r.uidValidity.length + uidDigits + 2)
      + INDEX_SLOT_BYTES;
  }
  return total;
}

/**
 * The byte budget the process's locator memos share, least-recently-used across MAILBOXES.
 *
 * EVICTION HAPPENS ON INSERTION — inside {@link KnownSetCache.list}, at the moment a memo takes a
 * projection, never at the end of a cycle or a pass. A bound enforced at the end of a multi-mailbox
 * pass is no bound during one, and "during one" is where this process meets its heap ceiling.
 *
 * `charged` is a `Map`, so its iteration order is insertion order and the first key is the least
 * recently used; a hit re-inserts (see {@link touch}). Holding the caches strongly is sound because
 * `drop()` releases and every path that retires a runtime drops first — detach, the lock-loss
 * tripwire, promotion and every stand-down (`index.ts`). A runtime removed without a drop would
 * pin its projection here, which is why that door is single and asserted.
 */
export class KnownSetBudget {
  private readonly charged = new Map<KnownSetCache, number>();
  private total = 0;
  private working = 0;
  peakWorkingRows = 0;
  private readonly workingWaiters: Array<() => void> = [];

  async reserveWorking(rows: number): Promise<() => void> {
    const bytes = rows * WORKING_LOCATOR_ROW_BYTES;
    const limit = Math.max((KNOWN_COLD_PROJECTION_ROWS + 1 + KNOWN_WORKING_PAGE_ROWS) * WORKING_LOCATOR_ROW_BYTES, this.limitBytes);
    while (this.working + bytes > limit) {
      await new Promise<void>((resolve) => { this.workingWaiters.push(resolve); });
    }
    this.working += bytes;
    this.peakWorkingRows = Math.max(this.peakWorkingRows, this.workingRows);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      this.working -= bytes;
      for (const wake of this.workingWaiters.splice(0)) wake();
    };
  }

  get workingRows(): number { return this.working / WORKING_LOCATOR_ROW_BYTES; }
  /** The admission policy in front of this LRU — see {@link KnownSetDoorkeeper}. */
  readonly doorkeeper = new KnownSetDoorkeeper();

  constructor(readonly limitBytes: number) {}

  /**
   * What the memos may hold: the budget less what the doorkeeper's own memory costs. The
   * doorkeeper remembers mailbox ids, not projections, so this is a fraction of a percent of the
   * budget at its bound — but a bound that does not charge for its own bookkeeping is not one.
   */
  get spendableBytes(): number { return this.limitBytes - this.doorkeeper.chargedBytes; }

  /** The loop's per-turn signal, forwarded so the doorkeeper can find the round boundary. */
  beginCycle(mailboxId: string): void { this.doorkeeper.beginCycle(mailboxId); }

  /**
   * THE DOOR. A projection that fits without evicting anybody goes straight through — the
   * doorkeeper is a policy for a CROWDED budget, and a roster the budget holds whole may not pay
   * for one that does not. Only when admission would cost another mailbox its memo is the
   * second-miss rule asked; a refusal leaves this mailbox reading cold for this round, which is
   * one database read and exactly what it paid before the memo existed.
   */
  offer(cache: KnownSetCache, bytes: number): boolean {
    const held = this.charged.get(cache) ?? 0;
    if (this.total - held + bytes <= this.spendableBytes) return this.admit(cache, bytes);
    if (!this.doorkeeper.admits(cache.mailboxId)) return false;
    return this.admit(cache, bytes);
  }

  /** Heap bytes currently charged across every memo in this process. */
  get chargedBytes(): number { return this.total; }
  /** How many memos hold a projection right now. */
  get warmCount(): number { return this.charged.size; }

  /** A hit makes this memo the most recently used: delete and re-insert moves it to the end. */
  touch(cache: KnownSetCache): void {
    const bytes = this.charged.get(cache);
    if (bytes === undefined) return;
    this.charged.delete(cache);
    this.charged.set(cache, bytes);
  }

  /**
   * Charge `bytes` for `cache`, evicting the least recently used memos until the total fits.
   * Answers whether the memo may keep its projection at all: a single mailbox whose projection
   * exceeds the WHOLE budget is served cold for ever rather than admitted and then evicting
   * everybody else — one mailbox may not spend the process's memory on itself.
   */
  admit(cache: KnownSetCache, bytes: number): boolean {
    this.release(cache);
    if (bytes > this.spendableBytes) return false;
    for (const victim of this.charged.keys()) {
      if (this.total + bytes <= this.spendableBytes) break;
      // `drop` calls back into `release`, which is what removes the entry and the bytes. Deleting
      // the entry the iterator is on is defined behaviour for a Map iterator.
      victim.drop("evicted: the process locator budget");
    }
    this.charged.set(cache, bytes);
    this.total += bytes;
    return true;
  }

  /** Give back whatever `cache` was charged. Idempotent — `drop` is. */
  release(cache: KnownSetCache): void {
    const bytes = this.charged.get(cache);
    if (bytes === undefined) return;
    this.charged.delete(cache);
    this.total -= bytes;
  }
}

/**
 * The one budget this worker process's memos share, sized by the arithmetic above. It is the
 * DEFAULT rather than an argument the composition root must remember: a memo built without a
 * budget is bounded, and only a caller that says otherwise (the rig, the suite) is not.
 */
export const processKnownSetBudget = new KnownSetBudget(KNOWN_SET_BUDGET_BYTES);

/**
 * The repo methods that CANNOT move what `listKnownLocators` projects. Everything absent drops the memo.
 * Each entry writes a different table or an unprojected column: pure reads; `mailbox_folders`,
 * `message_failures`, `audit_log`, `change_log`, `threads`, `routing_decisions`, `approvals`, `contacts`,
 * `message_bodies`, `attachments`, `learning_signals`/`graduations`/`rules` — different tables;
 * `upsertFolderState`/`completeFolderState`/`adoptFolderState`/`setFolderConflict`/`deferFolderReconcile` — `folder_state`,
 * not joined (`completeFolderState` is on the reconciler's hot path, so it MUST be named or every filing
 * drops the memo); `deferFlagReconcile` — `flag_state` but only `attempts`/`next_attempt_at`, never
 * `observed_seen`; `setMessageThread`/`upgradeDedupKey` — `messages` but `thread_id`/`dedup_key`, not
 * projected. `transaction` is neutral and special: a pass-through whose callback repo is wrapped in turn. */
export const KNOWN_SET_NEUTRAL: ReadonlySet<string> = new Set([
  // reads
  "findByDedupKey", "findByDedupKeys", "findByMessageIdHeader", "listMessageFailures", "primaryInstanceVanished",
  // The local backstop's run: `message_failures` and the newest `messages.created_at` — reads.
  "writeOffRun",
  // `message_instances` for one message, at most two rows — a read; it moves no instance.
  "onlyInstanceAt",
  "getFolderState", "listRules", "knownSenders", "findThreadParent", "listThreadBacklog",
  // `mailboxes.address` — a table this projection does not join.
  "ownAddresses",
  // `mailboxes.address` and `mailbox_credentials.meta` for one mailbox, the bounce arm's — reads of tables not joined.
  "mailboxOutgoing",
  // `away_replies`, one column, `LIMIT 1` — a table this projection does not join at all.
  "isOwnAwayReply",
  /* The correspondent predicate's reply arm, the bounce arm's question over the same Sent copies,
     and the consent point they are read from: reads of Sent copies, `mailboxes.created_at` and the
     seed stamp — nothing this projection remembers. */
  // Prior reads and sent mail are queried only. No instance, header or flag is changed.
  "hasCampaignSenderHistory",
  "isCorrespondent", "citesOwnWriting", "correspondenceSince", "correspondenceScope",
  // A share checks recipients on a Sent copy without changing its locator or flags.
  "hasWrittenTo",
  // Reads the identity of stored attachment parts without changing the locator projection.
  "listStoredPartIdentity",
  // The thread arm's read: letters of one conversation, rules, list and own addresses — nothing projected.
  "acceptedConversation",
  // Thread Undo changes desired placement, rules and contacts. It preserves instance locators and read state.
  "undoThreadAdmissions",
  /* `away_sender_state.undeliverable_at` — a write, and a table this projection does not join
     either. It is the away responder's own state about a PERSON; no locator, no flag, no
     `messages` column the memo reads. */
  "markAwayReplyUndeliverable",
  "isGraduated", "getMailbox", "listScreenerBacklog", "getMailboxFolders", "listKnownLocators", "listKnownLocatorsWithin", "listKnownLocatorRange", "listPriorKnownLocators",
  "countKnownLocators",
  "hasPlacelessLetters", "listWronglyGone", "goneWithoutPress", "placesOf", "anyDeletedAt",
  /* `mailboxes.status` and the erasure stamp beside it, locked for the transaction — the ingest's
     own "is this mailbox still here". A read of a table this projection does not join at all. */
  "mailboxStatusForWrite",
  "listPendingFolderStates", "listPendingFlagStates",
  // A SQL fragment those two reads share; it runs no statement.
  "pendingQueueMailbox",
  // the mail-0065 junk/delete wave's reads — special-folder discovery, the AI-authored
  // quarantine probe, and the junk-restore pass's candidate read (bodies joined to instances,
  // projecting nothing new). These landed UNCLASSIFIED and the guard suite was red in HEAD from
  // that wave until the 0071 slice ran it again — the dirty-by-default rule did its job late.
  "getMailboxSpecialFolders", "listAiAutoAppliedQuarantine", "listJunkFiledHusks",
  // That probe's two private halves, reads alone: the impersonation pass's filings (`messages`
  // joined to `folder_state`, then `audit_log` and `change_log`) and the AI auto-apply's
  // (`routing_decisions`, `change_log`).
  "impersonationFiledToPile", "aiAutoAppliedToPile",
  // The blank repair's candidate read (rows joined to folder_state, then their instances): a read.
  // Its `forgetInstanceAt` is not named, so a place it forgets drops the memo.
  "listBlankMessages",
  // writes to tables this projection does not read
  "markKickstarted", "upsertContacts", "upsertMailboxFolder", "upsertMailboxFolders", "recordMessageFailure",
  // `contacts` again, for older sent history (`learnHistoricCorrespondents`): reads rules, rule
  // removals and own letters by recipient, writes contacts — no locator, flag or folder-state row.
  "learnHistoricCorrespondents",
  // `list_addresses` (mail 0150) — a table this projection does not join.
  "recordListAddresses",
  // `message_invitations` (mail 0204) — a table this projection does not join.
  "writeInvitation",
  /* `mailbox_folders`, two columns, mail 0115 — where a budgeted pass stopped. The same table
     `upsertMailboxFolder` writes and the same reason: this projection does not join it. */
  "setMailboxBudgetStop",
  // The provider admission store writes only pass_progress. It leaves the locator projection valid.
  "imapHistoryStore",
  "claimMessageFailures", "resolveMessageFailure", "upgradeDedupKey", "insertMessageBody",
  "insertAttachments", "upsertFolderState", "completeFolderState", "adoptFolderState",
  "setFolderConflict", "deferFolderReconcile",
  // `folder_state.desired_folder` + `change_log` for own mail at the gate — neither is projected.
  "releaseOwnMailAtGate",
  // The same two tables, for letters a person's rule brings out of Junk.
  "liftAllowedFromJunk", "junkLettersToConfirm", "confirmJunkSender", "notJunkPlace", "notJunkPlaces",
  "deferFlagReconcile", "recordAudit", "recordAuditMany", "recordChange",
  // `flag_state.conflict` and `reconcile_status` only, never `observed_seen`.
  "markFlagUnanswered",
  /* `recordChanges` is `recordChange` for a list — the same two tables (`change_log` and the
     account's seq counter), neither of them in the projection. Named separately because the list
     is what the ingest now calls; the singular stays for every caller that knows one delta. */
  "recordChanges", "upsertThread",
  /* `upsertThread`'s device arm — the same rows, the same reason. It is a separate method rather
     than a branch inside one because the two stores answer "did this insert the row" by different
     mechanisms, not by different spellings; classified here so a reader does not have to find that
     out to know it moves no locator. */
  "upsertThreadOnDeviceStore",
  "mergeThreadMessage", "setMessageThread", "recordRoutingDecision",
  // the mail-0065 wave's writes, none of which touch a projected field (the projection is
  // message_instances + messages.unread/message_id_header + flag_state.observed_seen):
  //  · setMailboxSpecialFolders — mailboxes.junk_folder/trash_folder/sent_folder, a discovery stamp;
  //    fillMailboxSentFolder / fillMailboxTrashFolder — the same two, filled while empty
  //  · huskBody / restoreWithheldBody — message_bodies + the storage counter (an expunge's husk
  //    also messages.snippet and message_search, `scrubGone`); refillGone — those two, refilled,
  //    and the header block, which is not projected
  //  · clearDeletedOnAdopt / tombstoneInstanceless — messages.deleted_at (+ husk + change_log);
  //    a tombstoned row is by definition INSTANCELESS, so no instance row can be moved by it
  "setMailboxSpecialFolders", "fillMailboxSentFolder", "fillMailboxTrashFolder", "huskBody", "scrubGone", "restoreWithheldBody", "refillGone",
  "clearDeletedOnAdopt", "tombstoneInstanceless",
  // Read-only identities for the reaper's bounded checks of unread destinations.
  "listInstanceless",
  // The Junk check: a read of instanceless rows, and the reaper's write on them (`tombstoneGone`).
  "listJunkParked", "tombstoneJunkParkedGone", "tombstoneGone",
  // The Trash check: a read of instanceless rows, and its drop (`folder_state` + the husk).
  "listTrashParked", "dropGoneFromTrash",
  // The re-find of a lost delete's letter in Trash: a read of identity columns.
  "letterIdentities",
  // mail 0164: `messages.server_missing_at` alone (+ updated_at), not a projected column; and the
  // stale-epoch arm's read of one message's instances. `repairLegacyNews` is DELIBERATELY ABSENT:
  // it forgets instance rows and flips the primary, which is what this projection remembers.
  "clearServerMissing", "instanceAtEpoch", "hasLegacyNewsRows",
  // mail 0182: a mailboxes column, not projected.
  "isLegacyNewsClean", "markLegacyNewsClean",
  // the junk-restore rewrite: message_bodies + messages.snippet/updated_at + one change_log row —
  // never a locator, never an instance, so it cannot move the projection. It runs on every cycle
  // that finds a candidate, which is exactly why it must be named here: unclassified it would
  // drop the memo once per restore and re-read listKnownLocators for the whole mailbox.
  "unhuskJunkFiledBody",
  // the storage refill: its reads (the husk walk, the counter, the erasure/import hold), its rewrite
  // (message_bodies, the storage counter, the search document, messages.updated_at, one change_log
  // row) and the counter's recount — never an instance, a locator or a read-state column.
  "listStorageCapHusks", "storageRefillCounter", "storageRefillHold", "refillStorageCapBody", "recountAccountStorage",
  // the invitation pass (mail 0204): its page read, and its settle (pass_progress, message_invitations
  // and change_log) — never an instance, a locator or a read-state column.
  "invitationBackfillPage", "invitationBackfillSettle",
  // the folder-op pass's NARROW half (mail 0074): the pending-command read, the create's
  // completion (folder_ops + mailbox_folders.updated_at + change_log), the failure/deferral
  // stamps, the subtree read. None of these touches an instance row or a projected column.
  // `applyFolderRename` and `tombstoneFolderMessages` are DELIBERATELY ABSENT: the first
  // re-spells `message_instances.folder` for a whole subtree and the second deletes instance
  // rows — both move exactly what this projection remembers, so they must drop the memo.
  "listFolderOps", "saveFolderSweep", "completeFolderCreate", "failFolderOp", "deferFolderOp", "listFolderSubtree",
  // the junk-rescue pass (mail 0117): its read joins `junk_rescues` to `mailboxes` and its three
  // writes touch `junk_rescues` alone — a table this projection (message_instances + a couple of
  // `messages` columns + flag_state.observed_seen) does not join at all. The MOVE the pass issues
  // does drop the memo, and correctly: it goes through the ordinary ingest, not through these.
  "listPendingJunkRescues", "resolveJunkRescue", "deferJunkRescue", "refuseJunkRescue",
  // `removeFolderRow` — mailbox_folders + one change row: the folder's INSTANCES were already
  // dropped by `tombstoneFolderMessages` (dirty, above the projection) before any row removal.
  "removeFolderRow",
  // A new `mailbox_folders` row's folder `create`: a read of that table and one change row.
  "announceNewFolders",
  // the thread-join heal's serialization lock (erasure vs. backfill): one
  // pg_advisory_xact_lock, no row written anywhere — a lock cannot move a projection. It
  // landed UNCLASSIFIED and the guard suite sat red in HEAD for a day, the third time the
  // dirty-by-default rule did its job late; classified at the 0.12.0 release gate.
  "lockAccountThreadStructure",
  "assertThreadStructure",
  "probeThreadAnchors",
  "admissionThreadForRule",
  // the route-override seam's predicate: it READS `messages.from_address` and writes
  // `learning_signals` and the `graduations` counters — tables this projection does not touch,
  // and neither projected `messages` column (`unread`, `message_id_header`) is written by it. It
  // sits on the ingest path's `adopt_external` arm, inside the fenced transaction whose repo IS
  // the watched one, so it runs on every externally observed move: unclassified it would drop the
  // memo once per adoption and re-read the whole mailbox's locators.
  "recordExternalOverride",
  // the switch-off an ingest's override owes, after its commit: `rules.enabled/demotions`, the
  // rule's `change_log` row and the `graduations` flag — none of them projected here.
  "demoteRoute",
  // the pass-through
  "transaction",
]);

/**
 * Dirty writes that move only the read-state baseline: they never remove an instance, so the
 * reaper need not follow them. Every other dirty write counts as a possible removal.
 */
export const KNOWN_SET_KEEPS_INSTANCES: ReadonlySet<string> = new Set([
  "applyExternalFlag", "upsertFlagState", "completeFlagState",
]);

/**
 * ONE mailbox's memoized known-set. Built where {@link DeadLetterLedger} is built and for the same
 * reason: it is per-attachment state, and its lifetime IS the design.
 *
 * ABSENT from `SyncDeps` ⇒ byte-identical to before this file existed — every cycle re-reads.
 * Tests, the reconcile backstop and any caller that has not thought about leadership get exactly
 * the old behaviour, which is the direction an omission must fail in.
 *
 * BOUNDED ACROSS MAILBOXES, not per mailbox: what it may hold is charged to {@link KnownSetBudget},
 * which evicts the least recently used memo the moment this one takes a projection. Holding one
 * whole projection per attachment made the process's ceiling the ROSTER — see the budget's header
 * for the arithmetic and what it is a quarter of.
 */
export class KnownSetCache {
  /** The mailbox this memo belongs to. A read for any other mailbox goes to the database. */
  readonly mailboxId: string;
  /** This attachment already proved it needs pages. */
  paged = false;
  /** The process-wide byte budget this memo competes in. */
  private readonly budget: KnownSetBudget;

  private entries: KnownLocator[] | null = null;
  /**
   * Locators the ingest has written inside a write group that has NOT committed yet, and how deep
   * that group is nested. A row appended before its transaction commits is a UID this process
   * would treat as already known after a rollback — the message would never be fetched again, and
   * "never fetched again" is mail lost. So they wait here, and a group that does not commit drops
   * the memo rather than believing any of them.
   */
  private pending: KnownLocator[] = [];
  private pendingMoves: Array<[KnownLocator | { folder: string; ref: string }, KnownLocator]> = [];
  private writeDepth = 0;
  private appendedThisCycle = 0;
  private movedThisCycle = 0;
  private lastRows = 0;
  private lastBytes = 0;
  private retainedBytes = 0;
  private bytesSaved = 0;
  private droppedBy: string | null = null;
  /** Bumped by every drop and every insert or move the memo is told of, warm or cold: a read the
      count moved under predates a write, so it is handed back and never kept. */
  private writes = 0;
  /** The store's letter counts, good while `writes` stands — see {@link heldCounts}. */
  private held: { writes: number; until: number; counts: ReadonlyMap<string, number> } | null = null;
  private cycleReads = 0;
  private cycleHits = 0;
  /** Writes through the watched repo that may have removed an instance — see {@link removals}. */
  private removing = 0;
  /**
   * BUMPED WHENEVER THE ENTRIES MOVE — replaced by a read-through, or thrown away by a drop. It is
   * the stamp anything DERIVED from the known set is keyed on, so a derivation can tell "the same
   * locators as last cycle" from "a set I have not seen" without comparing them.
   */
  private gen = 0;
  /**
   * THE CURSOR SHAPE, DERIVED ONCE PER SET — `buildCursor`'s per-folder work, which is
   * mailbox-sized and produced the same arrays every cycle. `byFolder` holds them keyed by
   * `folder\u0000epoch`, so a folder whose epoch moved is rebuilt alone; `rowEpochs` is the epoch
   * each folder's ROW named at the time (`null` for none), the input the resolution was taken
   * from; `resolved` is what each folder resolved to, which for a row naming none is derived FROM
   * the entries — same entries and same rows, same answer. Held against {@link gen}, so a set that
   * moved invalidates all of it at once, and dropped with the entries.
   */
  private shape: {
    gen: number;
    byFolder: Map<string, KnownEntry[]>;
    rowEpochs: Map<string, string | null>;
    resolved: Map<string, string>;
  } | null = null;

  constructor(mailboxId: string, budget: KnownSetBudget = processKnownSetBudget) {
    this.budget = budget;
    this.mailboxId = mailboxId;
  }

  reserveWorking(rows: number): Promise<() => void> { return this.budget.reserveWorking(rows); }

  /**
   * How many letters the store holds per `folder\u0000epoch`, for a mailbox too large to remember.
   * Read again after any write that may have moved one, so a quiet mailbox asks once in ten minutes.
   */
  async heldCounts(read: () => Promise<ReadonlyMap<string, number>>): Promise<ReadonlyMap<string, number>> {
    if (this.held !== null && this.held.writes === this.writes && Date.now() < this.held.until)
      return this.held.counts;
    const writes = this.writes;
    const counts = await read();
    this.held = { writes, until: Date.now() + HELD_COUNTS_MS, counts };
    return counts;
  }

  /** Called once at the top of every cycle, so the census below is per cycle. */
  beginCycle(): void {
    this.cycleReads = 0;
    this.cycleHits = 0;
    this.appendedThisCycle = 0;
    this.movedThisCycle = 0;
    // The loop calls this once per mailbox per pass, which is the only marker of a roster round
    // this module can see — the scheduler keeps no pass counter the memo could read.
    this.budget.beginCycle(this.mailboxId);
  }

  /**
   * How many writes that may have left a message without an instance went through the watched
   * repo, for the life of this memo: the reaper's cue (`sync.ts`). Only grows; a drop keeps it.
   */
  get removals(): number { return this.removing; }
  noteRemovingWrite(): void { this.removing += 1; }

  /** Whether the memo currently holds a set. Read by the guards, not by the loop. */
  get warm(): boolean { return this.entries !== null; }

  /** Lazily-built membership index over the warm entries — see {@link coversInstance}. */
  private tupleIndex: Set<string> | null = null;

  /**
   * Whether the warm memo already projects the tuple a `recordInstance(messageId, locator)` names — the
   * value question behind that method's value-dependent neutrality. `recordInstance` is an upsert whose
   * conflict arm updates ONLY `last_seen_at`, and only for the same message (`setWhere`, the
   * anti-re-attribution guard), so no projected column moves on conflict. When the tuple is already IN the
   * projection the write is a timestamp touch and the memo may survive; when it is not, the insert arm
   * adds a projected row and the memo must drop. The memo IS the projection while warm, so membership
   * answers exactly; a cold memo answers `false` (the drop path). This stops a `duplicate` re-assertion
   * from costing a full re-read every cycle — the `droppedBy="updateLocator"`/`recordInstance` storm
   * measured on a Sent folder of byte-twin copies. */
  coversInstance(locator: { folder: string; ref: string } | null | undefined): boolean {
    if (this.entries === null) return false;
    // A shape this cannot read is an UNKNOWN, and an unknown takes the drop path — never the
    // keep path. `typeof` rather than trusting the annotation, because this is called from a
    // Proxy over `unknown[]` arguments.
    if (typeof locator?.ref !== "string" || typeof locator.folder !== "string") return false;
    const sep = locator.ref.indexOf(":");
    if (sep <= 0) return false;
    if (this.tupleIndex === null) {
      const idx = new Set<string>();
      // `\u0000` as the folder/epoch separator — WRITTEN AS AN ESCAPE, never as a raw byte: a
      // literal NUL in source makes `file` classify this module as data and the repository's
      // grep tooling silently skip the whole file (the AGENTS.md trap, and a review caught this
      // very line carrying the raw byte). The value itself is right because no IMAP folder name
      // can contain NUL, so the key cannot collide with a folder that merely contains spaces.
      for (const e of this.entries) idx.add(`${e.folder}\u0000${e.uidValidity}:${e.uid}`);
      this.tupleIndex = idx;
    }
    return this.tupleIndex.has(
      `${locator.folder}\u0000${locator.ref.slice(0, sep)}:${locator.ref.slice(sep + 1)}`,
    );
  }

  /**
   * THE CURSOR THE INGEST MAINTAINS AS IT WRITES. The memo cannot help during an import: every
   * cycle writes, `insertMessage` is dirty, so every cycle drops and re-reads the WHOLE
   * projection — a cost quadratic in the mailbox, paid by the row on a hosted install. The ingest
   * does not have to guess what changed: it wrote it, and every projected column is on the input.
   *
   * Three rules, each a way this could lose mail rather than time: only on `created: true`; never
   * before the write group COMMITS ({@link pending} — a rolled-back row appended here is a UID
   * never fetched again); and a read while a group is open takes the drop path.
   */
  noteInserted(locator: KnownLocator): void {
    this.writes += 1;
    if (this.entries === null) return;              // cold: the next read is the truth
    if (this.writeDepth > 0) { this.pending.push(locator); return; }
    this.append(locator);
  }

  /**
   * A message's primary instance MOVED, from a locator the caller names to one it names. Buffered
   * and believed exactly as an insert is — see {@link noteInserted} — and for the same reason.
   *
   * The memo stays EQUAL to the projection rather than becoming a superset of it: the entry is
   * rewritten in place, keeping the `messageId` header and the `seen` baseline it already carried,
   * because the move changed where the message is and not what it is. An entry the memo cannot
   * find at `from` is a set that has stopped describing the mailbox, and that takes the drop.
   */
  noteMoved(from: KnownLocator | { folder: string; ref: string }, to: KnownLocator): void {
    this.writes += 1;
    if (this.entries === null) return;
    if (this.writeDepth > 0) { this.pendingMoves.push([from, to]); return; }
    this.moveOne(from, to);
  }

  private moveOne(from: KnownLocator | { folder: string; ref: string }, to: KnownLocator): void {
    if (this.entries === null) return;
    const key = locatorKeyOf(from);
    if (key === null) { this.drop("updateLocator: a locator this cannot read"); return; }
    const i = this.entries.findIndex((e) => `${e.folder}\u0000${e.uidValidity}:${e.uid}` === key);
    if (i < 0) { this.drop("updateLocator: the memo does not hold the locator it moved from"); return; }
    const was = this.entries[i]!;
    // What the message IS travels with it; only where it is changes.
    this.entries[i] = { ...to, messageId: was.messageId, seen: was.seen };
    this.movedThisCycle += 1;
    // The index and the derivation both key on the locator, so both have to follow. The
    // derivation is per folder AND epoch, and a move crosses folders — rebuilding one folder's
    // array from the entries is the mailbox's size, so it goes and the grouping is re-derived
    // from a set that never left memory. The READ is what this is about.
    this.tupleIndex = null;
    this.shape = null;
  }

  /** A write group opened. Appends made inside it wait for {@link leaveWrite}. */
  enterWrite(): void { this.writeDepth += 1; }

  /**
   * A write group closed. `committed` is the only thing that licenses believing what it buffered;
   * anything else drops, because a memo holding rows no transaction wrote is worse than a cold one.
   */
  leaveWrite(committed: boolean): void {
    this.writeDepth = Math.max(0, this.writeDepth - 1);
    if (this.writeDepth > 0) return;
    const buffered = this.pending;
    const moves = this.pendingMoves;
    this.pending = [];
    this.pendingMoves = [];
    if (!committed) {
      if (buffered.length > 0 || moves.length > 0) this.drop("a write group that did not commit");
      return;
    }
    for (const l of buffered) this.append(l);
    for (const [from, to] of moves) this.moveOne(from, to);
  }

  /**
   * Add one committed row to the warm set. The entries array is MUTATED rather than copied: a copy
   * per message is linear in the mailbox and would replace one quadratic cost with another. It is
   * safe because {@link list} already hands callers a copy.
   *
   * `gen` is deliberately NOT bumped. It stamps the derivation against the set it was taken from,
   * and this keeps the two in step — the entry goes into both, or the derivation goes.
   */
  private append(locator: KnownLocator): void {
    if (this.entries === null) return;
    this.entries.push(locator);
    this.lastRows += 1;
    this.lastBytes += estimateWireBytes([locator]);
    this.appendedThisCycle += 1;
    if (this.tupleIndex !== null) {
      this.tupleIndex.add(`${locator.folder}\u0000${locator.uidValidity}:${locator.uid}`);
    }
    const wants = this.retainedBytes + estimateRetainedBytes([locator]);
    if (!this.budget.admit(this, wants)) { this.drop("grew past the process locator budget"); return; }
    this.retainedBytes = wants;
    if (this.shape === null) return;
    /* THE DERIVATION FOLLOWS ONLY WHERE ITS INPUT IS A FACT. A folder whose ROW names an epoch
       resolved to that epoch whatever the entries said, so one more entry cannot change the
       answer; a folder whose row names none resolved by `soleEpochOf` over the entries, and one
       more entry can turn a known epoch into "several". That one keeps its rows and loses its
       derivation, which costs the grouping and not the read. */
    const rowEpoch = this.shape.rowEpochs.get(locator.folder);
    if (rowEpoch === null || rowEpoch === undefined) { this.shape = null; return; }
    /* THROUGH THE DOOR, not by text. `knownFor` filters the derived array with `sameEpoch`, so a
       text comparison here can disagree with it on the two spellings of one epoch and leave the
       array short of a row the next derivation would hold. */
    if (!sameEpoch(epochOf(rowEpoch), epochOf(locator.uidValidity))) return;   // a foreign epoch
    const arr = this.shape.byFolder.get(`${locator.folder}\u0000${rowEpoch}`);
    if (arr === undefined) { this.shape = null; return; }
    arr.push({ uid: locator.uid, messageId: locator.messageId, seen: locator.seen });
  }

  /**
   * Drop the memo. Idempotent, and called EAGERLY — before the write that motivated it, and on
   * every leadership-relevant event.
   *
   * `why` is recorded rather than logged here: this runs on the write path and a log line per
   * write would be noise. It reaches the operator through the census on the next database read,
   * which is the moment the drop actually cost something.
   */
  drop(why: string): void {
    this.writes += 1;
    if (this.entries !== null) { this.droppedBy = why; this.gen += 1; }
    this.entries = null;
    this.tupleIndex = null;
    this.shape = null;
    // Give the bytes back on the SAME line that gives the memory back, so the budget cannot come
    // to believe this process holds a projection nobody holds.
    this.retainedBytes = 0;
    this.budget.release(this);
  }

  /**
   * The per-folder known arrays a previous {@link buildCursor} derived from the CURRENT entries, or
   * `null` when there is no such derivation. A caller reads what it finds and rebuilds the rest —
   * a miss is always safe and always means "do the work".
   */
  derivedFolders(): {
    byFolder: Map<string, KnownEntry[]>;
    rowEpochs: Map<string, string | null>;
    resolved: Map<string, string>;
  } | null {
    return this.shape !== null && this.shape.gen === this.gen ? this.shape : null;
  }

  /**
   * Remember a derivation against the set it was taken from — only while that set is HELD. A cold
   * memo (a read the budget refused) is told of no insert or move, so a derivation kept here would
   * be handed back every cycle without the letters stored since, and the import would stall.
   */
  rememberFolders(
    byFolder: Map<string, KnownEntry[]>,
    rowEpochs: Map<string, string | null>,
    resolved: Map<string, string>,
  ): void {
    if (this.entries === null) return;
    this.shape = { gen: this.gen, byFolder, rowEpochs, resolved };
  }

  /**
   * The read: the memo when it is warm and the mailbox matches, otherwise a read-through. The
   * mailbox check is not decoration — `SyncDeps.repo` is ONE object shared by every mailbox this
   * worker serves, so a cache handed to the wrong runtime must answer from the database.
   *
   * EVICTION HAPPENS HERE, on the insertion, mid-pass. `offer` puts the projection past the
   * doorkeeper and charges what it may retain, evicting the least recently used memos of OTHER
   * mailboxes. Two are not retained and read cold instead: one too big for the whole budget, one
   * missing for the first time this round with the budget full.
   */
  async list(
    read: (mailboxId: string) => Promise<KnownLocator[]>, mailboxId: string,
  ): Promise<KnownLocator[]> {
    if (mailboxId !== this.mailboxId) return read(mailboxId);
    /* A READ INSIDE AN OPEN WRITE GROUP TAKES THE OLD PATH. The group has written rows this memo
       does not hold, and its own statements would see them; serving the memo here would answer a
       question about the mailbox with a set that is behind the transaction asking. It costs one
       read, which is exactly what every cycle used to cost. */
    if (this.pending.length > 0 || this.pendingMoves.length > 0) {
      this.drop("a read inside an uncommitted write group");
    }
    if (this.entries !== null) {
      this.cycleHits++;
      this.bytesSaved += this.lastBytes;
      this.budget.touch(this);
      // A COPY, because the caller owns what it is handed. `buildCursor` only reads, but a memo
      // that hands out its own array makes any future caller's mutation permanent and invisible.
      return [...this.entries];
    }
    const writesAtRead = this.writes;
    const rows = await read(mailboxId);
    this.lastRows = rows.length;
    this.lastBytes = estimateWireBytes(rows);
    this.cycleReads++;
    if (this.writes !== writesAtRead) {
      // The read spans turns of the loop (it reads in pages), and a drop or a write landed
      // meanwhile: these rows may predate it. Served, never kept.
      this.droppedBy = "a write while the read was out";
      return rows;
    }
    const wants = estimateRetainedBytes(rows);
    if (this.budget.offer(this, wants)) {
      this.entries = [...rows];
      this.retainedBytes = wants;
    } else {
      this.entries = null;
      this.retainedBytes = 0;
      this.droppedBy = wants > this.budget.spendableBytes
        ? "not admitted: one projection over the whole process locator budget"
        : "not admitted: a first miss this roster round, with the process locator budget full";
    }
    this.tupleIndex = null;
    this.shape = null;
    this.gen += 1;
    return rows;
  }

  census(): KnownSetCensus {
    return {
      dbReads: this.cycleReads,
      hits: this.cycleHits,
      rows: this.lastRows,
      bytes: this.lastBytes,
      bytesSaved: this.bytesSaved,
      droppedBy: this.droppedBy,
      appended: this.appendedThisCycle,
      moved: this.movedThisCycle,
      retainedBytes: this.retainedBytes,
      processRetainedBytes: this.budget.chargedBytes,
      processBudgetBytes: this.budget.limitBytes,
    };
  }
}

/**
 * The memo's own key for a locator, in either spelling the call sites use — a `KnownLocator`
 * (folder + uid + uidValidity) or a `NativeLocator` (folder + `uidvalidity:uid`). `null` for a
 * shape this cannot read, and an unreadable shape always takes the DROP path.
 */
export function locatorKeyOf(l: unknown): string | null {
  const o = l as { folder?: unknown; ref?: unknown; uid?: unknown; uidValidity?: unknown } | null;
  if (typeof o?.folder !== "string") return null;
  if (typeof o.ref === "string") {
    const sep = o.ref.indexOf(":");
    if (sep <= 0) return null;
    return `${o.folder}\u0000${o.ref.slice(0, sep)}:${o.ref.slice(sep + 1)}`;
  }
  if (typeof o.uid === "number" && typeof o.uidValidity === "string") {
    return `${o.folder}\u0000${o.uidValidity}:${o.uid}`;
  }
  return null;
}

/**
 * What one `insertMessage` added to the projection, or `null` when the memo may not follow it.
 *
 * `null` for a conflict (`created` false — another ingest owns the row and every child row of it)
 * and for any shape this cannot read: an unparseable locator takes the DROP path, never the keep
 * path. The four projected columns all come from the call — the locator, the Message-ID header as
 * ingest stores it, and `seen`, which at insert time has no `flag_state` row and so IS
 * `!(unread ?? true)`, the same coalesce `listKnownLocators` computes.
 */
interface InsertMessageArgs {
  canonical?: { messageIdHeader?: string | null };
  nativeLocator?: { folder?: unknown; ref?: unknown };
  unread?: boolean;
}

/**
 * The DESTINATION of a move, in the memo's own shape. The header and the read-state baseline are
 * NOT here: they travel with the entry the memo already holds, because a move changes where a
 * message is and not what it is. `null` for a locator this cannot read.
 */
export function movedLocator(to: unknown): KnownLocator | null {
  const key = locatorKeyOf(to);
  if (key === null) return null;
  const o = to as { folder: string; ref: string };
  const sep = o.ref.indexOf(":");
  const uid = Number(o.ref.slice(sep + 1));
  if (!Number.isInteger(uid) || uid <= 0) return null;
  return { folder: o.folder, uid, uidValidity: o.ref.slice(0, sep), messageId: null, seen: null };
}

export function insertedLocator(input: InsertMessageArgs, out: unknown): KnownLocator | null {
  if (typeof (out as { created?: unknown } | null)?.created !== "boolean") return null;
  if ((out as { created: boolean }).created !== true) return null;
  const loc = input?.nativeLocator;
  if (typeof loc?.folder !== "string" || typeof loc.ref !== "string") return null;
  const sep = loc.ref.indexOf(":");
  if (sep <= 0) return null;
  const uid = Number(loc.ref.slice(sep + 1));
  if (!Number.isInteger(uid) || uid <= 0) return null;
  const messageId = input.canonical?.messageIdHeader;
  return {
    folder: loc.folder, uid, uidValidity: loc.ref.slice(0, sep),
    messageId: typeof messageId === "string" ? messageId : null,
    seen: !(input.unread ?? true),
  };
}

/**
 * Return `repo` with the known-set memo wired in: `listKnownLocators` served from the memo, every method
 * that could move the projection dropping it first. A `Proxy`, not a hand-written façade, because
 * `WorkerRepo` is ~45 methods and a façade stops covering the one somebody adds next; the proxy carries
 * the classification, so a new method is DIRTY until named neutral, and the suite's classification guard
 * fails until somebody decides which it is. `transaction` is wrapped rather than passed through: the repo
 * it hands its callback is a fresh `DrizzleRepo` over the transaction's connection, so without this the
 * ingest and reconcile groups — nearly every write in `sync.ts` — would write straight past the memo.
 */
export function watchKnownSet<T extends object>(repo: T, cache: KnownSetCache): T {
  return new Proxy(repo, {
    get(obj, prop): unknown {
      const value = Reflect.get(obj, prop);
      if (typeof value !== "function" || typeof prop !== "string") return value;

      if (prop === "transaction") {
        /* The write group's own bracket: what the ingest appends inside it is believed only when
           this promise RESOLVES. Nested groups are counted, not flushed — see `enterWrite`. */
        return (fn: (r: object) => unknown, ...rest: unknown[]): unknown => {
          cache.enterWrite();
          let settled = false;
          const leave = (ok: boolean): void => { if (!settled) { settled = true; cache.leaveWrite(ok); } };
          try {
            const out = (value as (...a: unknown[]) => unknown).call(
              obj, (r: object) => fn(watchKnownSet(r, cache)), ...rest,
            );
            if (out instanceof Promise) return out.then((v) => { leave(true); return v; },
              (e: unknown) => { leave(false); throw e; });
            leave(true);
            return out;
          } catch (e) { leave(false); throw e; }
        };
      }

      /* `insertMessage` IS the cursor. Dirty by name — it adds a projected row — but the one write
         whose effect on the projection is fully known at the call site, so the memo follows it
         instead of forgetting the mailbox. Only `created: true`: a conflict means another ingest
         owns the row. See `KnownSetCache.noteInserted` for why the append waits for the commit. */
      /* `updateLocator` IS the other half of the cursor, and the one that decides whether an
         organizer's import re-reads. It repoints a message's primary instance; the memo cannot
         find the entry from a row id, so the call carries WHERE IT WAS and the memo moves it —
         exactly, keeping the header and the read-state baseline. A caller with no `from` gets
         today's behaviour, which is the drop. */
      if (prop === "updateLocator") {
        return async (messageId: string, to: { folder: string; ref: string }, from?: { folder: string; ref: string }): Promise<unknown> => {
          const moved = from !== undefined && locatorKeyOf(from) !== null ? movedLocator(to) : null;
          if (moved === null) cache.drop(prop);
          const out = await (value as (...a: unknown[]) => Promise<unknown>).call(obj, messageId, to, from);
          if (moved !== null) cache.noteMoved(from!, moved);
          return out;
        };
      }

      if (prop === "insertMessage") {
        return async (input: InsertMessageArgs): Promise<unknown> => {
          const out = await (value as (a: unknown) => Promise<unknown>).call(obj, input);
          const added = insertedLocator(input, out);
          if (added === null) cache.drop(prop);
          else cache.noteInserted(added);
          return out;
        };
      }

      /* A RUN of inserts (`ingest-run.ts`), followed letter by letter as `insertMessage` is: every
         letter it stored is a created row, appended once the bracket commits. */
      if (prop === "persistNewRun") {
        return async (members: ReadonlyArray<{ insert: InsertMessageArgs }>, ...rest: unknown[]): Promise<unknown> => {
          const out = await (value as (...a: unknown[]) => Promise<unknown>).call(obj, members, ...rest);
          const persisted = (out as { persisted?: unknown } | null)?.persisted;
          if (typeof persisted !== "number") { cache.drop(prop); return out; }
          const added = members.slice(0, persisted).map((m) => insertedLocator(m.insert, { created: true }));
          if (added.some((a) => a === null)) cache.drop(prop);
          else for (const a of added) cache.noteInserted(a!);
          return out;
        };
      }

      if (prop === "listKnownLocators") {
        return (mailboxId: string): unknown => cache.list(
          (id) => (value as (id: string) => Promise<KnownLocator[]>).call(obj, id), mailboxId,
        );
      }

      if (KNOWN_SET_NEUTRAL.has(prop)) {
        return (...args: unknown[]): unknown => (value as (...a: unknown[]) => unknown).apply(obj, args);
      }

      // `recordInstance` is neutral BY VALUE, not by name: its conflict arm is a `last_seen_at`
      // touch that cannot move the projection, and the memo itself can tell the two arms apart —
      // a tuple it already projects can only take the conflict arm. See
      // {@link KnownSetCache.coversInstance} for the argument; an unparseable or unknown tuple
      // falls through to the drop, the safe direction. Without this, every re-observation of an
      // already-recorded copy (a `duplicate` re-assertion on a folder mid-first-scan) dropped the
      // memo once per cycle and re-read the whole mailbox's locators — 884 KB per visit, measured.
      if (prop === "recordInstance") {
        return (messageId: string, locator: { folder: string; ref: string }): unknown => {
          if (!cache.coversInstance(locator)) cache.drop(prop);
          return (value as (m: string, l: unknown) => unknown).call(obj, messageId, locator);
        };
      }

      // DIRTY, and dropped BEFORE the call — see the header on why eager is the safe order.
      return (...args: unknown[]): unknown => {
        cache.drop(prop);
        if (!KNOWN_SET_KEEPS_INSTANCES.has(prop)) cache.noteRemovingWrite();
        return (value as (...a: unknown[]) => unknown).apply(obj, args);
      };
    },
  });
}

/**
 * The repo methods that are NOT neutral — the classification, exported so a guard can assert it. READ
 * THROUGH THE DESCRIPTOR, never by indexing the prototype: `typeof proto[n]` INVOKES an accessor with
 * `this` bound to the prototype, and the repository has one (`d`, resolving the dialect from its handle),
 * so reading off the prototype ran that resolution against a non-existent `db` and threw — the
 * classification could not be computed and the guard failed with a message about dialect brands in a test
 * about the known-set memo. A descriptor also gives the right ANSWER: an accessor is not a method, so it
 * has no business in a list of methods that might move the projection.
 */
export function dirtyMethodsOf(proto: object): string[] {
  return Object.getOwnPropertyNames(proto)
    .filter((n) => n !== "constructor")
    .filter((n) => typeof Object.getOwnPropertyDescriptor(proto, n)?.value === "function")
    .filter((n) => !KNOWN_SET_NEUTRAL.has(n))
    .sort();
}

export type { KnownLocator, WorkerRepo };
