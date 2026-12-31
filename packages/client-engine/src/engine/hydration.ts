import { SEARCH_INDEX_SYNC_MAX } from "./ceilings.js";
import type {
  EngineDraft,
  EngineMessage,
  EngineMutation,
  RuleEntity as RuleDTO,
  RuleKeyAddress,
  SyncSnapshotPage,
} from "@ohmail/wire";
import { mirrorStale } from "@trafficflow/core/drain-policy";
import { canonicalDestination, isSentFolderPath } from "@trafficflow/core/folder-name";
import { ruleMatchKey } from "@trafficflow/core/rule-order";
import { heldRuleKey } from "../rule-twins.js";
import { rulesList } from "../selectors.js";
import { replaceRecordedSentFolders } from "../sent-folders.js";
import { CALENDAR_BOOTSTRAP_PENDING, isCalendarOnlySyncType } from "../types.js";
import {
  encodeSeqCursor, MAILBOX_TYPE, MutationRejectedError, SyncAbortedError,
  type SyncChange,
} from "../types.js";
import { wireKindOf } from "./ceilings.js";
import type {
  AppliedRuleRequest, OrganizerRequestView, UnsettledRulePress, WaitingOnOrganizerView,
} from "./mutation-views.js";
import {
  EAGER_BODIES_SLICE, LAST_DRAIN_AT_META, ORGANIZER_REQUEST_SLOW_MS, ORGANIZER_REQUESTS_REREAD_MS,
  RECEIVED_MESSAGES_META, SENT_FOLDERS_META, SNAPSHOT_PREFIX_SEQ_META, STORE_POLICY_GENERATION,
  STORE_POLICY_GENERATION_META, WINDOW_REFILL_OWED_META,
} from "./options.js";
import { EnginePastEnd } from "./past-end.js";
import { newestBodies } from "./newest-bodies.js";

export abstract class EngineHydration extends EnginePastEnd {
  protected calendarUnavailable = false;

  calendarServerUnavailable(): boolean {
    return this.calendarUnavailable;
  }

  protected noteCalendarAvailability(err: unknown): void {
    if (this.calendarOnly && err instanceof MutationRejectedError && err.code === "calendar_unavailable") {
      this.calendarUnavailable = true;
      this.notify();
    }
  }

  protected checkCalendarChanges(changes: readonly SyncChange[]): void {
    if (this.calendarOnly && changes.some((row) => !isCalendarOnlySyncType(row.type))) {
      throw new MutationRejectedError("calendar sync returned an unexpected record", { code: "protocol", retryable: false });
    }
  }


  // ── eager recent-window hydration ──────────────────────────────────────────

  /**
   * Start one eager pass over the newest bodies, or queue one (see {@link EngineOptions.eagerBodies}). The shell's
   * scheduler calls it after a settled drain. Not `drain()` itself: a drain that settles after its engine was
   * discarded would fetch bodies for nobody.
   *
   * One pass at a time with one queued re-run, because the drain that asked may have applied mail the running pass
   * did not see. Never rejects: a failure is a `failed` record on its letter, as for an opened one.
   */
  prefetchRecentBodies(): Promise<void> {
    if (!this.eagerBodiesOn) return Promise.resolve();
    /* Not while the mirror is catching up: the newest letters keep moving during an import, so each pass would
       fetch a thousand bodies the next one evicts. A drain that needed more than one page was a catch-up; the next
       one-page poll runs the pass. */
    if (!this.caughtUpInOnePage) return Promise.resolve();
    if (this.eagerRun) {
      this.eagerAgain = true;
      return this.eagerRun;
    }
    const gen = this.eagerGen;
    this.eagerRun = this.runEagerBodies(gen)
      .catch(() => {
        /* per-id failures are records the surfaces render; the pass has nothing to throw AT */
      })
      .finally(() => {
        this.eagerRun = null;
        const again = this.eagerAgain;
        this.eagerAgain = false;
        /* Teardown cancels the queued re-run too. Started regardless, it would read the current generation and go
           on fetching for a discarded engine. */
        if (again && gen === this.eagerGen) void this.prefetchRecentBodies();
      });
    return this.eagerRun;
  }

  /**
   * Stop the background pass between steps, for a teardown. Bodies already in the air still land in the store, no
   * new step starts, and the next pass works out from the mirror what is missing.
   */
  stopEagerBodies(): void {
    this.eagerGen++;
  }

  /** Settles when no eager pass is in flight — the deterministic seam a test (or teardown) awaits. */
  async eagerBodiesIdle(): Promise<void> {
    while (this.eagerRun) await this.eagerRun;
  }

