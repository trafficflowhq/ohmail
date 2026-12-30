import type { EngineDraft, EngineMessage, WithheldMarker } from "@ohmail/wire";
import {
  HISTORY_PAGE_ROWS, type StorePage, storePageKey, type StorePageOpts, type StorePageOutcome, type StoreSearchKey,
  storeSearchList, storeSearchPageKey, type StoreTimelineOutcome,
} from "../store-pages.js";
import { DRAFT_CREATE_RECEIPT_TYPE, type SyncChange } from "../types.js";
import { EngineArchive } from "./archive.js";
import {
  errorClassOf, type ServerSearchOpts, type ServerSearchOutcome, type ServerSearchSort,
} from "./server-wire.js";

type OffMirrorBody =
  | { state: "ready"; text: string; html: string | null; withheld?: WithheldMarker; damaged?: true }
  | { state: "unavailable" }
  | { state: "failed"; errorClass: string };

export abstract class EngineTimeline extends EngineArchive {
  private storePageEpoch = 0;
  // ── the store's timeline: History, paged ─────────────────────────────────

  /** Can History read the store — both doors, the pages and the month rail. `false` for the demo. */
  storePagesAvailable(): boolean {
    return this.listOlderFn !== null && this.timelineFn !== null;
  }

  /** `GET /messages/timeline` — the total and the months. Single-flight; never rejects. */
  async timeline(): Promise<StoreTimelineOutcome> {
    const fn = this.timelineFn;
    if (fn === null) return { state: "unavailable" };
    if (this.timelineCall !== null) return this.timelineCall;
    const call = Promise.resolve()
      .then(() => fn())
      .then((wire): StoreTimelineOutcome => (wire === null ? { state: "unavailable" } : { state: "ready", timeline: wire }))
      .catch((err: unknown): StoreTimelineOutcome => ({ state: "failed", errorClass: errorClassOf(err) }))
      .finally(() => {
        // An old completion must not clear a newer visit's read; only its own clears it.
        if (this.timelineCall === call) this.timelineCall = null;
      });
    this.timelineCall = call;
    return call;
  }

  /**
   * ONE PAGE OF THE STORE'S TIMELINE — `GET /messages?view=all`, strictly below `before` or after
   * `cursor`. The rows are held in the bounded page cache and NEVER written into the mirror (the
   * rule `searchServer` states for hits). A cached page answers without a request; single-flight
   * per page; never rejects.
   */
  async pageStore(view: "all", opts: StorePageOpts = {}): Promise<StorePageOutcome> {
    const fn = this.listOlderFn;
    if (fn === null) return { state: "unavailable" };
    const limit = Math.max(1, Math.min(HISTORY_PAGE_ROWS, opts.limit ?? HISTORY_PAGE_ROWS));
    const key = storePageKey(view, opts, limit);
    const held = opts.fresh ? undefined : this.storePages.get(key);
    if (held !== undefined) return { state: "ready", items: held.items, nextCursor: held.nextCursor };
    const epoch = this.storePageEpoch;
    const flightKey = `${epoch}:${this.storePages.era()}:${key}${opts.fresh ? "!" : opts.transient ? "~" : ""}`;
    const inFlight = this.storePageCalls.get(flightKey);
    if (inFlight) return inFlight;
    const asked = this.storePages.asked();
    const call = Promise.resolve()
      .then(() => fn(view, {
        limit,
        ...(opts.cursor ? { cursor: opts.cursor } : {}),
        ...(!opts.cursor && opts.before ? { startBelow: opts.before } : {}),
        ...(!opts.cursor && opts.seek ? { seek: opts.seek } : {}),
      }))
      .then((wire): StorePageOutcome => {
        if (wire === null) return { state: "unavailable" };
        const page = { items: Array.isArray(wire.items) ? wire.items : [], nextCursor: wire.nextCursor };
        if (epoch === this.storePageEpoch && !opts.transient && !opts.fresh) {
          this.storePages.put(key, page, opts.at, "all", asked);
        }
        return { state: "ready", ...page, ...(opts.fresh ? { asked } : {}) };
      })
      .catch((err: unknown): StorePageOutcome => ({ state: "failed", errorClass: errorClassOf(err) }))
      .finally(() => {
        this.storePageCalls.delete(flightKey);
      });
    this.storePageCalls.set(flightKey, call);
    return call;
  }

  /** The cached page for this request, or `undefined` — a render's synchronous read. */
  peekStorePage(view: "all", opts: StorePageOpts = {}): EngineMessage[] | undefined {
    const limit = Math.max(1, Math.min(HISTORY_PAGE_ROWS, opts.limit ?? HISTORY_PAGE_ROWS));
    return this.storePages.get(storePageKey(view, opts, limit))?.items;
  }

