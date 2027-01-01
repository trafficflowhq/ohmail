/**
 * THE STORE'S TIMELINE — History as paged reads of the store, never of the mirror. The mirror
 * keeps its window for the live views; every message the account owns is reached here a keyset
 * page at a time (`GET /messages?view=all`) and placed by the month rail (`GET /messages/timeline`).
 * Pages are held in ONE bounded cache ({@link HISTORY_PAGE_CACHE_ROWS}) and never written into the
 * mirror: a page row has no seq, so no delta could update or remove it there.
 */
import type { EngineMessage } from "@ohmail/wire";
import { MAILBOX_TYPE, type SyncChange } from "./types.js";
import { filterKey, type ServerSearchFilters } from "./engine/server-wire.js";

/** Rows one store page asks for — the server's own ceiling on `GET /messages`. */
export const HISTORY_PAGE_ROWS = 50;

/** Rows the page cache may hold, across every page — three pages; the farthest goes first. */
export const HISTORY_PAGE_CACHE_ROWS = 150;

/**
 * How many letters are found by id after their page left the cache: a hundred presses of "Load older mail". A list goes
 * on drawing such a letter, and a selection goes on naming it.
 */
export const STORE_ROWS_BY_ID = 5_000;

/**
 * A position in `key desc, id desc` — the store's reading order, where `date` is the ARRIVAL KEY
 * instant ({@link storeKeyOf}). `null` is a pre-arrival cursor's undated position: the epoch.
 */
export interface StoreKeyset {
  date: string | null;
  id: string;
}

/**
 * THE INSTANT A MESSAGE SORTS BY IN EVERY ORDER — the server's arrival key (`Dialect.arrivalKey`):
 * `sortAt ?? date`, the epoch when a row has neither. One rule for the list comparators
 * (`selectors.ts` `tsOf`), the coverage counts and History's walker, so no two can disagree.
 */
export function storeInstantOf(m: { sortAt?: string | null; date?: string | null }): number {
  const instant = m.sortAt ?? m.date;
  const t = instant ? Date.parse(instant) : 0;
  return Number.isFinite(t) ? t : 0;
}

/** A message's position in the store's order — {@link storeInstantOf} and its id. */
export function storeKeyOf(m: { id: string; sortAt?: string | null; date?: string | null }): StoreKeyset {
  return { date: new Date(storeInstantOf(m)).toISOString(), id: m.id };
}

/** One month of the timeline: its count and its newest row, which is where a jump lands. */
export interface StoreTimelineMonth {
  /** `YYYY-MM`. */
  month: string;
  count: number;
  first: StoreKeyset;
}

/** `GET /messages/timeline` — months newest first, undated rows counted apart at the end. */
export interface StoreTimeline {
  total: number;
  months: StoreTimelineMonth[];
  undated: number;
  seek?: true;
}

/** A rank within a History segment, below the newest key observed when the rail was read. */
export interface StoreMonthSeek {
  month: string | null;
  offset: number;
  before: StoreKeyset;
}

export type StoreTimelineFn = () => Promise<StoreTimeline | null>;

export type StoreTimelineOutcome =
  | { state: "unavailable" }
  | { state: "ready"; timeline: StoreTimeline }
  | { state: "failed"; errorClass: string };

/** One page: strictly below `before` (a keyset), or after the server's own `cursor`. */
export interface StorePageOpts {
  before?: StoreKeyset;
  cursor?: string;
  seek?: StoreMonthSeek;
  limit?: number;
  /** A step of a walk toward a far slot: answered, never cached — it would evict what is on screen. */
  transient?: boolean;
  /** Asked of the store even when the page is held, and answered uncached: the caller places it. */
  fresh?: boolean;
  /** The slot the page starts at in the caller's list — what "farthest" is measured in. */
  at?: number;
}

export type StorePageOutcome =
  | { state: "unavailable" }
  | { state: "ready"; items: EngineMessage[]; nextCursor: string | null; asked?: number }
  | { state: "failed"; errorClass: string };