  /**
   * One pass: the newest letters go through the same admission and transport as an opened one ({@link bodyPlan},
   * {@link hydrateMany}), so a ready body is never fetched again, a failed one is not asked twice in a session, and
   * an open jumps the shared queue. `rendered: false` matters: a thousand prefetched ids must not flush the
   * {@link RENDERED_PINS} that keep the prune off a letter someone is reading.
   */
  protected async runEagerBodies(gen: number): Promise<void> {
    if (this.store.bodiesAfterList) {
      await this.store.bodiesAfterList;
      await this.restoringBodies;
      if (this.bodyRestoreFailed || gen !== this.eagerGen) return;
      await this.store.beforePrefetch?.(true);
      if (gen !== this.eagerGen) return;
    }
    /* Only when the mirror has moved since the last pass: the ranking reads every letter, and the shell asks after
       every drain. Recorded only by a pass that ran to its end, or a teardown between slices would drop the rest of
       the list for the life of the engine. */
    const rankedAt = this.store.version();
    if (rankedAt === this.eagerRankedAt) return;
    const messages = this.read().entries<EngineMessage>("message");
    const newest = newestBodies(messages).slice(0, this.bodyLimit());
    /**
     * Ask only for what the cache can hold. The trim never evicts an open letter's body, so each open letter older
     * than this window keeps one of the {@link BODY_CACHE_MAX} slots; asking for the full window would have the
     * pass and the trim trade its oldest ranks on every drain.
     */
    const inWindow = new Set(newest.map((w) => w.id));
    let reserved = 0;
    for (const id of this.renderedIds) if (!inWindow.has(id) && this.heldBodies.has(id)) reserved += 1;
    const ids = newest.slice(0, Math.max(0, this.bodyLimit() - reserved)).map((w) => w.id);
    // Asked between slices here and inside a slice through `stopped`: an answer the server cut at its byte budget
    // leaves up to {@link EAGER_BODIES_SLICE} single requests, which a discarded engine must not send.
    const stopped = (): boolean => gen !== this.eagerGen;
    for (let i = 0; i < ids.length; i += EAGER_BODIES_SLICE) {
      if (i && this.store.beforePrefetch) await this.store.beforePrefetch(false);
      if (stopped()) return;
      await this.hydrateMany(ids.slice(i, i + EAGER_BODIES_SLICE), { rendered: false, stopped });
    }
    // The pass reached the end of its own want list — see the note at the top.
    this.eagerRankedAt = this.store.version();
    // The first large index takes many frames. Begin only after the list and its
    // eager reads have settled, and share the sliced build with an arriving query.
    if (!stopped() && this.storePolicy.mode === "windowed" && !this.searchCache &&
        !this.searchBuild && messages.length > SEARCH_INDEX_SYNC_MAX) {
      void this.warmSearchIndex();
    }
  }

  /**
   * Is this drain a stale resume: a warm cursor whose last completed drain is older than {@link STALE_RESUME_MS},
   * or was never stamped? {@link OhmailEngine.freshenStaleResume} and {@link OhmailEngine.drain} ask the same
   * question, so the newest page first and the dense backlog pages always go together.
   *
   * The delta feed is oldest first, so after days away the mail a person looks for would come last. The freshen
   * applies the snapshot's first page before it, rows only. That is sound: those rows carry `asOfSeq`, so the
   * backlog's older changes to them are refused and newer ones win. The cursor stays the delta's, because taking
   * `asOfSeq` would skip every deletion in the backlog. A failure is swallowed and never latches
   * {@link snapshotUnavailable}, which would put a later bootstrap on the full replay.
   */
  protected isStaleResume(): boolean {
    if (this.store.getCursor() === "0") return false; // a cold mirror is the bootstrap's, not ours
    // The comparison the desktop engine's mirror makes too; a missing stamp counts as stale.
    return mirrorStale(this.store.getMeta<string>(LAST_DRAIN_AT_META), this.now(), this.staleResumeMs);
  }

  protected async freshenStaleResume(): Promise<void> {
    if (!this.snapshotFn || this.snapshotUnavailable) return;
    if (!this.isStaleResume()) return;
    let page: SyncSnapshotPage;
    try {
      page = await this.readCeiling(this.snapshotFn({}));
    } catch {
      return; // the delta drain that follows is the source of truth, and of error reporting
    }
    this.noteApplied(page.changes);
    await this.store.applyChanges(page.changes); // rows only — the cursor is the delta's
    await this.persistReceived();
    this.notify();
  }

  /**
   * The one-time walk a widened policy owes a mirror it already pruned: no delta brings the evicted mail back, its
   * change lies below this cursor. Walks the snapshot's labelled tail once (`phase=tail`), bounded by what somebody
   * tagged by hand.
   *
   * Rows only, as in {@link OhmailEngine.freshenStaleResume}. {@link SNAPSHOT_PREFIX_SEQ_META} is not claimed
   * either: it names a bootstrap's abandoned prefix, and the next cold start would sweep what this walk wrote.
   */
  protected async rehydrateForPolicy(): Promise<void> {
    if (this.store.getMeta<number>(STORE_POLICY_GENERATION_META) === STORE_POLICY_GENERATION) return;
    // A cold mirror owes nothing: the bootstrap below runs the whole snapshot, tail included.
    if (this.store.getCursor() === "0") return;
    // A `full` mirror evicted nothing, and without a snapshot route there is nowhere to ask; both are stamped at
    // the settle.
    if (this.storePolicy.mode !== "windowed") return;
    if (!this.snapshotFn || this.snapshotUnavailable) return;

    const snapshot = this.snapshotFn;
    let cursor: string | undefined;
    let wrote = false;
    for (;;) {
      let page: SyncSnapshotPage;
      try {
        page = await this.readCeiling(snapshot({ phase: "tail", ...(cursor !== undefined ? { cursor } : {}) }));
      } catch {
        // Not stamped, so the next drain owes the walk again: a stamp on a half-finished walk would hide the loss.
        // The delta drain that follows reports the error.
        this.policyWalkFailed = true;
        return;
      }
      if (page.changes.length > 0) {
        await this.store.applyChanges(page.changes);
        wrote = true;
      }
      if (page.nextCursor == null || page.nextCursor === "") break;
      cursor = page.nextCursor;
    }
    if (wrote) this.notify();
  }

