/**
 * HISTORY AND SEARCH AS THE STORE'S PAGES, framework-free — the one list mechanism both the
 * browser and the phone render. Every row is a slot; rows come from the engine's bounded page
 * cache, placed by every page start and end the walk has seen (positions, never rows). A slot far
 * from any known position is reached by UNCACHED walk steps, so a walk never evicts what is on
 * screen, and a page evicted off screen is asked again from its own position on the way back.
 */
import type { EngineMessage } from "@ohmail/wire";
import { errorClassOf, type OhmailEngine, type ServerSearchFacets, type ServerSearchOutcome } from "./engine.js";
import { searchConversationKeyOf } from "./selectors.js";
import {
  HISTORY_PAGE_ROWS, segmentAt, storeInstantOf, storeKeyOf, storeSearchList, timelineSegments,
  type StoreKeyset, type StoreMonthSeek, type StoreSearchKey, type StoreTimeline, type TimelineSegment,
} from "./store-pages.js";
import type { SearchPhaseVerdict, WindowSearchPhases } from "./search-phases.js";

/** How long a list waits for the store before it says so — Search's ceiling. */
export const STORE_ANSWER_TIMEOUT_MS = 15_000;
/** A search walk's "not finished" cause where the store cut its pages short (its time limit, or its searches busy). */
export const STORE_CUT_SHORT = "cut_short";

/** A page that failed is asked again no sooner than this, on the window's next move. */
export const STORE_PAGE_RETRY_MS = 5_000;

/** The walk's retry wait runs on this clock: monotonic, so a correction cannot freeze the wait. */
const pageClock = () => performance.now();

/**
 * How many EMPTY PAGES WITH A CURSOR a walk follows in a row by itself. A store may rightly answer
 * one (a filter without words reads a bounded number of letters a page); past this many the walk
 * waits for a person's "look further" ({@link PagedWalk.further}).
 */
export const EMPTY_PAGES_FOLLOWED = 5;

export type StoreTimelineState = "unavailable" | "loading" | "ready" | "unanswered";

/** One page as a walk reads it: its rows and the position the page after it starts from. */
export type PageAnswer<A> =
  | { state: "ready"; items: readonly EngineMessage[]; next: A | null }
  | { state: "failed" | "unavailable"; errorClass?: string };

/** Where a walk reads its pages: History's keyset pages, Search's cursor pages. */
export interface PageSource<A> {
  ask(anchor: A | null, o: { at: number; transient: boolean }): Promise<PageAnswer<A>>;
  /** The cached page asked at this anchor, or `undefined`. */
  peek(anchor: A | null): readonly EngineMessage[] | undefined;
  /** A row's own position, when rows carry one (a keyset does; a cursor does not). */
  anchorOf?: (m: EngineMessage) => A;
  /** Drop a page's leading rows another held page already shows (a cursor seam can overlap). */
  dedupe?: boolean;
  /**
   * FIRST CLAIM BY THIS KEY (Search's conversations): a row whose key a page at an earlier slot already shows, or an
   * earlier row of its own page, is hidden as its page lands, so the rows above never move. Covers `dedupe`.
   */
  foldKey?: (m: EngineMessage) => string;
}

interface Run<A> {
  start: number;
  anchor: A | null;
}

/**
 * THE WALK: runs of cached pages at their slots, the anchors every page end has taught, at most
 * one request per direction in flight, a failed position asked again only after
 * {@link STORE_PAGE_RETRY_MS}. Positions are kept for every page seen; rows never are.
 */
/** A page asked and not answered yet: the slot it was asked for, and the rows placed above by then. */
interface Flight {
  readonly start: number;
  readonly moved: number;
}

/** A page that hides keys an earlier page claimed: its slot, the cursor that asks it, and whether a follow placed it. */
interface Shadow<A> {
  readonly start: number;
  readonly anchor: A | null;
  readonly followed: boolean;
  readonly keys: ReadonlySet<string>;
}

const sameAnchor = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A page's rows without the hidden ones, a letter it repeats drawn once. By id, so the page may be read again shorter. */
function unfolded(items: readonly EngineMessage[], hide: ReadonlySet<string>): EngineMessage[] {
  const drawn = new Set<string>();
  return items.filter((m) => !hide.has(m.id) && !drawn.has(m.id) && drawn.add(m.id));
}

export class PagedWalk<A> {
  private runs: Run<A>[] = [];
  private anchors = new Map<number, A | null>([[0, null]]);
  private skips = new Map<number, number>();
  private inFlight = { down: false, up: false };
  /** The pages asked and not answered yet: {@link dropBelow} takes back those at or below its cut. */
  private air = new Set<Flight>();
  /** The newest slot wanted in each lane — asked when the lane frees, so a walk outlives the move that began it. */
  private owed: { down: number | null; up: number | null } = { down: null, up: null };
  /** The last page answered was a failure — the rows it would have filled say so. */
  failing = false;
  private failedAt = new Map<string, number>();
  private epoch = 0;
  private heldKey = "";
  private heldRows: { start: number; items: readonly EngineMessage[] }[] = [];
  /** Rows kept drawn at their slots while a new frame's pages are asked — {@link reframe}. */
  private stand: { start: number; items: readonly EngineMessage[] }[] = [];
  /** Rows placed above every position so far — an answer asked before a move lands that much lower. */
  private moved = 0;
  /** The slot past the last row, once a page answered that it was the last. */
  end: number | null = null;
  /** The furthest slot any page has reached. */
  reached = 0;
  /** Empty pages with a cursor followed in a row at the furthest slot. */
  private emptyRun = 0;
  /** The walk followed {@link EMPTY_PAGES_FOLLOWED} empty pages in a row and asks no more until {@link further}. */
  atBound = false;
  /** Slots whose position a follow taught: the page above them landing again keeps it. */
  private followed = new Set<number>();
  /** What each page of a cursor's walk placed and handed on (its rows' count, its next), by its slot — {@link dropBelow}. */
  private ends = new Map<number, string>();
  /** The ids each page hides by its source's fold ({@link PageSource.foldKey}), by its slot. */
  private hidden = new Map<number, ReadonlySet<string>>();
  /** The slot of the page that first showed each fold key ({@link PageSource.foldKey}). */
  private claims = new Map<string, number>();
  /** The pages that hide a key an earlier page claimed, down the walk: giving such a key up changes the list from there. */
  private shadows: Shadow<A>[] = [];

  constructor(
    private readonly engine: OhmailEngine,
    private readonly source: PageSource<A>,
    private readonly hooks: {
      clock: () => number;
      rev: () => number;
      changed: () => void;
      /** Is slot `p` inside the list at all — History's timeline bound. */
      inside?: (p: number) => boolean;
      /** The walker's own anchor at or above `p` — History's month starts. */
      extra?: (p: number) => { start: number; anchor: A | null } | null;
      /** Start directly at a distant slot when the store can resolve its rank. */
      seek?: (p: number) => A | undefined;
      /** Retry the wanted slot from an ordinary anchor after a rejected direct seek. */
      retryAtAnchor?: (anchor: A | null, errorClass: string | undefined) => boolean;
      landed?: (start: number, transient: boolean, answer: Extract<PageAnswer<A>, { state: "ready" }>) => void;
      failed?: (start: number, errorClass: string | null) => void;
      /** The walk met {@link EMPTY_PAGES_FOLLOWED} empty pages in a row and waits for {@link further}. */
      bound?: () => void;
    },
  ) {}

  /** A new walk: nothing that answers for the old one is read. */
  reset(): void {
    this.epoch += 1;
    this.runs = [];
    this.anchors = new Map([[0, null]]);
    this.skips.clear();
    this.inFlight = { down: false, up: false };
    this.air.clear();
    this.owed = { down: null, up: null };
    this.failing = false;
    this.failedAt.clear();
    this.end = null;
    this.reached = 0;
    this.emptyRun = 0;
    this.atBound = false;
    this.followed.clear();
    this.ends.clear();
    this.hidden.clear();
    this.claims.clear();
    this.shadows = [];
    this.heldKey = "";
    this.stand = [];
  }

  /** The walk ended: answers still in the air are not read. */
  stop(): void {
    this.epoch += 1;
    this.air.clear();
  }