/** One page as the cache holds it. */
export interface StorePage {
  items: EngineMessage[];
  nextCursor: string | null;
  /** When it was asked for, where it is held later than it was answered. */
  asked?: number;
}

/** Above every real id: v4 and v7 uuids never carry an `f` version nibble. */
export const UUID_MAX = "ffffffff-ffff-ffff-ffff-ffffffffffff";

/**
 * The id one above `id` in uuid order, so the strict keyset `(date, id) < (d, next)` starts AT the
 * row `(d, id)` — how a jump lands on a month's newest message instead of one below it. Postgres
 * orders uuids by their bytes, which is the order of the lower-case hex.
 */
export function uuidSuccessor(id: string): string {
  const hex = id.toLowerCase().replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/.test(hex)) return id;
  const digits = hex.split("");
  let i = digits.length - 1;
  while (i >= 0 && digits[i] === "f") {
    digits[i] = "0";
    i -= 1;
  }
  if (i < 0) return UUID_MAX;
  digits[i] = (parseInt(digits[i]!, 16) + 1).toString(16);
  const s = digits.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

/** Where one month (or the undated tail) starts in the flat newest-first index space. */
export interface TimelineSegment {
  /** `YYYY-MM`, or `null` for the undated tail. */
  month: string | null;
  start: number;
  count: number;
  /** The keyset whose strict page begins with this segment's first row. */
  before: StoreKeyset;
}

/** The timeline as index ranges. Empty months are dropped; the undated tail comes last. */
export function timelineSegments(t: StoreTimeline): TimelineSegment[] {
  const out: TimelineSegment[] = [];
  let start = 0;
  for (const m of t.months) {
    if (m.count <= 0) continue;
    out.push({ month: m.month, start, count: m.count, before: { date: m.first.date, id: uuidSuccessor(m.first.id) } });
    start += m.count;
  }
  if (t.undated > 0) out.push({ month: null, start, count: t.undated, before: { date: null, id: UUID_MAX } });
  return out;
}

/** The segment holding index `i` — binary search over the starts. `null` past the end. */
export function segmentAt(segments: readonly TimelineSegment[], i: number): TimelineSegment | null {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = segments[mid]!;
    if (i < s.start) hi = mid - 1;
    else if (i >= s.start + s.count) lo = mid + 1;
    else return s;
  }
  return null;
}