  /** A `mailbox` receipt this mirror has not applied yet owes a windowed mirror its refill. */
  protected async noteRemovalOwesRefill(changes: SyncChange[]): Promise<void> {
    if (this.storePolicy.mode !== "windowed" || !this.snapshotFn) return;
    const news = changes.some((ch) => ch.type === MAILBOX_TYPE && ch.op === "delete"
      && !this.store.isTombstoned(MAILBOX_TYPE, ch.id));
    if (news) await this.store.setMeta(WINDOW_REFILL_OWED_META, true);
  }

  /**
   * The refill a mailbox removal owes ({@link WINDOW_REFILL_OWED_META}): walks the snapshot, rows only, and applies
   * what the mirror holds neither live nor as a tombstone, so nothing the delta deleted comes back. The settle
   * prune then trims to the policy. Not counted as received, these rows were taken in before. A failed page leaves
   * it owed. Answers whether it wrote anything.
   */
  protected async refillWindow(): Promise<boolean> {
    if (this.store.getMeta<boolean>(WINDOW_REFILL_OWED_META) !== true) return false;
    const snapshot = this.snapshotFn;
    if (this.storePolicy.mode !== "windowed" || !snapshot || this.snapshotUnavailable) {
      await this.store.setMeta(WINDOW_REFILL_OWED_META, false);
      return false;
    }
    let cursor: string | undefined;
    let wrote = false;
    for (;;) {
      let page: SyncSnapshotPage;
      try {
        page = await this.readCeiling(snapshot(cursor !== undefined ? { cursor } : {}));
      } catch {
        return wrote;
      }
      const missing = OhmailEngine.withoutSentDraftText(page.changes).filter((ch) =>
        this.store.get(ch.type, ch.id) === undefined && !this.store.isTombstoned(ch.type, ch.id));
      if (missing.length > 0) {
        await this.store.applyChanges(missing);
        wrote = true;
      }
      if (page.nextCursor == null || page.nextCursor === "") break;
      cursor = page.nextCursor;
    }
    await this.store.setMeta(WINDOW_REFILL_OWED_META, false);
    return wrote;
  }

  /**
   * The account's screening cutline, so the window can cover it. The server measures dormancy over the whole
   * account, this device over its mirror; with a cutline of 180 or 365 days and a window of 90, a sender whose only
   * mail was evicted would be retired here while another device still asks about them. {@link pruneToPolicy}
   * therefore keeps the wider of the two; `maxRows` still bounds the size. `all_time` retires nobody by age.
   */
  setCutline(cutline: { dormancyDays?: number | null; scope?: string | null } | null): void {
    const days = cutline?.dormancyDays;
    // Only `Infinity` and `NaN` need refusing: one would keep the whole mailbox, the other evict it. A cutline
    // narrower than the window does nothing, because `ageFloor` takes the wider one.
    const resolved = typeof days === "number" && Number.isFinite(days) ? days : null;
    // Anything but exactly `all_time` reads as the window: the client cutline's own rule, and the safe side.
    const allTime = cutline?.scope === "all_time";
    /* A new answer is a new age term, and no record moves to say so ({@link cutlineGen}). Only a different one
       counts: callers state it again on every read, and a bump each time would run the prune on every poll. */
    if (resolved !== this.cutlineDays || allTime !== this.cutlineAllTime) this.cutlineGen += 1;
    this.cutlineDays = resolved;
    this.cutlineAllTime = allTime;
  }

  /**
   * Each mailbox's recorded Sent folder, from one whole `GET /mailboxes` read and never from a failed one, so
   * `isOwnSent` knows a folder by the server's own name ('Envoyés'). Kept only when it is a real path, not INBOX
   * and not Sent-shaped already; a mailbox left out or stating `null` is cleared. A different statement re-runs
   * every derivation; the same one answers `false`. Written beside the mirror for the next start's first frame
   * ({@link SENT_FOLDERS_META}).
   */
  setSentFolders(mailboxes: Iterable<{ id: string; sentFolder?: string | null }>): boolean {
    const next = new Map<string, string>();
    for (const m of mailboxes) {
      if (OhmailEngine.keepsAsSent(m.sentFolder)) next.set(m.id, m.sentFolder);
    }
    this.sentFoldersLive = true;
    const changed = this.stateSentFolders(next);
    if (changed) this.notify();
    return changed;
  }

  protected static keepsAsSent(p: unknown): p is string {
    return typeof p === "string" && p !== "" && p.toUpperCase() !== "INBOX" && !isSentFolderPath(p);
  }

  /** Install a statement and write it beside the mirror; answers whether it differed. The caller notifies. */
  protected stateSentFolders(next: ReadonlyMap<string, string>, force = false): boolean {
    const pairs = [...next].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const stated = JSON.stringify(pairs);
    // Also when unchanged: a 410 wipe empties meta, and the next read writes it back.
    if (this.storeLoaded && JSON.stringify(this.store.getMeta(SENT_FOLDERS_META) ?? []) !== stated) {
      // A refused write costs the next start the round trip it had before; nothing else.
      this.store.setMeta(SENT_FOLDERS_META, pairs).catch(() => undefined);
    }
    if (!force && stated === this.sentFoldersStated) return false;
    this.sentFoldersStated = stated;
    replaceRecordedSentFolders(next);
    this.overlayRev++;
    return true;
  }