  /** The cached rows of each live run — recomputed when the walk or the page cache moved. */
  held(): { start: number; items: readonly EngineMessage[] }[] {
    const key = `${this.hooks.rev()}:${this.engine.storePagesRevision()}`;
    if (key === this.heldKey) return this.heldRows;
    const out: { start: number; items: readonly EngineMessage[] }[] = [];
    for (const r of this.runs) {
      const items = this.source.peek(r.anchor);
      const hide = this.hidden.get(r.start);
      if (items !== undefined) {
        out.push({ start: r.start, items: hide !== undefined ? unfolded(items, hide) : items.slice(this.skips.get(r.start) ?? 0) });
      }
    }
    this.heldKey = key;
    this.heldRows = out;
    return out;
  }

  /** The cached page rows that start at slot `start`, or `undefined`. */
  pageAt(start: number): readonly EngineMessage[] | undefined {
    return this.held().find((h) => h.start === start)?.items;
  }

  /** The row in slot `i`: a message, `"gone"` where it was deleted, `null` not fetched. */
  rowAt(i: number): EngineMessage | "gone" | null {
    const row = this.letterAt(i);
    return row === null ? null : this.engine.storePageRow(row) ?? "gone";
  }

  /** The letter slot `i` holds, as its page has it; `null` not fetched. */
  letterAt(i: number): EngineMessage | null {
    return this.freshAt(i) ?? this.standingAt(i);
  }

  /** A held page's row at slot `i` — what the walk has read in its present frame. */
  private freshAt(i: number): EngineMessage | null {
    for (const h of this.held()) {
      const k = i - h.start;
      if (k >= 0 && k < h.items.length) return h.items[k]!;
    }
    return null;
  }

  /** Every page drawn now — the held ones and the standing ones — at its slot. */
  drawn(): { start: number; items: readonly EngineMessage[] }[] {
    return [...this.held(), ...this.stand];
  }

  private standingAt(i: number): EngineMessage | null {
    for (const h of this.stand) {
      const k = i - h.start;
      if (k >= 0 && k < h.items.length) return h.items[k]!;
    }
    return null;
  }

  /**
   * THE STORE'S NEW FRAME, TAKEN WHILE THE VISIT IS OPEN — a change below the pages read (an older
   * arrival, a message taken away) moved positions this walk cannot place. Every position goes and
   * page one lands at once; the rows `stand` names stay drawn at their slots until pages asked again
   * cover them, so no mounted slot reads null in between.
   */
  reframe(pageOne: Extract<PageAnswer<A>, { state: "ready" }>, stand: { start: number; items: readonly EngineMessage[] }[]): void {
    this.reset();
    this.stand = stand;
    this.land(0, null, false, pageOne);
  }

  /** Ask the page that starts at `start`, from `anchor`; a `transient` step only learns positions. */
  fetch(start: number, anchor: A | null, dir: "down" | "up", transient = false): void {
    const epoch = this.epoch;
    const flight: Flight = { start, moved: this.moved };
    this.inFlight[dir] = true;
    this.air.add(flight);
    void this.source.ask(anchor, { at: start, transient }).then((out) => {
      if (!this.air.delete(flight)) return;
      if (epoch !== this.epoch) {
        // The list was cut below this page while it was in the air: it lands, and asks for nothing.
        if (out.state === "ready") this.land(this.slotOf(flight), anchor, transient, out);
        return;
      }
      this.inFlight[dir] = false;
      // Rows arrived above while this was in the air: it lands lower by as many. (Page one's own
      // null anchor is asked by `start` alone, before a visit can move.)
      const at = this.slotOf(flight);
      if (out.state === "failed" && this.hooks.retryAtAnchor?.(anchor, out.errorClass)) {
        const wanted = this.owed[dir] ?? at;
        this.owed[dir] = null;
        if (this.freshAt(wanted) === null) this.ask(wanted, dir);
        return;
      }
      const furthest = at === this.reached;
      const placed = this.land(at, anchor, transient, out);
      // AN EMPTY PAGE WITH A CURSOR IS NOT AN ANSWER: at the furthest slot the walk asks the page
      // after it at once, from the same slot, up to EMPTY_PAGES_FOLLOWED in a row. The slot is read
      // after the landing: a page that lands empty where it had rows is the list's end now (`dropBelow`).
      if (!transient && out.state === "ready") {
        if (placed === 0 && out.next !== null && at === this.reached) {
          this.follow(at, out.next);
          return;
        }
        if (dir === "down" && furthest && placed !== null && placed > 0) this.emptyRun = 0;
      }
      // The lane is free: the newest slot wanted in it is asked now (a walk's next step, or a
      // move made while this was in the air), unless a page holds it or this answer taught nothing.
      const owed = this.owed[dir];
      if (owed !== null && out.state === "ready" && out.items.length > 0 && this.freshAt(owed) === null) this.ask(owed, dir);
    });
  }

  /** Where a page still in the air lands now: lower by the rows placed above since it was asked. */
  private slotOf(flight: Flight): number {
    return flight.start + this.moved - flight.moved;
  }

  /** The followed page's cursor is the slot's position now; its page is asked unless the bound is met. */
  private follow(start: number, next: A): void {
    this.anchors.set(start, next);
    this.followed.add(start);
    this.skips.delete(start);
    this.emptyRun += 1;
    if (this.emptyRun < EMPTY_PAGES_FOLLOWED) {
      this.fetch(start, next, "down");
      return;
    }
    this.atBound = true;
    this.hooks.bound?.();
    this.hooks.changed();
  }

  /** LOOK FURTHER: past the bound, the next {@link EMPTY_PAGES_FOLLOWED} pages from where the walk stopped. */
  further(): void {
    if (!this.atBound || this.inFlight.down) return;
    this.atBound = false;
    this.emptyRun = 0;
    this.fetch(this.reached, this.anchors.get(this.reached) ?? null, "down");
  }

  /**
   * A page's answer, at slot `start`: its run, the anchor after it, and how far the walk reached.
   * Returns how many new rows it placed, `null` for a failure.
   */
  private land(start: number, anchor: A | null, transient: boolean, out: PageAnswer<A>): number | null {
    const key = JSON.stringify([start, anchor]);
    if (out.state !== "ready") {
      this.failing = out.state === "failed";
      this.failedAt.set(key, this.hooks.clock());
      this.hooks.failed?.(start, out.state === "failed" ? out.errorClass ?? null : null);
      this.hooks.changed();
      return null;
    }
    this.failedAt.delete(key);
    this.failing = false;
    // The fold is asked at every landing, a transient step's too: the slots after a page are counted from what it shows.
    const fold = this.source.foldKey ? this.hideFor(start, anchor, out.items, this.source.foldKey) : null;
    const hide = fold?.hide ?? null;
    const skip = hide !== null ? 0 : !transient && this.source.dedupe ? this.skipFor(start, out.items) : this.skips.get(start) ?? 0;
    const len = hide !== null ? unfolded(out.items, hide).length : Math.max(0, out.items.length - skip);
    if (hide !== null) this.hidden.set(start, hide);
    const next = out.next ?? (this.source.anchorOf && out.items.length > 0
      ? this.source.anchorOf(out.items[out.items.length - 1]!) : null);
    // A cursor's page that lands again and no longer leads to what the walk holds below it (another
    // number of rows, or another next: none where it had one, one where it had none) takes all of it back. One that
    // keeps its end, but gives up or takes a conversation of a page below, takes back the list from that page on.
    if (!this.source.anchorOf) {
      const end = JSON.stringify([len, out.next]);
      if (!transient && (this.ends.get(start) ?? end) !== end) this.dropBelow(start);
      else if (fold?.from) this.dropFrom(fold.from);
      if (!transient && len > 0) this.ends.set(start, end);
    }
    // A slot a follow placed keeps that position: this page's own next is the first empty page's again.
    if (len > 0 && next !== null && !this.followed.has(start + len)) this.anchors.set(start + len, next);
    this.reached = Math.max(this.reached, start + len);
    if (out.next === null && !this.source.anchorOf) this.end = start + len;
    if (!transient) {
      this.skips.set(start, skip);
      // Positions whose page the engine has since evicted go with this one's arrival.
      this.runs = [
        ...this.runs.filter((r) => r.start !== start && this.source.peek(r.anchor) !== undefined),
        { start, anchor },
      ];
      // A standing page goes once every slot it drew is read again.
      if (this.stand.length > 0) {
        this.heldKey = "";
        this.stand = this.stand.filter((h) => h.items.some((_, k) => this.freshAt(h.start + k) === null));
      }
    }
    this.hooks.landed?.(start, transient, out);
    this.hooks.changed();
    return len;
  }