/** A page's place for "farthest": its slot in the list, else its top row's date (undated last). */
function positionOf(items: readonly EngineMessage[], at?: number): number {
  if (at !== undefined) return at;
  const t = Date.parse(items[0]?.date ?? "");
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

/** Distance between two positions: two undated positions are as near as it gets (zero), and any
 * other distance is capped so only another list's page can score past it. */
function distance(a: number, b: number): number {
  const d = Math.abs(a - b);
  if (Number.isNaN(d)) return 0;
  return Math.min(d, Number.MAX_VALUE);
}

/** A row's update as an instant; missing or invalid counts as the far past. */
function updateInstant(m: EngineMessage): number {
  const t = m.updatedAt ? Date.parse(m.updatedAt) : Number.NaN;
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

/**
 * THE ONE BOUND ON PAGE ROWS IN MEMORY, for History and Search alike. A put evicts the page
 * farthest from the page just put — another list's pages first, then by the caller's slots where
 * it named them, else in time; the least recently read on a tie — until the rows fit the
 * ceiling; the page just put is never the one evicted.
 */
export class StorePageCache {
  private readonly pages = new Map<string, { page: StorePage; at: number; used: number; list: string }>();
  private readonly letters: LatestRows;
  private tick = 0;
  private rev = 0;
  /** When the mirror was last wiped: a page asked for before it is not held. */
  private wiped = 0;

  constructor(private readonly ceiling: number, letters = STORE_ROWS_BY_ID) {
    this.letters = new LatestRows(letters);
  }

  /** The instant a page is asked for: its answer carries it to {@link put}. */
  asked(): number {
    return ++this.tick;
  }

  get(key: string): StorePage | undefined {
    const held = this.pages.get(key);
    if (held === undefined) return undefined;
    held.used = ++this.tick;
    return held.page;
  }

  put(key: string, page: StorePage, slot?: number, list = "all", asked = page.asked ?? this.asked()): void {
    this.letters.put(page.items, asked, asked < this.wiped);
    if (asked < this.wiped) return;
    const at = positionOf(page.items, slot);
    this.pages.set(key, { page, at, used: ++this.tick, list });
    this.rev += 1;
    // Positive infinity is the other lists' score alone; `distance` caps its own values below it.
    while (this.rows() > this.ceiling && this.pages.size > 1) {
      let victim: string | null = null;
      let far = -1;
      let used = Number.POSITIVE_INFINITY;
      for (const [k, p] of this.pages) {
        if (k === key) continue;
        const d = p.list === list ? distance(p.at, at) : Number.POSITIVE_INFINITY;
        if (d > far || (d === far && p.used < used)) {
          victim = k;
          far = d;
          used = p.used;
        }
      }
      if (victim === null) break;
      this.pages.delete(victim);
    }
  }

  /** The letter with this id as the store last told it, whether or not its page is still held. */
  find(id: string): EngineMessage | undefined {
    return this.letters.get(id) ?? undefined;
  }

  /** Whether the store took this letter away, or its mailbox: a list that still holds its row does not draw it. */
  gone(id: string): boolean {
    return this.letters.get(id) === null;
  }

  /** The row to show for this id: the incoming row when it is strictly newer than the newest held copy, none where it is gone. */
  resolve(item: EngineMessage): EngineMessage | null {
    const hit = this.letters.get(item.id);
    if (hit === undefined || hit === null) return hit === null ? null : item;
    if (hit !== item && updateInstant(item) > updateInstant(hit)) return item;
    return hit;
  }

  /**
   * THE STORE'S LATER WORD ON A HELD ROW — a `/sync` change for an id a page holds replaces that
   * row in place, so a page read before a move or a tag shows the mailbox's answer even after the
   * mirror's window has pruned the row again. A delete leaves the pages as they are: the mirror keeps
   * its tombstone, and a page row reads it. Returns whether any row moved.
   */
  adopt(changes: readonly SyncChange[]): boolean {
    let moved = false;
    for (const ch of changes) {
      if (ch.type === MAILBOX_TYPE && ch.op === "delete") this.letters.leave(ch.id);
      if (ch.type !== "message") continue;
      moved = this.letters.say(ch, this.asked()) || moved;
      if (ch.op === "delete") continue;
      for (const [key, held] of this.pages) {
        const k = held.page.items.findIndex((m) => m.id === ch.id);
        if (k < 0) continue;
        const next = saidOf(ch, held.page.items[k]!);
        if (next === null) continue;
        const items = held.page.items.slice();
        items[k] = next;
        this.pages.set(key, { ...held, page: { ...held.page, items } });
        moved = true;
      }
    }
    if (moved) this.rev += 1;
    return moved;
  }

  /** Bumped on every put, eviction, adoption and clear — what a walker's memo keys on. */
  revision(): number {
    return this.rev;
  }

  rows(): number {
    let n = 0;
    for (const p of this.pages.values()) n += p.page.items.length;
    return n;
  }

  /** Drop every page, or one list's pages. */
  clear(list?: string): void {
    if (list === undefined) this.pages.clear();
    else for (const [k, p] of this.pages) if (p.list === list) this.pages.delete(k);
    this.rev += 1;
  }

  /** The mirror was wiped: no page stands, one still on its way is not held, and a letter stands until the next word on it. */
  wipe(): void {
    this.clear();
    this.letters.doubt();
    this.wiped = this.asked();
  }

  /** Changes with every wipe: a question asked again after one is a question of its own. */
  era(): number {
    return this.wiped;
  }
}

/** The row a `/sync` change leaves of the one held; `null` where the change says nothing about it. */
function saidOf(ch: SyncChange, was: EngineMessage): EngineMessage | null {
  return (ch.entity ?? (ch.op === "move" && ch.move ? { ...was, folder: ch.move.to } : null)) as EngineMessage | null;
}

interface Told {
  row: EngineMessage;
  /** When the answer that brought it was asked for, or the change that said it was heard. */
  asked: number;
  /** The change's place in the feed; 0 for a page's row. */
  seq: number;
  /** The store took the letter away. */
  gone: boolean;
  /** From before the mirror was wiped: any later word replaces it. */
  unsure: boolean;
}

/**
 * EVERY LETTER A PAGE BROUGHT, ONE ROW EACH, as the store last told it. It outlives the page, because a letter on
 * screen, or one picked further up, outlives it too, and a press looks its letter up here.
 *
 * Which word is the later one: a move does not raise a row's update, so between two of the same update the order decides.
 * A change goes before an answer asked for earlier, by its place in the feed among changes; an answer goes before what
 * was known when it was asked. A change that is behind such an answer is told again by the feed itself.
 */
class LatestRows {
  private readonly rows = new Map<string, Told>();
  /** Changes for letters no page has brought yet: an answer on its way may still bring one as it was before. */
  private readonly heard = new Map<string, Told>();
  private readonly left = new Set<string>();

  constructor(private readonly ceiling: number) {}

  /** The row, `null` for a letter known to be gone, `undefined` for one never told of. */
  get(id: string): EngineMessage | null | undefined {
    const told = this.rows.get(id);
    if (told === undefined) return undefined;
    return told.gone || this.left.has(told.row.mailboxId) ? null : told.row;
  }

  put(items: readonly EngineMessage[], asked: number, unsure: boolean): void {
    for (const row of items) {
      const told = this.rows.get(row.id) ?? this.heard.get(row.id);
      this.heard.delete(row.id);
      this.rows.delete(row.id);
      const page: Told = { row, asked, seq: told?.seq ?? 0, gone: false, unsure };
      this.rows.set(row.id, told !== undefined && stands(told, page) ? told : page);
    }
    trim(this.rows, this.ceiling);
  }

  /** A `/sync` change. A letter taken away is not found any more; one that comes back is. Whether a row moved. */
  say(ch: SyncChange, asked: number): boolean {
    const known = this.rows.get(ch.id);
    const told = known ?? this.heard.get(ch.id);
    if (told !== undefined && ch.seq < told.seq) return false;
    const next = { asked, seq: ch.seq, unsure: false };
    if (ch.op === "delete") {
      if (known !== undefined) this.rows.set(ch.id, { ...known, ...next, gone: true });
      return false;
    }
    const row = told === undefined ? (ch.entity as EngineMessage | null) : saidOf(ch, told.row);
    if (!row) return false;
    if (known !== undefined) {
      this.rows.set(ch.id, { ...next, row, gone: known.gone && !ch.entity });
      return true;
    }
    this.heard.delete(ch.id);
    this.heard.set(ch.id, { ...next, row, gone: false });
    trim(this.heard, this.ceiling);
    return false;
  }

  /** A mailbox was removed, and its letters with it, those of an answer on its way too: asked at every {@link get}. */
  leave(mailboxId: string): void {
    this.left.add(mailboxId);
  }

  /** The mirror was wiped: a list may still draw these letters, and every later word replaces them. */
  doubt(): void {
    for (const told of this.heard.values()) Object.assign(told, { seq: 0, unsure: true });
    for (const told of this.rows.values()) Object.assign(told, { seq: 0, unsure: true });
  }
}

/** Whether what is known stands against a page's row. */
function stands(told: Told, page: Told): boolean {
  if (told.unsure !== page.unsure) return page.unsure;
  const [was, now] = [updateInstant(told.row), updateInstant(page.row)];
  return was === now ? told.asked > page.asked : was > now;
}

/** The longest untouched go first. */
function trim(rows: Map<string, Told>, ceiling: number): void {
  for (const id of rows.keys()) {
    if (rows.size <= ceiling) return;
    rows.delete(id);
  }
}

/** The cache key for one page request — JSON, never a joined string. */
export function storePageKey(view: "all", opts: StorePageOpts, limit: number): string {
  return JSON.stringify([
    view, opts.before ? [opts.before.date, opts.before.id] : null, opts.cursor ?? null, limit, opts.seek ?? null,
  ]);
}

/** One Search list — the question the store answers; its pages share this list in the cache. */
export interface StoreSearchKey {
  query: string;
  sort?: string;
  filters?: ServerSearchFilters;
}

/** The cache's list id for one Search question — JSON, like every key here. */
export function storeSearchList(k: StoreSearchKey): string {
  const f = k.filters;
  return JSON.stringify(["search", k.query.trim(), k.sort ?? null, filterKey(f)]);
}

/** The cache key for one Search page: its list and the store's cursor that asked it. */
export function storeSearchPageKey(k: StoreSearchKey, cursor: string | null, limit: number): string {
  return JSON.stringify([storeSearchList(k), cursor, limit]);
}

/** A timeline as the wire sent it, read defensively; `null` when it is not one. */
export function readTimelineWire(wire: unknown): StoreTimeline | null {
  if (typeof wire !== "object" || wire === null) return null;
  const w = wire as { total?: unknown; months?: unknown; undated?: unknown; seek?: unknown };
  if (typeof w.total !== "number" || !Array.isArray(w.months)) return null;
  const months: StoreTimelineMonth[] = [];
  for (const m of w.months as unknown[]) {
    const x = m as { month?: unknown; count?: unknown; first?: { date?: unknown; id?: unknown } } | null;
    if (!x || typeof x.month !== "string" || !/^\d{4}-\d{2}$/.test(x.month)) continue;
    if (typeof x.count !== "number" || !x.first || typeof x.first.id !== "string") continue;
    const date = typeof x.first.date === "string" ? x.first.date : null;
    months.push({ month: x.month, count: x.count, first: { date, id: x.first.id } });
  }
  // Newest first whatever order the wire sent: a server listing its months oldest-first would
  // otherwise make August the first segment, and paging below it would skip all September mail.
  // YYYY-MM strings compare chronologically; this array is freshly built, never the input's.
  months.sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));
  return {
    total: w.total, months, undated: typeof w.undated === "number" ? w.undated : 0,
    ...(w.seek === true ? { seek: true } : {}),
  };
}