  /**
   * At hydration, before the publish: the stored statement becomes the module's, an empty one too, so an engine
   * over a wiped mirror never reads the previous account's. A statement made before the load is written instead.
   */
  protected restoreSentFolders(): void {
    if (this.sentFoldersLive) {
      this.stateSentFolders(this.statedSentFolders());
      return;
    }
    const next = new Map<string, string>();
    const stored = this.store.getMeta<unknown>(SENT_FOLDERS_META);
    for (const pair of Array.isArray(stored) ? stored : []) {
      if (Array.isArray(pair) && typeof pair[0] === "string" && OhmailEngine.keepsAsSent(pair[1])) next.set(pair[0], pair[1]);
    }
    this.stateSentFolders(next, true);
  }

  protected statedSentFolders(): Map<string, string> {
    return new Map(JSON.parse(this.sentFoldersStated) as Array<[string, string]>);
  }

  /** A `mailbox` removal receipt drops that mailbox's recorded Sent folder, in memory and on disk. */
  protected dropRemovedSentFolders(changes: SyncChange[]): void {
    const gone = new Set(changes.filter((ch) => ch.type === MAILBOX_TYPE && ch.op === "delete").map((ch) => ch.id));
    const stated = this.statedSentFolders();
    let dropped = false;
    for (const id of gone) dropped = stated.delete(id) || dropped;
    if (!dropped) return;
    this.sentFoldersLive = true;
    this.stateSentFolders(stated);
  }

  /**
   * The instant the prune's age term counts back from: the wider of the policy's `days` and the screening cutline.
   * `-Infinity` under `all_time`, where only the ceiling bounds the window.
   */
  protected ageFloor(policyDays: number): number {
    if (this.cutlineAllTime) return Number.NEGATIVE_INFINITY;
    const windowCutoff = this.now().getTime() - policyDays * 86_400_000;
    if (this.cutlineDays === null) return windowCutoff;
    return Math.min(windowCutoff, this.now().getTime() - this.cutlineDays * 86_400_000);
  }

  /**
   * Claim this snapshot's seq, and first sweep the rows an abandoned attempt left. A snapshot does not say what it
   * omits: a letter an earlier, broken attempt wrote may have been deleted since, its delete lies below the cursor
   * this attempt will adopt, and `/sync` sends a delta once, so it would stay for ever.
   *
   * Every row of a snapshot carries its `asOfSeq`, so one seq names one attempt's rows
   * ({@link MirrorStore.pruneBySeq}); a list of ids in memory would be lost with the process that stopped.
   * `pruneBySeq` refuses seq 0, which protects the outbox and the bodies; an empty log answers `asOfSeq: 0` and
   * nothing happens. The marker stays after completion: it is true, and only this method at cursor "0" reads it.
   */
  protected async claimSnapshotPrefix(asOfSeq: number): Promise<void> {
    const prior = this.store.getMeta<number>(SNAPSHOT_PREFIX_SEQ_META);
    if (typeof prior === "number" && prior !== asOfSeq) {
      // The prefix belongs to a snapshot of another moment, so it goes before this one writes a row over it.
      if (await this.store.pruneBySeq(prior)) this.notify();
    }
    // Durable before the first row, and before every other write here. A kill in between must leave a marker
    // without rows (the sweep finds nothing), never rows without a marker.
    await this.store.setMeta(SNAPSHOT_PREFIX_SEQ_META, asOfSeq);
    // Another seq, or none: a prefix just swept, a first mirror, or a baseline another tab wiped. None of the mail
    // the written count stands for is here any more. A resumed attempt at the same seq keeps its prefix and its
    // count.
    if (prior !== asOfSeq) await this.resetReceived();
  }

  /**
   * A sent draft's text never enters the cold mirror, and no eviction would take it back. The server withholds it
   * too, but an older server or a replayed page can still hand it over. `sent` only: every other draft is
   * somebody's, and the composer opens with exactly that body.
   */
  protected static withoutSentDraftText(changes: SyncChange[]): SyncChange[] {
    return changes.map((ch) => {
      if (ch.type !== "draft" || ch.entity === undefined) return ch;
      /**
       * {@link EngineDraft} does not declare `html`, but `applyToRecords` stores the server's DTO as it came, so
       * the rich half is there. Stripping only the declared body would leave the same words beside it.
       */
      const d = ch.entity as EngineDraft & { html?: string | null };
      if (d.status !== "sent") return ch;
      if (d.body === null && (d.html ?? null) === null) return ch;
      // The rest of the row stays: the sent list and the address book read it.
      return { ...ch, entity: { ...d, body: null, html: null, bodyOmitted: "sent" } };
    });
  }