  /**
   * A CURSOR'S PAGE LANDED AGAIN WITH ANOTHER END (its rows' count or its next): every position below
   * it was counted from its old end and reached by its old next, and no row of a cursor's page says
   * where it is. They all go, with their answers still in the air; the list ends at this page until its
   * own next is asked, as on the first way down. A page above that is being read still lands when it answers, for
   * its rows are in the cache then and only the landing says which of them stand; it holds no lane any more.
   */
  private dropBelow(start: number): void {
    const above = <V>(m: Map<number, V>): Map<number, V> => new Map([...m].filter(([s]) => s <= start));
    this.epoch += 1;
    for (const flight of this.air) if (this.slotOf(flight) >= start) this.air.delete(flight);
    this.inFlight = { down: false, up: false };
    this.owed = { down: null, up: null };
    this.runs = this.runs.filter((r) => r.start < start);
    this.anchors = above(this.anchors);
    this.skips = above(this.skips);
    this.hidden = above(this.hidden);
    this.claims = new Map([...this.claims].filter(([, s]) => s <= start));
    this.shadows = this.shadows.filter((h) => h.start <= start);
    this.ends = new Map([...this.ends].filter(([s]) => s < start));
    this.followed = new Set([...this.followed].filter((s) => s <= start));
    this.end = null;
    this.reached = start;
    this.emptyRun = 0;
    this.atBound = false;
  }

  /**
   * THE LIST IS TAKEN BACK FROM ONE PAGE ON, that page included: what it hides or shows has changed with a page above.
   * Every page before it keeps its slot and stays drawn; the walk goes on by this page's own cursor.
   */
  private dropFrom(from: Shadow<A>): void {
    this.dropBelow(from.start);
    const before = <V>(m: Map<number, V>): Map<number, V> => new Map([...m].filter(([s]) => s < from.start));
    this.skips = before(this.skips);
    this.hidden = before(this.hidden);
    this.claims = new Map([...this.claims].filter(([, s]) => s < from.start));
    const at = this.shadows.findIndex((h) => h.start === from.start && sameAnchor(h.anchor, from.anchor));
    if (at >= 0) this.shadows.splice(at);
    this.anchors.set(from.start, from.anchor);
    // A page behind a wholly hidden one stands at that one's slot: the page above must not hand its own next to it.
    if (from.followed) this.followed.add(from.start);
    else this.followed.delete(from.start);
  }

  /**
   * `k` ROWS ARRIVED ABOVE THE FIRST: every held position moves down by `k`, and a fresh page one
   * is placed at slot 0 in the same step, so no read sees the new rows at the old slots. `null`
   * where page one is not held (the reader is deep): it is asked from slot 0 when the window nears.
   */
  place(k: number, pageOne: Extract<PageAnswer<A>, { state: "ready" }> | null): void {
    const down = <V>(m: Map<number, V>): [number, V][] => [...m].filter(([s]) => s > 0).map(([s, v]) => [s + k, v]);
    this.moved += k;
    this.runs = this.runs.filter((r) => r.start > 0).map((r) => ({ start: r.start + k, anchor: r.anchor }));
    this.anchors = new Map<number, A | null>([[0, null], ...down(this.anchors)]);
    this.skips = new Map(down(this.skips));
    this.hidden = new Map(down(this.hidden));
    this.claims = new Map([...this.claims].filter(([, s]) => s > 0).map(([key, s]) => [key, s + k]));
    this.shadows = this.shadows.filter((h) => h.start > 0).map((h) => ({ ...h, start: h.start + k }));
    this.followed = new Set([...this.followed].filter((s) => s > 0).map((s) => s + k));
    this.ends = new Map(down(this.ends));
    this.owed = { down: this.owed.down === null ? null : this.owed.down + k, up: this.owed.up === null ? null : this.owed.up + k };
    this.failedAt.clear();
    if (this.end !== null) this.end += k;
    this.reached += k;
    this.heldKey = "";
    this.stand = this.stand.map((h) => ({ start: h.start + k, items: h.items }));
    if (pageOne !== null) this.land(0, null, false, pageOne);
    else this.hooks.changed();
  }

  /**
   * The ids of a landing page's rows whose key a page at an earlier slot claimed, or another row above in the page: the
   * page claims the rest. A letter the page repeats is not hidden by its id, which is the row that stays: {@link unfolded}
   * draws it once. `from`: the first page below that no longer stands as it was counted, because this one, read again,
   * took a key that page showed or gave up one it hides.
   */
  private hideFor(
    start: number,
    anchor: A | null,
    items: readonly EngineMessage[],
    keyOf: (m: EngineMessage) => string,
  ): { hide: ReadonlySet<string>; from: Shadow<A> | null } {
    const hide = new Set<string>();
    const kept = new Set<string>();
    const here = new Set<string>();
    const behind = new Set<string>();
    let taken: number | null = null;
    for (const m of items) {
      const key = keyOf(m);
      const owner = this.claims.get(key);
      if (here.has(key) || (owner !== undefined && owner < start)) {
        if (!here.has(key)) behind.add(key);
        if (!kept.has(m.id)) hide.add(m.id);
        continue;
      }
      if (owner !== undefined && owner > start) taken = Math.min(taken ?? owner, owner);
      kept.add(m.id);
      here.add(key);
      this.claims.set(key, start);
    }
    // A page read again claims anew: what it held before and holds no more is free for the pages after it.
    const freed = new Set<string>();
    for (const [key, owner] of this.claims) {
      if (owner !== start || here.has(key)) continue;
      this.claims.delete(key);
      freed.add(key);
    }
    this.shade({ start, anchor, followed: this.followed.has(start), keys: behind });
    const shadow = freed.size === 0 ? undefined : this.shadows.find((h) => h.start > start && [...h.keys].some((k) => freed.has(k)));
    if (taken === null || (shadow !== undefined && shadow.start <= taken)) return { hide, from: shadow ?? null };
    const showed = { start: taken, anchor: this.anchors.get(taken) ?? null, followed: this.followed.has(taken), keys: here };
    return { hide, from: showed };
  }

  /** Keep what a landing page hides behind the pages above it, in the walk's order; a page that hides nothing is forgotten. */
  private shade(page: Shadow<A>): void {
    const at = this.shadows.findIndex((h) => h.start === page.start && sameAnchor(h.anchor, page.anchor));
    if (at >= 0) this.shadows.splice(at, 1, ...(page.keys.size > 0 ? [page] : []));
    else if (page.keys.size > 0) {
      const after = this.shadows.findIndex((h) => h.start > page.start);
      this.shadows.splice(after < 0 ? this.shadows.length : after, 0, page);
    }
  }

  /** How many of a landing page's first rows another held page already shows. */
  private skipFor(start: number, items: readonly EngineMessage[]): number {
    if (this.skips.has(start)) return this.skips.get(start)!;
    const shown = new Set<string>();
    for (const h of this.held()) if (h.start !== start) for (const m of h.items) shown.add(m.id);
    let k = 0;
    while (k < items.length && shown.has(items[k]!.id)) k += 1;
    return k;
  }

  /** The nearest known position at or above slot `p` a page can start from. */
  private anchorFor(p: number): { start: number; anchor: A | null } | null {
    if (this.source.anchorOf) {
      for (const h of this.held()) {
        const k = p - 1 - h.start;
        if (k >= 0 && k < h.items.length) return { start: p, anchor: this.source.anchorOf(h.items[k]!) };
      }
    }
    if (this.hooks.inside && !this.hooks.inside(p)) return null;
    // Slot 0's own position: page one's cursor once the walk followed an empty page one (null otherwise).
    let best: { start: number; anchor: A | null } = { start: 0, anchor: this.anchors.get(0) ?? null };
    const extra = this.hooks.extra?.(p);
    if (extra && extra.start >= best.start) best = extra;
    for (const [start, anchor] of this.anchors) {
      if (start <= p && start > best.start) best = { start, anchor };
    }
    return best;
  }