  /**
   * A page row as it stands NOW: a verb's overlay first (moved, tagged, or gone at the press), the
   * mirror's own row where it holds one (read state, tags and triage stay live), `null` where the
   * mirror records it gone, else the cache's newest copy of the row — a later delta's, if one came.
   */
  storePageRow(item: EngineMessage): EngineMessage | null {
    const pending = this.readerView.overlaid("message", item.id);
    if (pending !== undefined) return (pending.entity as EngineMessage | null) ?? null;
    const live = this.readerView.get<EngineMessage>("message", item.id);
    if (live !== undefined) return live;
    return this.store.record("message", item.id) !== undefined ? null : this.storePages.resolve(item);
  }

  /** The letter with this id as the store last told it, if a page brought it: held still, or gone from the cache since. */
  storePageRowById(id: string): EngineMessage | undefined {
    return this.storePages.find(id);
  }

  /** Whether the store said a page's letter is deleted, or its mailbox removed. */
  storePageRowGone(id: string): boolean {
    return this.storePages.gone(id);
  }

  /**
   * A BODY FOR A ROW THE MIRROR DOES NOT HOLD — a store page's, a search hit's. Read on open and
   * RETURNED, never written: a body record without its message row is exactly what the mirror's
   * bounds forbid. A mirror row takes `hydrateBody` instead. Never rejects.
   */
  readBodyOffMirror(messageId: string, opts: { retry?: boolean } = {}): Promise<OffMirrorBody> {
    const current = this.offMirrorBodyCalls.get(messageId);
    if (current && !opts.retry) return current;
    const call: Promise<OffMirrorBody> = this.fetchOffMirrorBody(messageId).finally(() => {
      if (this.offMirrorBodyCalls.get(messageId) === call) this.offMirrorBodyCalls.delete(messageId);
    });
    this.offMirrorBodyCalls.set(messageId, call);
    return call;
  }

  private readonly offMirrorBodyCalls = new Map<string, Promise<OffMirrorBody>>();

  private async fetchOffMirrorBody(messageId: string): Promise<OffMirrorBody> {
    try {
      const wire = await this.adapter.fetchBody(messageId, { urgent: true });
      if (wire === null) return { state: "unavailable" };
      return {
        state: "ready",
        text: typeof wire.text === "string" ? wire.text : "",
        html: typeof wire.html === "string" ? wire.html : null,
        ...(wire.withheld ? { withheld: wire.withheld } : {}),
        ...(wire.damaged ? { damaged: true as const } : {}),
      };
    } catch (err) {
      return { state: "failed", errorClass: errorClassOf(err) };
    }
  }

  /** Rows the page cache holds — what the bounds census reads. */
  storePageCacheRows(): number {
    return this.storePages.rows();
  }

  /** Moves with every page put, evicted, cleared or updated by a delta — a walker's memo key. */
  storePagesRevision(): number {
    return this.storePages.revision();
  }

  /**
   * HOLD A FRESH PAGE where the page it was asked as is cached — History's refresh places page one
   * only once the positions below it have moved, so no render reads the new rows at the old slots.
   */
  holdStorePage(view: "all", opts: StorePageOpts, page: StorePage, at: number): void {
    const limit = Math.max(1, Math.min(HISTORY_PAGE_ROWS, opts.limit ?? HISTORY_PAGE_ROWS));
    this.storePages.put(storePageKey(view, opts, limit), page, at, "all");
  }

  /** Moves when an applied page changed the store's list (an arrival, or a message taken away) — an open History's cue. */
  storeChanges(): number {
    return this.storeChangesRev;
  }

  /**
   * DRAINS THAT COMPLETED — bumped only at the settle, after the freshness stamp and before its one
   * publish, so a subscriber reading it sees a server that answered a whole drain. A drain that
   * throws never reaches it. A read that failed for want of the network is asked again on it.
   */
  drainsCompleted(): number {
    return this.drainsDone;
  }

  /** Drains begun, the count raised at the start: one in the air is counted here, not yet in {@link drainsCompleted}. */
  drainsBegun(): number {
    return this.drainEpoch;
  }

  /** The drain of the last one that reached its settle — a sync answered since a number was taken. */
  lastSettledDrain(): number {
    return this.settledEpoch;
  }