  /**
   * Fetch `GET /sync/snapshot` to its end. Answers `true` when the last page committed the cursor, `false` when the
   * route is absent or latched off.
   *
   * - Only the last page may write the cursor, in one flush with its rows. A restart therefore finds cursor "0"
   *   with a prefix, and starts again, or `asOfSeq` with the whole snapshot. Changes committed while paging have
   *   higher seqs and come with the next drain.
   * - `nextCursor` is the server's paging token, handed straight back. The committed cursor is
   *   {@link encodeSeqCursor}'s, never `String(seq)`: the server would refuse that and every drain after it.
   * - A failed first page latches {@link snapshotUnavailable} and the caller replays from `since=0`; a real outage
   *   shows on that very next call. A later page's failure is thrown: rows at `asOfSeq` are in the mirror already,
   *   the seq guard would drop the replay's older changes, and the mailbox would stay short for good.
   * - Pruned per page once the drafts are in, or a door that serves past the window would put its whole reach in
   *   memory. Drafts first, because a draft pins the letter it answers.
   */
  protected async runSnapshot(): Promise<boolean> {
    const snapshot = this.snapshotFn;
    if (!snapshot || this.snapshotUnavailable) return false;
    let cursor: string | undefined;
    let applied = false;
    let draftsIn = false;
    for (;;) {
      let page: SyncSnapshotPage;
      try {
        // Naming the kinds is what lets the calendar's phase follow the mail's, where it is served.
        page = await this.readCeiling(snapshot({
          ...(cursor !== undefined ? { cursor } : {}), ...(this.types ? { types: this.types } : {}),
          ...(this.calendarOnly ? { phase: "calendar", calendarOnly: true } : {}),
        }));
      } catch (err) {
        if (this.calendarOnly) {
          this.noteCalendarAvailability(err);
          throw err;
        }
        if (err instanceof SyncAbortedError) throw err;
        if (applied) throw err; // unsound to fall back — see the note above
        // A timeout says nothing about the route: latched, a dead connection would put this tab on the full replay
        // for its life. The drive fails as a drain, and the next one asks again.
        if (err instanceof MutationRejectedError && err.code === "timeout") throw err;
        this.snapshotUnavailable = true;
        return false; // nothing was written; `since=0` takes over
      }
      this.checkCalendarChanges(page.changes);
      if (!applied) {
        if (this.calendarOnly && this.store.getMeta(CALENDAR_BOOTSTRAP_PENDING) === true) {
          await this.store.resetForBootstrap();
        }
        await this.claimSnapshotPrefix(page.asOfSeq);
      }
      if (page.calendarWindow !== undefined) {
        this.calendarWindow = page.calendarWindow;
      }
      // Before the count and the apply, so neither ever sees the text ({@link OhmailEngine.withoutSentDraftText}).
      if (!this.calendarOnly) page = { ...page, changes: OhmailEngine.withoutSentDraftText(page.changes) };
      const last = page.nextCursor == null || page.nextCursor === "";
      if (last) {
        // Rows and cursor in one flush. Which bucket a change sits in does not matter: they are joined, and each
        // change says its own `op`.
        this.noteApplied(page.changes);
        await this.store.applyResponse({
          changes: { creates: page.changes, updates: [], moves: [], deletes: [] },
          /* The run of the server's store goes into the cursor with the seq (`SyncSnapshotPage.storeGeneration`). A
             server that states none gets the cursor clients have always made. */
          cursor: encodeSeqCursor(page.asOfSeq, page.storeGeneration),
          hasMore: false,
          serverTime: this.now().toISOString(),
        });
        await this.persistReceived();
        // Whether this first load read the calendar whole, for the switch it brought (`calendar.ts`).
        await this.noteCalendarRead(page.calendarWindow !== undefined);
      } else {
        this.noteApplied(page.changes);
        await this.store.applyChanges(page.changes); // rows only — the cursor stays "0"
        await this.persistReceived();
        draftsIn ||= !page.changes.some((c) => c.type === "draft");
        // No row is graced here: a letter's children ride its own page, and the drafts are in.
        if (draftsIn) await this.pruneToPolicy(page.asOfSeq);
      }
      applied = true;
      if (last) this.replacingMirror = false;
      this.notify();
      if (last) return true;
      cursor = page.nextCursor as string;
    }
  }

  /**
   * Every page this engine applies passes here, before the write: the count reads the mirror as it stood, and the
   * listeners read what a letter still says before it becomes a tombstone.
   */
  protected noteApplied(changes: SyncChange[]): void {
    this.countReceived(changes);
    this.settleOrganizerRequests(changes);
    // While anything waits, each page asks the list again: the organizer's act arrives as a page.
    if (changes.length > 0) this.waitingRefused = false;
    if (changes.length > 0 && this.somethingWaits()) this.refreshWaitingOnOrganizer();
    this.noteMessagesRemoved(changes);
    this.noteGateArrivals(changes);
    this.noteStoreChanges(changes);
    this.noteQueueChanges(changes);
    this.noteOfferChanges(changes);
    this.storePages.adopt(changes);
    this.noteCalendarSwitch(changes);
    this.noteDraftRows(changes);
  }

  /**
   * Did this page change the store's list? Read before the apply: a letter the mirror has no record of, or one
   * taken away that was not already a tombstone. A row changing in place is no change of list. An open History
   * reads again on it.
   */
  protected noteStoreChanges(changes: SyncChange[]): void {
    if (changes.some((ch) => ch.type === "message" && (ch.op === "delete"
      ? this.store.record("message", ch.id)?.entity !== null
      : this.store.record("message", ch.id) === undefined))) {
      this.storeChangesRev += 1;
    }
  }

  /**
   * Tell the listeners which letters this page takes away, before the write: afterwards the row is a tombstone and
   * no longer says its mailbox, audience or subject. The web's reply lanes listen. Not limited to live rows:
   * somebody may be answering a letter this device had evicted.
   */
  protected noteMessagesRemoved(changes: SyncChange[]): void {
    if (this.removalListeners.size === 0) return;
    const ids = [...new Set(
      changes.filter((ch) => ch.type === "message" && ch.op === "delete").map((ch) => ch.id),
    )];
    if (ids.length === 0) return;
    const latest = new Map<string, SyncChange>();
    for (const change of changes) {
      if (change.type !== "message") continue;
      if ((latest.get(change.id)?.seq ?? this.store.record("message", change.id)?.seq ?? -1) < change.seq)
        latest.set(change.id, change);
    }
    const applied = new Set<string>();
    for (const change of latest.values()) {
      if (change.op === "delete") applied.add(change.id);
    }
    for (const l of this.removalListeners) {
      // A listener that throws must not stop a drain in the middle of a page.
      try { l(ids, applied); } catch { /* the consumer's own problem */ }
    }
  }