  /** Ask the page holding slot `p` in lane `dir`; a busy lane keeps it as the one it asks next. */
  ask(p: number, dir: "down" | "up"): void {
    if (p < 0) return;
    this.owed[dir] = p;
    if (this.inFlight[dir]) return;
    let a = this.anchorFor(p);
    if (a === null) return;
    if (p - a.start >= HISTORY_PAGE_ROWS) {
      const seek = this.hooks.seek?.(p);
      if (seek !== undefined) a = { start: p, anchor: seek };
    }
    const at = this.failedAt.get(JSON.stringify([a.start, a.anchor]));
    if (at !== undefined && this.hooks.clock() - at < STORE_PAGE_RETRY_MS) return;
    // Farther than a page from the anchor: an uncached step that only learns the next anchor.
    const transient = p - a.start >= HISTORY_PAGE_ROWS;
    if (!transient) this.owed[dir] = null;
    this.fetch(a.start, a.anchor, dir, transient);
  }

  /** Ask for the pages covering `[start, hi)` — at most one request per direction in flight. */
  want(start: number, hi: number): void {
    // A standing row is drawn, not read: its slot is asked like one nothing holds.
    let firstHeld = -1;
    for (let i = Math.max(0, start); i < hi; i++) {
      if (this.freshAt(i) !== null) {
        firstHeld = i;
        break;
      }
    }
    const missing = (from: number, to: number, step: 1 | -1): number => {
      for (let i = from; step > 0 ? i < to : i >= to; i += step) if (this.freshAt(i) === null) return i;
      return -1;
    };
    this.ask(missing(firstHeld < 0 ? Math.max(0, start) : firstHeld, hi, 1), "down");
    if (firstHeld > 0) this.ask(missing(firstHeld - 1, Math.max(0, start), -1), "up");
  }

  /** The page after the furthest one, unless the store said that was the last. */
  more(): void {
    if (this.end !== null || this.atBound || this.inFlight.down || !this.anchors.has(this.reached)) return;
    const at = this.failedAt.get(JSON.stringify([this.reached, this.anchors.get(this.reached)]));
    if (at !== undefined && this.hooks.clock() - at < STORE_PAGE_RETRY_MS) return;
    this.fetch(this.reached, this.anchors.get(this.reached)!, "down");
  }
}

const keysetOf = (m: EngineMessage): StoreKeyset => storeKeyOf(m);

/**
 * THE ANCHOR A NEXT PAGE IS ASKED BELOW: the row's HEADER date and its id. A server with the arrival
 * key positions the page on the named row's own key and ignores the date; a server from before it
 * pages by the header date, which is then the right one — so neither version skips or repeats.
 */
const anchorOf = (m: EngineMessage): StoreKeyset => ({ date: m.date ?? null, id: m.id });

type HistoryAnchor = StoreKeyset | StoreMonthSeek;

function historyPageOf(anchor: HistoryAnchor | null) {
  if (anchor === null) return {};
  return "month" in anchor ? { seek: anchor } : { before: anchor };
}

/** Does `m` sort before position `k` in the store's order — `key desc, id desc` ({@link storeKeyOf}). */
function newerThan(m: EngineMessage, k: StoreKeyset): boolean {
  const a = storeInstantOf(m);
  const b = k.date === null ? 0 : Date.parse(k.date);
  return a !== b ? a > b : m.id > k.id;
}

/** A render subscription: bumped on every change a render can see. */
class Signal {
  private rev = 0;
  private readonly listeners = new Set<() => void>();
  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  readonly revision = (): number => this.rev;
  bump(): void {
    this.rev += 1;
    for (const fn of this.listeners) fn();
  }
}

/** HISTORY: every message the account owns, placed by the store's month rail. */
export class StoreTimelineWalker {
  private timeline: StoreTimeline | null = null;
  private segs: TimelineSegment[] = [];
  private seekRefused = false;
  private failed = false;
  /** The first failure's class this visit — see {@link failureCause}. */
  private cause: string | null = null;
  private timedOut = false;
  private pageOne = false;
  private epoch = 0;
  private ceiling: ReturnType<typeof setTimeout> | null = null;
  private readonly signal = new Signal();
  private readonly walk: PagedWalk<HistoryAnchor>;
  /** Rows placed above the first one since this walker began — {@link shifted}. */
  private shift = 0;
  /** Slot 0's position when page one was read: where the rows an arrival brings are counted from. */
  private topKey: StoreKeyset | null = null;
  private changesSeen = 0;
  private refreshing = false;
  private refreshOwed = false;
  private unsubscribe: (() => void) | null = null;
  /** The range the view last asked for — what a re-read of the frame asks again at once. */
  private lastWant: [number, number] = [0, 0];

  constructor(private readonly engine: OhmailEngine, clock: () => number = pageClock) {
    this.walk = new PagedWalk<HistoryAnchor>(engine, {
      ask: (a, o) => engine.pageStore("all", { ...historyPageOf(a), ...(o.transient ? { transient: true } : {}), at: o.at })
        .then((out): PageAnswer<HistoryAnchor> => (out.state === "ready" ? { state: "ready", items: out.items, next: null }
          : out.state === "failed" ? { state: "failed", errorClass: out.errorClass } : { state: "unavailable" })),
      peek: (a) => engine.peekStorePage("all", historyPageOf(a)),
      anchorOf,
    }, {
      clock,
      rev: this.signal.revision,
      changed: () => this.signal.bump(),
      inside: (p) => segmentAt(this.segs, p) !== null,
      extra: (p) => {
        const s = segmentAt(this.segs, p);
        return s && { start: s.start, anchor: s.before };
      },
      seek: (p) => {
        const s = !this.seekRefused && this.timeline?.seek === true ? segmentAt(this.segs, p) : null;
        return s ? { month: s.month, offset: p - s.start, before: s.before } : undefined;
      },
      retryAtAnchor: (a, errorClass) => {
        if (a === null || !("month" in a) || errorClass !== "MutationRejectedError 400 validation_failed") return false;
        this.seekRefused = true;
        return true;
      },
      landed: (start, transient, answer) => {
        if (transient || start !== 0 || this.pageOne) return;
        this.pageOne = true;
        this.topKey = answer.items[0] ? keysetOf(answer.items[0]) : null;
        this.refresh();
      },
      failed: (start, errorClass) => {
        if (start !== 0) return;
        this.failed = true;
        if (this.cause === null) this.cause = errorClass;
      },
    });
  }

  /** For `useSyncExternalStore`: bumped on every change a render can see. */
  readonly subscribe = (fn: () => void): (() => void) => this.signal.subscribe(fn);
  readonly revision = (): number => this.signal.revision();
  /** The engine's completed drains — where a visit the wire failed hears the server answer again. */
  readonly drains = {
    completed: (): number => this.engine.drainsCompleted(),
    subscribe: (fn: () => void): (() => void) => this.engine.subscribe(fn),
  };

  /** A visit starts from the store's present: the timeline and page one, together. */
  start(): void {
    this.stop();
    const epoch = ++this.epoch;
    this.timeline = null;
    this.segs = [];
    this.seekRefused = false;
    this.failed = false;
    this.cause = null;
    this.timedOut = false;
    this.pageOne = false;
    this.topKey = null;
    this.refreshing = false;
    this.refreshOwed = false;
    this.walk.reset();
    this.signal.bump();
    if (!this.engine.storePagesAvailable()) return;
    this.changesSeen = this.engine.storeChanges();
    this.unsubscribe = this.engine.subscribe(this.onEngine);
    this.engine.resetStorePages("all");
    void this.engine.timeline().then((out) => {
      if (epoch !== this.epoch) return;
      if (out.state === "ready") {
        this.timeline = out.timeline;
        this.segs = timelineSegments(out.timeline);
      } else {
        this.failed = true;
        if (this.cause === null && out.state === "failed") this.cause = out.errorClass;
      }
      this.signal.bump();
      this.refresh();
    });
    this.walk.fetch(0, null, "down");
    this.ceiling = setTimeout(() => {
      if (epoch !== this.epoch) return;
      this.timedOut = true;
      this.signal.bump();
    }, STORE_ANSWER_TIMEOUT_MS);
  }