  /**
   * THE ROW A CONFIRMED `draft_save` CREATE MADE, by its key — on every road it confirmed by, the
   * reconnect flush and a boot's replay included, where no surface holds the result. An editor
   * whose create waited offline takes its row from here. Bounded, oldest dropped.
   */
  createdDraftOf(key: string): { id: string; revision: string | null } | null {
    const receipt = this.store.get<{ id: string; revision: string | null }>(DRAFT_CREATE_RECEIPT_TYPE, key);
    const known = receipt && (this.store.get("draft", receipt.id) || this.store.isTombstoned?.("draft", receipt.id));
    return this.createdDrafts.get(key) ?? (known ? receipt : null);
  }

  async forgetDraftCreateReceipt(key: string): Promise<void> {
    if (this.store.get(DRAFT_CREATE_RECEIPT_TYPE, key))
      await this.store.pruneSerialized([{ type: DRAFT_CREATE_RECEIPT_TYPE, id: key }]);
  }

  /**
   * THE KEY OF THE `draft_save` CREATE STILL WAITING THAT PAINTS `draftId`, or `null` for a row the
   * server holds. That id is local until the create confirms: a door binds the create, never the id.
   */
  pendingCreateOf(draftId: string): string | null {
    const painted = this.read().get<EngineDraft>("draft", draftId)?.pendingCreate;
    return typeof painted === "string" ? painted : null;
  }

  protected draftCreateReceipt(id: string, said: string | undefined, changes: readonly SyncChange[]) {
    const echo = changes.find((c) => c.type === "draft" && c.id === id)?.entity as { contentRevision?: unknown } | null | undefined;
    const revision = said ? said
      : typeof echo?.contentRevision === "string" && echo.contentRevision !== "" ? echo.contentRevision : null;
    return { id, revision };
  }

  protected noteCreatedDraft(key: string, receipt: { id: string; revision: string | null }): void {
    this.createdDrafts.delete(key);
    this.createdDrafts.set(key, receipt);
    while (this.createdDrafts.size > 64) this.createdDrafts.delete(this.createdDrafts.keys().next().value!);
  }

  /** Drop the cached pages — a History visit starts from the store's present; `list` narrows it. */
  resetStorePages(list?: string): void {
    if (list === undefined || list === "all") {
      this.storePageEpoch += 1;
      // A new visit reads the store's timeline of THAT visit; a search-only reset keeps the read.
      this.timelineCall = null;
    }
    this.storePages.clear(list);
  }

  /**
   * ONE PAGE OF A SEARCH — {@link searchServer}'s first-page read, its rows held in the same
   * bounded page cache as History's, under the question's own list and the cursor that asked it.
   * A cached page answers without a request; a `transient` step is answered, never cached.
   */
  async pageSearch(
    key: StoreSearchKey,
    opts: { cursor?: string | null; at?: number; transient?: boolean; lane?: ServerSearchOpts["lane"]; signal?: AbortSignal; readSignal?: AbortSignal } = {},
  ): Promise<ServerSearchOutcome> {
    const cursor = opts.cursor ?? null;
    const pageKey = storeSearchPageKey(key, cursor, HISTORY_PAGE_ROWS);
    const held = this.storePages.get(pageKey);
    if (held !== undefined) {
      return {
        state: "ready", items: held.items, total: held.items.length, tier: "exact", totalExact: false, ms: null,
        nextCursor: held.nextCursor, bounded: false, indexed: null, facets: null,
      };
    }
    const asked = this.storePages.asked();
    // One row per conversation: Search draws a conversation once, as every other list does.
    const out = await this.searchServer(key.query, {
      limit: HISTORY_PAGE_ROWS, parts: "page", group: "conversation",
      ...(key.sort ? { sort: key.sort as ServerSearchSort } : {}),
      ...(cursor !== null ? { cursor } : {}),
      ...(key.filters ? { filters: key.filters } : {}),
      ...(opts.lane ? { lane: opts.lane } : {}),
      ...(opts.readSignal || opts.signal ? { signal: opts.readSignal ?? opts.signal } : {}),
    });
    // A page the store cut short is asked again, never kept; a request abandoned on the way
    // (its leave aborted, or the visit replaced it) never replaces what a newer visit cached.
    if (out.state === "ready" && !opts.transient && out.partial === undefined && !opts.signal?.aborted) {
      this.storePages.put(pageKey, { items: out.items, nextCursor: out.nextCursor }, opts.at, storeSearchList(key), asked);
    }
    return out;
  }

  /** The cached Search page for this cursor, or `undefined` — a render's synchronous read. */
  peekSearchPage(key: StoreSearchKey, cursor: string | null): EngineMessage[] | undefined {
    return this.storePages.get(storeSearchPageKey(key, cursor, HISTORY_PAGE_ROWS))?.items;
  }
}