  /**
   * Settle every queued request this page confirms. One without its confirming change stays as it was: no news is
   * no confirmation.
   */
  protected settleOrganizerRequests(changes: SyncChange[]): void {
    if (this.organizerQueue.size === 0 || changes.length === 0) return;
    let settled = false;
    for (const [id, r] of this.organizerQueue) {
      if (!changes.some((ch) => OhmailEngine.confirmsOrganizerRequest(r.mutation, ch))) continue;
      this.organizerQueue.delete(id);
      settled = true;
    }
    if (settled) {
      this.overlayRev++;
      this.notify();
    }
  }

  /**
   * Does this change say the organizer carried that request out? Narrow on purpose: a move by the letter arriving
   * in the folder that was asked for, a delete by its tombstone, a screener decision by the sender's own row. Any
   * other kind answers `false` and the request keeps waiting.
   */
  protected static confirmsOrganizerRequest(m: EngineMutation, ch: SyncChange): boolean {
    switch (m.kind) {
      case "move": {
        if (ch.type !== "message" || ch.id !== m.messageId || ch.op === "delete") return false;
        const to = ch.move?.to ?? (ch.entity as EngineMessage | undefined)?.folder;
        return to === m.folder;
      }
      case "message_delete":
        return ch.type === "message" && ch.id === m.messageId && ch.op === "delete";
      case "screener_decide":
        return ch.type === "screener_sender" && ch.id === m.senderId;
      // A rule request by the rule's own change saying what was asked: the row gone, filing where it was asked, or
      // a row under the created key (the organizer applies a create of an existing key as an edit).
      case "rule_delete":
        return ch.type === "rule" && ch.id === m.ruleId && ch.op === "delete";
      case "rule_update": {
        if (ch.type !== "rule" || ch.id !== m.ruleId || ch.op !== "update") return false;
        const r = ch.entity as RuleDTO | undefined;
        return r !== undefined && canonicalDestination(r.destination) === canonicalDestination(m.destination);
      }
      case "rule_create": {
        if (ch.type !== "rule" || ch.op === "delete") return false;
        const r = ch.entity as RuleDTO | undefined;
        return r !== undefined && r.kind === m.ruleKind && ruleMatchKey(r.match) === ruleMatchKey(m.match)
          && (r.subjectContains ?? null) === (m.subjectContains ?? null)
          && (r.bodyContains ?? null) === (m.bodyContains ?? null);
      }
      default:
        return false;
    }
  }

  /**
   * What waits on the organizer, oldest first. Time decides only `slow`: past {@link ORGANIZER_REQUEST_SLOW_MS} the
   * sentence changes, the request does not.
   */
  organizerRequests(): OrganizerRequestView[] {
    const now = this.now().getTime();
    return [...this.organizerQueue.values()]
      .sort((a, b) => a.at - b.at)
      .map((r) => ({
        id: r.id,
        key: r.key,
        kind: r.mutation.kind,
        messageId: "messageId" in r.mutation ? r.mutation.messageId : null,
        queuedWith: r.queuedWith,
        requestId: r.requestId,
        at: new Date(r.at).toISOString(),
        slow: now - r.at >= ORGANIZER_REQUEST_SLOW_MS,
      }));
  }

  /**
   * What waits on the organizer, as every surface lists it, newest first: the server's list (`GET
   * /organizer-requests`, which outlives this session) merged with this session's requests the server has not
   * listed yet. The server's state wins. A request that is over is not in it; a refusal is, for a day. The first
   * read asks the server, and an answer settles the session's queue.
   */
  waitingOnOrganizer(): WaitingOnOrganizerView[] {
    if (!this.waitingAsked) this.refreshWaitingOnOrganizer();
    const now = this.now().getTime();
    // The rule list is read only when a listed row actually names a rule; an empty or over list sorts nothing.
    // Once read, rules sit in buckets by normalized match, so a lookup scans one match's few rules, not the whole list.
    let buckets: Map<string, ReturnType<typeof rulesList>> | null = null;
    const ruleIdOf = (k: { kind: string; match: string; subjectContains: string | null; bodyContains: string | null }): string | null => {
      buckets ??= (() => {
        const byMatch = new Map<string, ReturnType<typeof rulesList>>();
        for (const r of rulesList(this.read())) {
          const key = ruleMatchKey(r.match);
          const bucket = byMatch.get(key);
          if (bucket) bucket.push(r);
          else byMatch.set(key, [r]);
        }
        return byMatch;
      })();
      const bucket = buckets.get(ruleMatchKey(k.match));
      if (!bucket) return null;
      return bucket.find((r) => r.kind === k.kind
        && (r.subjectContains ?? null) === k.subjectContains && (r.bodyContains ?? null) === k.bodyContains)?.id ?? null;
    };
    const out: WaitingOnOrganizerView[] = [];
    const listed = new Set<string>();
    for (const w of this.waitingServer ?? []) {
      listed.add(w.id);
      if (w.state === "applied" || w.state === "expired") continue;
      // Refused behind a newer decision, which owns the sentence. A `stale` refusal is still listed.
      if (w.state === "refused" && w.refusedReason === "superseded") continue;
      const t = w.target as Record<string, unknown>;
      const rule = (t.rule ?? null) as { kind: string; match: string; subjectContains: string | null; bodyContains: string | null } | null;
      out.push({
        requestId: w.id, kind: w.kind, state: w.state, holder: w.holder, mailboxId: w.mailboxId, decidedAt: w.decidedAt,
        refusedReason: w.refusedReason, target: w.target,
        ruleId: rule ? ruleIdOf(rule) : null,
        messageId: typeof t.messageId === "string" ? t.messageId : null,
        slow: w.state !== "refused" && now - Date.parse(w.decidedAt) >= ORGANIZER_REQUEST_SLOW_MS,
      });
    }
    for (const r of this.organizerQueue.values()) {
      // Listed by the server under any of its ids: the server's rows speak for this press.
      if (r.requestIds.some((id) => listed.has(id))) continue;
      const m = r.mutation;
      out.push({
        requestId: r.requestId, kind: wireKindOf(m), state: "pending", holder: r.queuedWith, mailboxId: null,
        decidedAt: new Date(r.at).toISOString(), refusedReason: null, target: { unknown: true },
        ruleId: "ruleId" in m ? m.ruleId : null,
        messageId: "messageId" in m ? m.messageId : null,
        slow: now - r.at >= ORGANIZER_REQUEST_SLOW_MS,
      });
    }
    return out.sort((a, b) => Date.parse(b.decidedAt) - Date.parse(a.decidedAt));
  }