  /** The visit ended: nothing that answers after this is read. */
  stop(): void {
    this.epoch += 1;
    this.walk.stop();
    if (this.ceiling !== null) clearTimeout(this.ceiling);
    this.ceiling = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** An applied page changed the store's list (an arrival, a message taken away): the open visit is owed a re-read. */
  private readonly onEngine = (): void => {
    const n = this.engine.storeChanges();
    if (n === this.changesSeen) return;
    this.changesSeen = n;
    this.refreshOwed = true;
    this.refresh();
  };

  /**
   * MAIL REACHED THE STORE WHILE THE VISIT IS OPEN: the timeline and an uncached page one, asked
   * together once the visit is ready — one in flight and one owed at most. A refresh that fails
   * keeps the list on screen; the next arrival asks again.
   */
  private refresh(): void {
    if (!this.refreshOwed || this.refreshing || this.state() !== "ready") return;
    this.refreshOwed = false;
    this.refreshing = true;
    const epoch = this.epoch;
    void Promise.all([this.engine.timeline(), this.engine.pageStore("all", { fresh: true, at: 0 })]).then(([tl, page]) => {
      if (epoch !== this.epoch) return;
      this.refreshing = false;
      if (tl.state === "ready" && page.state === "ready") this.placeTop(tl.timeline, page);
      this.refresh();
    });
  }

  /**
   * THE NEW PAGE ONE, ABOVE WHAT WAS READ. The rows below it move by `s`: where the old page one
   * is held, the last row both pages hold says by how much (a row deleted or added inside it is
   * counted), else the rows newer than the old top. The store's months and total are taken either
   * way: where they agree with the walk its positions move by `s`; a change below the pages read
   * (an older arrival, a message taken away) re-reads the frame, the drawn rows standing meanwhile.
   */
  private placeTop(timeline: StoreTimeline, page: { items: EngineMessage[]; nextCursor: string | null }): void {
    const old = this.engine.peekStorePage("all");
    const items = page.items;
    let s = 0;
    if (old !== undefined) {
      const slot = new Map(old.map((m, i) => [m.id, i]));
      let i = items.length - 1;
      while (i >= 0 && !slot.has(items[i]!.id)) i -= 1;
      s = i >= 0 ? i - slot.get(items[i]!.id)! : items.length;
    } else {
      const top = this.topKey;
      while (s < items.length && (top === null || newerThan(items[s]!, top))) s += 1;
    }
    const was = this.length(0);
    const segs = timelineSegments(timeline);
    const now = segs.reduce((n, x) => n + x.count, 0);
    if (s > 0 && s === items.length) s = Math.max(s, now - was);
    this.topKey = items[0] ? keysetOf(items[0]) : null;
    this.shift += s;
    if (now === was + s || this.segs.length === 0) {
      this.timeline = timeline;
      this.segs = segs;
      // Held only where page one is: a put beside the reader's deep pages would evict them.
      if (old !== undefined) this.engine.holdStorePage("all", {}, page, 0);
      this.walk.place(s, old !== undefined ? { state: "ready", items, next: null } : null);
      return;
    }
    const stand = this.walk.drawn().map((h) => ({ start: h.start + s, items: h.items }));
    this.timeline = timeline;
    this.segs = segs;
    // Every cached page is of the old frame: asked again, never read from the cache.
    this.engine.resetStorePages("all");
    this.engine.holdStorePage("all", {}, page, 0);
    this.walk.reframe({ state: "ready", items, next: null }, stand);
    const [a, b] = this.lastWant;
    this.walk.want(a + s, Math.min(b + s, this.length(0)));
  }

  /** Rows placed above the list's first row since this walker began — what a view holds its reader by. */
  shifted(): number {
    return this.shift;
  }

  state(): StoreTimelineState {
    if (!this.engine.storePagesAvailable()) return "unavailable";
    if (this.timeline !== null && this.pageOne) return "ready";
    return this.failed || this.timedOut ? "unanswered" : "loading";
  }

  /** The store's own count, once it answered. */
  total(): number | null {
    return this.state() === "ready" ? this.timeline!.total : null;
  }

  /** Why the store did not answer this visit: the first failure's class, or `timeout`. */
  failureCause(): string | null {
    if (this.state() !== "unanswered") return null;
    return this.cause ?? (this.timedOut ? "timeout" : null);
  }

  segments(): readonly TimelineSegment[] {
    return this.segs;
  }

  /** Slots in the list: the timeline's once ready, else the mirror's first paint. */
  length(mirrorLength: number): number {
    return this.state() === "ready" ? this.segs.reduce((n, s) => n + s.count, 0) : mirrorLength;
  }

  /** The row in slot `i`: a message, `"gone"` where it was deleted, `null` unfetched. */
  rowAt(i: number, mirrorRows: readonly EngineMessage[]): EngineMessage | "gone" | null {
    if (this.state() !== "ready") return mirrorRows[i] ?? null;
    return this.walk.rowAt(i);
  }

  /** Ask for the pages covering `[start, end)` — at most one request per direction in flight. */
  want(start: number, end: number): void {
    this.lastWant = [start, end];
    if (this.state() !== "ready") return;
    this.walk.want(start, Math.min(end, this.length(0)));
  }

  /**
   * A RAIL PRESS: the page at that month's own anchor, asked at once, and the walk toward the rows
   * just above it begun in the other lane — so the press fills both sides with no scroll.
   */
  jump(start: number): void {
    const seg = this.segs.find((s) => s.start === start);
    if (!seg || this.state() !== "ready") return;
    if (this.walk.rowAt(start) === null) this.walk.fetch(seg.start, seg.before, "down");
    if (start > 0 && this.walk.rowAt(start - 1) === null) this.walk.ask(start - 1, "up");
  }

  /** A page this visit asked did not answer, and none has since — the rows it held say so. */
  pagesFailing(): boolean {
    return this.state() === "ready" && this.walk.failing;
  }
}

/**
 * `unfinished`: the walk followed {@link EMPTY_PAGES_FOLLOWED} empty pages and found nothing in the
 * newest mail, while the store has not said it reached the end — never "nothing found". Its act is
 * {@link StoreSearchWalker.further}.
 */
export type StoreSearchState = "idle" | "searching" | "ready" | "unfinished" | "unanswered" | "unavailable";

/** What the store said about the whole match set: the page's reading, the estimate's, the summary's. */
export interface StoreSearchMeta {
  /**
   * The rows the list draws: conversations. An older store that answered a row per letter (no `grouped`) is read
   * as the rows walked, folded by conversation: "at least" until the walk's end, and its letters' facets unsaid.
   */
  total: number;
  /** The store counted conversations ({@link ServerSearchOutcome}'s `grouped`). */
  grouped: boolean;
  totalExact: boolean;
  /** While `total` is a lower bound: about how many match, from the estimate; `null` until it says. */
  about: number | null;
  tier: "exact" | "similar";
  ms: number | null;
  bounded: boolean;
  indexed: { done: number; total: number } | null;
  facets: ServerSearchFacets | null;
  /** Exactness of the response that supplied the displayed facets. */
  facetsExact: boolean;
  /** The store has not taken in the whole mailbox: the latest answer's reading. */
  importing: boolean;
  /** Page one came from a paired desktop's mirror: the verdict is about the mail on this computer. */
  fromMirror: boolean;
  /**
   * The wait a person had, in ms: page one's request leaving to its verdict on screen. `null` until
   * the view reports the paint ({@link StoreSearchWalker.painted}); the line says no time before it.
   */
  waitedMs: number | null;
}

/**
 * THE EXACT FACETS OVER THE ESTIMATE'S, IN PLACE: the chips keep the order they were drawn in and
 * take the exact counts; a sender or folder only the exact set names follows them, one it lacks goes.
 */
export function facetsInPlace(prev: ServerSearchFacets | null, next: ServerSearchFacets): ServerSearchFacets {
  if (prev === null) return next;
  // One sender is one lowercase address, as the picker keys it: the exact answer may spell it
  // differently than the estimate drew. Rows sharing a key are kept together, in input order.
  const buckets = new Map<string, ServerSearchFacets["sender"]>();
  for (const x of next.sender) {
    const key = x.address.toLowerCase();
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [x]);
    else bucket.push(x);
  }
  const sender: ServerSearchFacets["sender"] = [];
  for (const x of prev.sender) {
    const key = x.address.toLowerCase();
    const bucket = buckets.get(key);
    if (bucket !== undefined) sender.push(...bucket.splice(0, bucket.length));
  }
  for (const bucket of buckets.values()) sender.push(...bucket);
  const keys = [
    ...Object.keys(prev.folder).filter((k) => Object.hasOwn(next.folder, k)),
    ...Object.keys(next.folder).filter((k) => !Object.hasOwn(prev.folder, k)),
  ];
  return { ...next, sender, folder: Object.fromEntries(keys.map((k) => [k, next.folder[k]!])) };
}