/**
 * WHAT THE STORE HOLDS THAT THIS MIRROR DOES NOT — the mirror's rows by arrival ({@link storeInstantOf}) counted into the
 * months of the store's own timeline. A month reaches from its newest letter down to the next month's: the store
 * counts its months in the reader's zone, an older one in UTC, and these bounds hold for both. A letter newer than
 * all of them came after the timeline was read and counts nowhere. `whole` when every month (and the undated tail)
 * holds at least the store's count. Otherwise `below` is where the first short month starts, newest first: every
 * store row above it is held, so a page asked strictly below it skips nothing the mirror lacks.
 */
export function mirrorCoverage(
  t: StoreTimeline,
  held: Iterable<{ id?: string; date?: string | null; sortAt?: string | null }>,
): { whole: true } | { whole: false; below: StoreKeyset } {
  const segments = timelineSegments(t);
  const newest = segments.filter((s) => s.month !== null).map((s) => storeInstantOf({ date: s.before.date }));
  const newestIds = t.months.filter((m) => m.count > 0).map((m) => m.first.id);
  const counted = new Array<number>(newest.length).fill(0);
  let undated = 0;
  for (const m of held) {
    // Undated as the store counts it: no header date AND no recorded arrival.
    if (!m.sortAt && !m.date) { undated += 1; continue; }
    const at = storeInstantOf(m);
    // The last month whose newest letter is not older than this one.
    let lo = 0;
    let hi = newest.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (newest[mid]! >= at) lo = mid + 1;
      else hi = mid;
    }
    // A month's own newest letter stays in it: a copy kept from an older server may hold a later instant for it.
    if (m.id !== undefined && m.id === newestIds[lo]) lo += 1;
    if (lo > 0) counted[lo - 1]! += 1;
  }
  for (const [i, s] of segments.entries()) {
    if ((s.month === null ? undated : counted[i]!) < s.count) return { whole: false, below: s.before };
  }
  return { whole: true };
}