  /**
   * The rule requests the last read answered `applied`: a reader-only Rules page lays them over a published copy
   * that may lack them. The first call asks, as {@link waitingOnOrganizer} does.
   */
  appliedRuleRequests(): AppliedRuleRequest[] {
    if (!this.waitingAsked) this.refreshWaitingOnOrganizer();
    return (this.waitingServer ?? [])
      .filter((w) => w.state === "applied" && w.kind.startsWith("rule."))
      .map((w) => ({
        requestId: w.id, kind: w.kind, mailboxId: w.mailboxId, decidedAt: w.decidedAt, resolvedAt: w.resolvedAt, target: w.target,
      }));
  }

  /**
   * This install's rule presses not applied yet, newest first: the outbox and the wire, then the requests this
   * session holds, then the server's open ones. A press planned over a published copy needs them, because that copy
   * cannot show them yet.
   */
  unsettledRulePresses(): UnsettledRulePress[] {
    const out: UnsettledRulePress[] = [];
    const ofMutation = (m: EngineMutation): UnsettledRulePress | null => {
      if (m.kind === "rule_create") {
        return { kind: "rule.create", destination: m.destination, key: {
          kind: m.ruleKind, match: m.match, subjectContains: m.subjectContains ?? null, bodyContains: m.bodyContains ?? null,
        } };
      }
      if (m.kind !== "rule_update" && m.kind !== "rule_delete") return null;
      const row = m.key ?? heldRuleKey(m.ruleId) ?? this.storeTruth.get<RuleDTO>("rule", m.ruleId);
      if (!row) return null;
      const key = { kind: row.kind, match: row.match, subjectContains: row.subjectContains ?? null, bodyContains: row.bodyContains ?? null };
      return m.kind === "rule_delete"
        ? { kind: "rule.delete", key, destination: null }
        : { kind: "rule.update", key, destination: m.destination };
    };
    const local = [...this.queue, ...this.inFlight.values()].sort((a, b) => b.at - a.at || b.n - a.n);
    for (const p of local) { const u = ofMutation(p.mutation); if (u) out.push(u); }
    const held = [...this.organizerQueue.values()].sort((a, b) => b.at - a.at);
    const heldIds = new Set(held.flatMap((r) => r.requestIds));
    for (const r of held) { const u = ofMutation(r.mutation); if (u) out.push(u); }
    const server = (this.waitingServer ?? [])
      .filter((w) => (w.state === "pending" || w.state === "sent") && !heldIds.has(w.id))
      .sort((a, b) => Date.parse(b.decidedAt) - Date.parse(a.decidedAt));
    for (const w of server) {
      const t = w.target as { rule?: RuleKeyAddress; destination?: string };
      if (!t.rule || (w.kind !== "rule.create" && w.kind !== "rule.update" && w.kind !== "rule.delete")) continue;
      out.push({ kind: w.kind, key: t.rule, destination: w.kind === "rule.delete" ? null : t.destination ?? null });
    }
    return out;
  }

  /**
   * Ask the server what waits: one read at a time, and an ask during it runs once more after. A request the answer
   * lists as over leaves the session's queue. Never throws.
   */
  refreshWaitingOnOrganizer(): void {
    const ask = this.adapter.organizerRequests?.bind(this.adapter);
    if (!ask) return;
    this.waitingAsked = true;
    if (this.waitingAsk) { this.waitingAgain = true; return; }
    this.lastWaitingReadAt = this.now().getTime();
    this.waitingAsk = (async () => {
      try {
        const rows = await ask();
        this.waitingRefused = false;
        this.waitingServer = rows;
        // A press the server lists under every id it made is the server's to say from now on.
        const listed = new Set(rows.map((w) => w.id));
        for (const [id, r] of this.organizerQueue) {
          if (r.requestIds.length > 0 && r.requestIds.every((rid) => listed.has(rid))) this.organizerQueue.delete(id);
        }
        this.overlayRev++;
        this.notify();
      } catch {
        // A refused read is not retried on a clock: a page with changes or a queued press asks again.
        this.waitingRefused = true;
      } finally {
        this.waitingAsk = null;
        if (this.waitingAgain) { this.waitingAgain = false; this.refreshWaitingOnOrganizer(); }
      }
    })();
  }