/** How long a question settles before the store is asked — one request per question, not per key. */
export const STORE_SEARCH_DEBOUNCE_MS = 250;

/**
 * How long a TYPED question must stand before its count and facets are asked. The desktop's engine
 * drops a replaced question's count while it still queues (the walker's lane), but its store has
 * one connection and cannot stop a statement already running: a typed prefix's summary, the
 * slowest of the three asks, would hold the next question's page behind it. A settled question
 * (Enter) passes 0.
 */
export const STORE_SEARCH_FOLLOWUP_HOLD_MS = 600;

/** Walkers made in this window: with a random part, a lane id that no other walker or reload repeats. */
let walkersMade = 0;
const newLaneId = (): string =>
  `${Math.random().toString(36).slice(2, 12).padEnd(10, "0")}${(walkersMade++).toString(36)}`.slice(0, 32);

/**
 * A store on this computer answers one question at a time: the first page it is reading, and each open search's newest
 * question behind it. One for each engine, not for each walker: a Search closed and opened again asks the same store.
 */
interface LocalStoreTurn { reading: object | null; readonly waiting: Map<StoreSearchWalker, () => void> }
const localTurns = new WeakMap<OhmailEngine, LocalStoreTurn>();
function localTurnOf(engine: OhmailEngine): LocalStoreTurn {
  let turn = localTurns.get(engine);
  if (!turn) localTurns.set(engine, (turn = { reading: null, waiting: new Map() }));
  return turn;
}

/**
 * SEARCH: one question's matches, a page at a time by the store's own cursor, on the same walk as
 * History. Under relevance the rows the device painted first keep their places in page one.
 */
export class StoreSearchWalker {
  private key: StoreSearchKey | null = null;
  private status: StoreSearchState = "idle";
  private meta: StoreSearchMeta | null = null;
  /** Page one's rows, the device's paint kept in its places. */
  private order: Placed[] | null = null;
  /** {@link slotsOf}'s reading, kept while the walk and its pages have not moved. */
  private slots: { at: string; of: Map<string, number[]> } | null = null;
  private deviceKeys: (tier: "exact" | "similar") => readonly string[] = () => [];
  /** {@link info}'s reading of a folded answer — an older store's, or a grouped count below the rows on screen — kept while the walk has not moved. */
  private folded: { meta: StoreSearchMeta; reached: number; end: boolean; out: StoreSearchMeta } | null = null;
  private cause: string | null = null;
  /** The question counter: only grows, and is this walker's lane generation. */
  private epoch = 0;
  /** This walker's lane (`ServerSearchOpts.lane`): the desktop's engine drops its older questions' requests. */
  private readonly laneId = newLaneId();
  /**
   * This question's requests' leave: aborted when the question ends (a new one, the visit's end), so the store stops a
   * search nobody waits for. A fresh one per question.
   */
  private asking = new AbortController();
  private local = false;
  /** The walk's last page was cut short by the store ({@link ServerSearchWire.partial}): its "not finished" says so. */
  private cutShort = false;
  /** This question's count and facets, waiting for its hold to end; `null` once asked or free. */
  private heldFollowUp: (() => void) | null = null;
  /** Has this question stood its hold (always true for a settled one)? */
  private followUpFree = true;
  private timers: ReturnType<typeof setTimeout>[] = [];
  /** The one "unanswered" ceiling of the wait under way: a question's, or a look further's. */
  private ceiling: ReturnType<typeof setTimeout> | null = null;
  private readonly signal = new Signal();
  private readonly walk: PagedWalk<string>;
  /** This question's clock marks (`performance.now()`, the two instants `Date.now()`); see {@link painted}. */
  private marks: {
    epoch: number; start: number; fired: number | null; sent: number | null; sentAt: number | null;
    answered: number | null; answeredAt: number | null; verdict: SearchPhaseVerdict | null; serverMs: number | null;
    told: boolean;
  } | null = null;

  constructor(private readonly engine: OhmailEngine, clock: () => number = pageClock) {
    const askPage = (a: string | null, o: { at: number; transient: boolean }): Promise<PageAnswer<string>> => {
      const key = this.key;
      const epoch = this.epoch;
      if (key === null) return Promise.resolve({ state: "unavailable" });
      // PAGE ONE'S WALK: the first page and every empty one the walk follows, until one settles the question.
      const first = !o.transient && this.meta === null;
      const m = first && this.marks?.epoch === epoch ? this.marks : null;
      if (m && m.sent === null) { m.sent = performance.now(); m.sentAt = Date.now(); }
      const signal = this.asking.signal;
      const read = first && this.local ? new AbortController() : null;
      const page = engine.pageSearch(key, {
        cursor: a, at: o.at, transient: o.transient, lane: { id: this.laneId, generation: epoch },
        signal, readSignal: read?.signal,
      });
      if (read) this.holdLocalRead(page, read, signal);
      return page
        .then((out: ServerSearchOutcome): PageAnswer<string> => {
          const mine = first && epoch === this.epoch;
          if (epoch === this.epoch && out.state === "ready") {
            this.cutShort = out.partial !== undefined;
            // A later page cut at the end bounds the set: the first page's count was read before the end was met.
            // The flag stays through earlier pages' rereads — only a page at a later slot moves it.
            if (!o.transient && o.at > 0 && out.bounded && this.meta !== null && !this.meta.bounded) {
              this.meta = { ...this.meta, bounded: true };
            }
          }
          // An empty page with a cursor settles nothing: the walk asks the page after it.
          const settles = out.state !== "ready" || out.items.length > 0 || out.nextCursor === null;
          if (m && settles) {
            m.answered = performance.now(); m.answeredAt = Date.now();
            m.verdict = out.state !== "ready" ? "failed" : out.fromMirror ? "mirror"
              : out.total === 0 && out.totalExact ? "nothing" : "matched";
            m.serverMs = out.state === "ready" ? out.ms : null;
          }
          if (out.state !== "ready") {
            if (mine && out.state === "unavailable") this.status = "unavailable";
            if (mine && out.state === "failed") this.cause = out.errorClass;
            return { state: out.state };
          }
          if (mine && settles && this.meta === null) this.firstPage(out);
          // PAGE ONE READ AGAIN WITH OTHER ROWS: the order kept from the device's paint was the first
          // reading's. The store's own order stands from here.
          else if (epoch === this.epoch && !o.transient && o.at === 0 && this.order !== null && out.items.length > 0) {
            this.order = placedAgain(this.order, conversationsOf(out.items));
          }
          return { state: "ready", items: out.items, next: out.nextCursor };
        }, (err: unknown): PageAnswer<string> => {
          if (first && epoch === this.epoch) this.cause = errorClassOf(err);
          return { state: "failed" };
        });
    };
    this.walk = new PagedWalk<string>(engine, {
      ask: askPage,
      peek: (a) => (this.key === null ? undefined : engine.peekSearchPage(this.key, a)),
      // ONE ROW PER CONVERSATION, first claim: the store answers so, and a row an older store or a stale cursor
      // repeats is hidden where it lands, never above.
      foldKey: searchConversationKeyOf,
    }, {
      clock,
      rev: this.signal.revision,
      changed: () => this.signal.bump(),
      failed: (start) => {
        if (start === 0 && this.status === "searching" && this.meta === null) this.status = "unanswered";
      },
      // Nothing found in the newest pages, and the end not reached: its own state, never "nothing found". Where the
      // store cut its pages short, the cause says so.
      bound: () => {
        if (this.meta !== null || this.status === "unavailable") return;
        this.status = "unfinished";
        this.cause = this.cutShort ? STORE_CUT_SHORT : null;
      },
    });
  }