  /**
   * Called on the surface's own cadence (the web scheduler's tick, the phone's drain round); the engine owns no
   * timer. Reads only while something waits, not more often than {@link ORGANIZER_REQUESTS_REREAD_MS}, and not
   * after a refused read until a page with changes or a queued press clears it.
   */
  pollWaitingOnOrganizer(): void {
    if (!this.adapter.organizerRequests || !this.somethingWaits() || this.waitingRefused) return;
    if (this.now().getTime() - this.lastWaitingReadAt < ORGANIZER_REQUESTS_REREAD_MS) return;
    this.refreshWaitingOnOrganizer();
  }

  /** Is anything listed or queued as waiting — what keeps the drain asking again. */
  protected somethingWaits(): boolean {
    return this.organizerQueue.size > 0
      || (this.waitingServer ?? []).some((w) => w.state === "pending" || w.state === "sent");
  }

  /**
   * Count the letters a page brings or takes away, read against the mirror before the page is applied. One change per
   * letter counts, the one with the highest seq, as `applyToRecords` decides, so a replayed page adds nothing. A delete
   * subtracts only for a letter that was live here, or the number drifts from the account's own.
   */
  protected countReceived(changes: SyncChange[]): void {
    this.restoreReceivedCount();
    /* A mailbox receipt first: one `mailbox` delete stands for every letter it had
       (`store.ts#cascadeMailboxRemoval`). Apart from the loop below, which counts changes: the page names the
       mailbox, the mirror its letters. */
    const removedMailboxes = new Set<string>();
    for (const ch of changes) {
      if (ch.type === MAILBOX_TYPE && ch.op === "delete") removedMailboxes.add(ch.id);
    }
    const inRemoved = (id: string, ch: SyncChange): boolean => {
      if (removedMailboxes.size === 0) return false;
      const named = (ch.entity as { mailboxId?: unknown } | undefined)?.mailboxId;
      const owner = typeof named === "string"
        ? named
        : this.store.get<EngineMessage>("message", id)?.mailboxId;
      return typeof owner === "string" && removedMailboxes.has(owner);
    };
    const last = new Map<string, SyncChange>();
    for (const ch of changes) {
      if (ch.type !== "message") continue;
      const prev = last.get(ch.id);
      if (prev === undefined || ch.seq >= prev.seq) last.set(ch.id, ch);
    }
    for (const [id, ch] of last) {
      // The arm below answers for every row of that mailbox; counted here too, it would be doubled.
      if (inRemoved(id, ch)) continue;
      const live = this.store.get("message", id) !== undefined;
      if (ch.op === "delete") {
        if (live) this.receivedMessageRows -= 1;
      } else if (!live) this.receivedMessageRows += 1;
    }
    if (removedMailboxes.size === 0) return;
    for (const m of this.store.list<EngineMessage>("message")) {
      if (!removedMailboxes.has(m.mailboxId)) continue;
      this.receivedMessageRows -= 1;
      /* Its body slot goes back too: the cascade tombstones the `message_body`, and a slot without a letter would
         count against {@link BODY_CACHE_MAX}. */
      this.holdBody(m.id, false);
    }
  }

  /**
   * Read the count back once at boot. Every write and read of it comes through here first, and only after the store
   * has loaded, or a zero would stand for the real answer. A mirror from before this key starts at its live
   * letters, because `countReceived` subtracts live rows and would fall below zero.
   */
  protected restoreReceivedCount(): void {
    if (this.receivedRestored || !this.storeLoaded) return;
    this.receivedRestored = true;
    const written = this.store.getMeta<number>(RECEIVED_MESSAGES_META);
    this.receivedMessageRows = typeof written === "number" && Number.isFinite(written)
      ? Math.max(0, Math.trunc(written))
      : this.store.list("message").length;
    this.persistedMessageRows = this.receivedMessageRows;
  }

  /** Write the count beside the page that moved it. A page that moved nothing writes nothing. */
  protected async persistReceived(): Promise<void> {
    if (this.receivedMessageRows === this.persistedMessageRows) return;
    this.persistedMessageRows = this.receivedMessageRows;
    await this.store.setMeta(RECEIVED_MESSAGES_META, this.receivedMessageRows);
  }

  /**
   * Nothing has been received any more. The disk is written only where it still holds a count: a first bootstrap
   * has none, and a 410 wipe empties the meta itself.
   */
  protected async resetReceived(): Promise<void> {
    const written = this.store.getMeta<number>(RECEIVED_MESSAGES_META);
    this.receivedMessageRows = 0;
    this.persistedMessageRows = 0;
    this.receivedRestored = true;
    if (written === undefined || written === 0) return;
    await this.store.setMeta(RECEIVED_MESSAGES_META, 0);
  }

  // Written in a later file of the engine; named here because this one calls them.
  protected abstract noteDraftRows(changes: readonly SyncChange[]): void;
  protected abstract readCeiling<T>(read: Promise<T>): Promise<T>;
  protected abstract noteCalendarSwitch(changes: SyncChange[]): void;
  protected abstract noteCalendarRead(served: boolean): Promise<void>;
}

/** The engine's class as this file's bodies name it: the statics they read are declared here. */
const OhmailEngine = EngineHydration;