  readonly subscribe = (fn: () => void): (() => void) => this.signal.subscribe(fn);
  readonly revision = (): number => this.signal.revision();

  /**
   * Aborting the desktop bridge ends the wait, but the database keeps working. An edit invalidates
   * the cache and the walk immediately. Keep the bridge read until it answers or reaches the ceiling.
   */
  private holdLocalRead(page: Promise<ServerSearchOutcome>, read: AbortController, question: AbortSignal): void {
    const turn = localTurnOf(this.engine);
    // The next page of an empty first one, while another open search has the turn: it is read beside it and never takes the turn.
    if (turn.reading !== null) return;
    const active = {};
    turn.reading = active;
    const release = () => {
      if (turn.reading !== active) return;
      clearTimeout(timer);
      turn.reading = null;
      if (question.aborted) read.abort();
      for (const [walker, fire] of turn.waiting) {
        turn.waiting.delete(walker);
        fire();
        if (turn.reading !== null) break;
      }
    };
    const timer = setTimeout(release, STORE_ANSWER_TIMEOUT_MS);
    void page.then(release, release);
  }

  /**
   * A NEW QUESTION: the old one's pages go, "searching" at once, the store asked after the
   * debounce, "unanswered" after {@link STORE_ANSWER_TIMEOUT_MS} — a late answer still wins.
   */
  start(
    key: StoreSearchKey, deviceKeys: (tier: "exact" | "similar") => readonly string[],
    debounceMs: number | "local" = STORE_SEARCH_DEBOUNCE_MS, followupHoldMs = 0,
  ): void {
    this.stop();
    if (this.key !== null) this.engine.resetStorePages(storeSearchList(this.key));
    this.engine.resetStorePages(storeSearchList(key));
    const epoch = ++this.epoch;
    this.key = key;
    this.deviceKeys = deviceKeys;
    this.meta = null;
    this.order = null;
    this.cause = null;
    this.walk.reset();
    this.status = this.engine.serverSearchAvailable() ? "searching" : "unavailable";
    this.marks = {
      epoch, start: performance.now(), fired: null, sent: null, sentAt: null, answered: null, answeredAt: null,
      verdict: null, serverMs: null, told: false,
    };
    this.heldFollowUp = null;
    this.followUpFree = followupHoldMs <= 0;
    if (!this.followUpFree) {
      this.timers.push(setTimeout(() => {
        if (epoch !== this.epoch) return;
        this.followUpFree = true;
        const go = this.heldFollowUp;
        this.heldFollowUp = null;
        go?.();
      }, followupHoldMs));
    }
    this.signal.bump();
    if (this.status === "unavailable") return;
    this.local = debounceMs === "local";
    const fire = () => {
      if (epoch !== this.epoch) return;
      if (this.marks?.epoch === epoch) this.marks.fired = performance.now();
      this.walk.fetch(0, null, "down");
    };
    if (debounceMs === "local") {
      const turn = localTurnOf(this.engine);
      if (turn.reading !== null) turn.waiting.set(this, fire);
      else fire();
    } else {
      this.engine.warmSearch?.();
      this.timers.push(setTimeout(fire, debounceMs));
    }
    // From the press, also while the question waits for the store: nobody reads "searching" longer than that.
    this.armCeiling(epoch);
  }

  /** "Unanswered" after {@link STORE_ANSWER_TIMEOUT_MS} of searching: armed by a question and by a look further. */
  private armCeiling(epoch: number): void {
    if (this.ceiling !== null) clearTimeout(this.ceiling);
    this.ceiling = setTimeout(() => {
      this.ceiling = null;
      if (epoch !== this.epoch || this.status !== "searching") return;
      this.status = "unanswered";
      this.cause = "timeout";
      this.signal.bump();
    }, STORE_ANSWER_TIMEOUT_MS);
  }

  /** No question: nothing asked, nothing held. */
  clear(): void {
    this.stop();
    if (this.key !== null) this.engine.resetStorePages(storeSearchList(this.key));
    this.key = null;
    this.meta = null;
    this.order = null;
    this.walk.reset();
    this.status = "idle";
    this.signal.bump();
  }

  /** The visit ended: nothing that answers after this is read, and nothing still asked is waited for. */
  stop(): void {
    this.epoch += 1;
    localTurns.get(this.engine)?.waiting.delete(this);
    this.asking.abort();
    this.asking = new AbortController();
    this.cutShort = false;
    this.walk.stop();
    for (const t of this.timers.splice(0)) clearTimeout(t);
    if (this.ceiling !== null) clearTimeout(this.ceiling);
    this.ceiling = null;
  }

  private firstPage(out: Extract<ServerSearchOutcome, { state: "ready" }>): void {
    const epoch = this.epoch;
    const grouped = out.grouped === true;
    this.meta = {
      total: grouped ? out.conversations ?? 0 : out.total, grouped, totalExact: out.totalExact, about: null, tier: out.tier,
      ms: out.ms, bounded: out.bounded, indexed: out.indexed, facets: out.facets, facetsExact: out.facets !== null && out.totalExact,
      importing: out.importing === true, fromMirror: out.fromMirror === true,
      waitedMs: null,
    };
    this.status = "ready";
    if ((this.key?.sort ?? "relevance") === "relevance") {
      // The device's paint keeps its places by conversation: the store's row for one stands where the device drew it.
      const rows = new Map(conversationsOf(out.items).map((row) => [row.key, row]));
      const kept = [...new Set(this.deviceKeys(out.tier))].flatMap((key) => rows.get(key) ?? []);
      const keptSet = new Set(kept);
      this.order = [...kept, ...[...rows.values()].filter((row) => !keptSet.has(row))];
    }
    const key = this.key!;
    const filters = key.filters ? { filters: key.filters } : {};
    // THE PAGE, THEN THE ESTIMATE, THEN THE SUMMARY ONLY WHEN THE ESTIMATE WAS CUT: the count and
    // facets follow the page at its cost, and the exact count replaces "about N" when it lands.
    // An estimate that failed (an older store refuses the part) is not exact: the summary follows.
    // A count from the other store (the account's under a mirror page, or the reverse) is not read.
    const sameStore = (o: { fromMirror?: true }): boolean => (o.fromMirror === true) === this.meta?.fromMirror;
    // HELD while a typed question may still change; a new question clears the hold's timer.
    const go = (): void => { if (epoch === this.epoch) this.followUp(key, filters, sameStore); };
    if (this.followUpFree) go();
    else this.heldFollowUp = go;
  }

  /** The count and facets after the page: the estimate, then the summary only when it was cut. */
  private followUp(
    key: StoreSearchKey, filters: { filters?: StoreSearchKey["filters"] }, sameStore: (o: { fromMirror?: true }) => boolean,
  ): void {
    const epoch = this.epoch;
    const lane = { id: this.laneId, generation: epoch };
    const signal = this.asking.signal;
    void this.engine.searchServer(key.query, { parts: "estimate", limit: HISTORY_PAGE_ROWS, group: "conversation", ...filters, lane, signal }).then((est) => {
      if (epoch !== this.epoch || this.meta === null) return;
      if (est.state === "ready" && sameStore(est) && est.tier !== this.meta.tier) return;
      // An older store counts letters: of its answer the progress is read, and its facets with their counts unsaid (a
      // count of letters is no chip's count, but From still filters on the store); no summary is asked.
      if (est.state === "ready" && sameStore(est) && est.grouped !== true) {
        this.meta = {
          ...this.meta, indexed: est.indexed, importing: est.importing === true,
          ...(est.facets === null ? {} : { facets: est.facets, facetsExact: false }),
        };
        this.signal.bump();
        return;
      }
      if (est.state === "ready" && sameStore(est)) {
        const total = est.conversations ?? 0;
        this.meta = {
          ...this.meta,
          // Not exact, "about" only as the store said it (`totalEstimate`), never worked out here.
          ...(est.totalExact ? { total, totalExact: true, about: null }
            : { total: Math.max(this.meta.total, total), about: est.totalEstimate }),
          ...(est.facets === null ? {} : { facets: est.facets, facetsExact: est.totalExact }),
          indexed: est.indexed,
          importing: est.importing === true,
        };
        this.signal.bump();
        if (est.totalExact) return;
      }
      void this.engine.searchServer(key.query, { parts: "summary", group: "conversation", ...filters, lane, signal }).then((sum) => {
        if (epoch !== this.epoch || sum.state !== "ready" || this.meta === null || !sameStore(sum) || sum.grouped !== true || sum.tier !== this.meta.tier) return;
        const total = sum.conversations ?? 0;
        this.meta = {
          ...this.meta,
          // Past the server's cap the summary says "at least": it raises the lower bound, never sets "about".
          ...(sum.totalExact ? { total, totalExact: true, about: null } : { total: Math.max(this.meta.total, total) }),
          // Not exact, the summary's facets are of the matches it read: the estimate's chips stand.
          ...(sum.facets && sum.totalExact ? { facets: facetsInPlace(this.meta.facets, sum.facets), facetsExact: true } : {}),
          indexed: sum.indexed,
          importing: sum.importing === true,
        };
        this.signal.bump();
      }, () => undefined);
    }, () => undefined);
  }

  /**
   * THE VERDICT IS ON SCREEN — the view calls this after committing the render that shows it. Once
   * per question, and only after its first page answered: hands the engine this question's timings
   * ({@link WindowSearchPhases}), which reach a desktop's engine log and nowhere else.
   */
  painted(): void {
    const m = this.marks;
    if (m === null || m.told || m.epoch !== this.epoch || m.fired === null || m.sent === null || m.answered === null
      || m.sentAt === null || m.answeredAt === null || m.verdict === null) return;
    m.told = true;
    const now = performance.now();
    const ms = (a: number, b: number): number => Math.max(0, Math.round(b - a));
    // The line states this wait, not the server's own time: re-rendered once, with it.
    if (this.meta !== null) {
      this.meta = { ...this.meta, waitedMs: Math.max(1, ms(m.sent, now)) };
      this.signal.bump();
    }
    this.engine.reportSearchPhases({
      verdict: m.verdict, debounceMs: ms(m.start, m.fired), sendMs: ms(m.fired, m.sent), roundTripMs: ms(m.sent, m.answered),
      paintMs: ms(m.answered, now), totalMs: ms(m.start, now), serverMs: m.serverMs === null ? null : Math.round(m.serverMs),
      sentAtMs: m.sentAt, answeredAtMs: m.answeredAt,
    } satisfies WindowSearchPhases);
  }

  state(): StoreSearchState {
    return this.status;
  }

  /** Which question the state is about — bumped by every {@link start} and {@link clear}. */
  question(): number {
    return this.epoch;
  }

  /**
   * Why the store did not answer this question: a failure's class, or `timeout`; and why a walk is not finished, where
   * the store cut its pages short ({@link STORE_CUT_SHORT}).
   */
  failureCause(): string | null {
    return this.status === "unanswered" || this.status === "unfinished" ? this.cause : null;
  }

  /**
   * The store's reading of the match set, once page one answered. An older store's letters are not the rows drawn:
   * its count is the conversations walked ("at least" until the end), and its facets are kept with their counts unsaid
   * (`facetsExact` false: they count letters), so a chip still filters on the store.
   */
  info(): StoreSearchMeta | null {
    if (this.status !== "ready" || this.meta === null) return null;
    const reached = this.walk.reached;
    const end = this.walk.end !== null;
    // The folded reading covers an older store (no `grouped`) and a grouped count below the rows reached.
    if (this.meta.grouped && !(this.meta.totalExact && this.meta.total < reached)) return this.meta;
    const f = this.folded;
    if (f !== null && f.meta === this.meta && f.reached === reached && f.end === end) return f.out;
    // The store's facets stand, their counts unsaid: letters, or a whole set's count, are not the drawn rows.
    const out: StoreSearchMeta = {
      ...this.meta, total: reached, totalExact: !this.meta.grouped && end, about: null, facetsExact: false,
    };
    this.folded = { meta: this.meta, reached, end, out };
    return out;
  }

  /** Slots walked so far — the list grows as {@link more} reaches further. */
  length(): number {
    return this.status === "ready" ? this.walk.reached : 0;
  }

  /** Has the store said the last page came back? */
  atEnd(): boolean {
    return this.walk.end !== null;
  }

  /**
   * Did the walk follow {@link EMPTY_PAGES_FOLLOWED} empty pages in a row and stop short of the end?
   * With no row found yet the state is `unfinished`; with rows on screen it stays `ready`. Its act is {@link further}.
   */
  atBound(): boolean {
    return (this.status === "ready" || this.status === "unfinished") && this.walk.atBound;
  }

  /** LOOK FURTHER: the next {@link EMPTY_PAGES_FOLLOWED} pages from where the walk stopped. */
  further(): void {
    if (!this.atBound()) return;
    if (this.status === "unfinished") {
      // The press is a wait of its own: the time said and the ceiling count from it.
      this.status = "searching";
      const now = performance.now();
      this.marks = {
        epoch: this.epoch, start: now, fired: now, sent: null, sentAt: null, answered: null, answeredAt: null,
        verdict: null, serverMs: null, told: false,
      };
      this.armCeiling(this.epoch);
    }
    this.walk.further();
    this.signal.bump();
  }

  /** The row in slot `i`: a message, `"gone"` where it was deleted, `null` not fetched. */
  rowAt(i: number): EngineMessage | "gone" | null {
    if (this.status !== "ready") return null;
    const m = this.letterAt(i);
    if (!m) return m === null ? null : "gone";
    // Let back in, a letter joins its conversation again, which may have a row already: it stands once, at its first place.
    const first = this.slotsOf(searchConversationKeyOf(m)).find((j) => this.stands(j));
    return first === undefined || first === i ? this.engine.storePageRow(m) ?? "gone" : "gone";
  }

  /** The letter in slot `i` as its page holds it: `null` not fetched, `undefined` where page one read again has none for it. */
  private letterAt(i: number): EngineMessage | null | undefined {
    if (this.order === null || i >= this.order.length) return this.walk.letterAt(i);
    const page = this.walk.pageAt(0);
    if (page === undefined) return null;
    // No row chosen asks for the place before the first: nothing stands there.
    const at = this.order[i];
    // By its letter first: a move to or from a held folder changes the letter's key under the row.
    return at && (page.find((m) => m.id === at.id) ?? page.find((m) => searchConversationKeyOf(m) === at.key));
  }

  private stands(i: number): boolean {
    const m = this.letterAt(i);
    return m != null && this.engine.storePageRow(m) !== null;
  }

  /** The slots whose letters are of this conversation now, down the list. Read anew when the walk or a page changed. */
  private slotsOf(key: string): readonly number[] {
    const at = `${this.revision()}:${this.engine.storePagesRevision()}`;
    if (this.slots?.at !== at) {
      const of = new Map<string, number[]>();
      for (let i = 0; i < this.walk.reached; i++) {
        const m = this.letterAt(i);
        if (!m) continue;
        const k = searchConversationKeyOf(m);
        const own = of.get(k);
        if (own) own.push(i);
        else of.set(k, [i]);
      }
      this.slots = { at, of };
    }
    return this.slots.of.get(key) ?? [];
  }

  /** Ask for the pages covering `[start, end)` — evicted pages are re-asked by their cursor. */
  want(start: number, end: number): void {
    if (this.status === "ready") this.walk.want(start, Math.min(end, this.length()));
  }

  /** Near the end of the list: the store's next page. */
  more(): void {
    if (this.status === "ready") this.walk.more();
  }
}

/** A row's place in page one: the letter it shows, and the conversation it stands for. */
interface Placed {
  readonly id: string;
  readonly key: string;
}

/** The conversations of a page's rows, each once, in the order their first row stands. */
function conversationsOf(items: readonly EngineMessage[]): Placed[] {
  const rows = new Map<string, Placed>();
  for (const m of items) {
    const key = searchConversationKeyOf(m);
    if (!rows.has(key)) rows.set(key, { id: m.id, key });
  }
  return [...rows.values()];
}

/** The order over page one read again: kept while every place finds a row of its own, else `null`. */
function placedAgain(order: readonly Placed[], rows: readonly Placed[]): Placed[] | null {
  const next = order.map((was) => rows.find((r) => r.id === was.id) ?? rows.find((r) => r.key === was.key));
  const found = next.filter((r) => r !== undefined);
  return found.length === rows.length && new Set(found).size === next.length ? found : null;
}
