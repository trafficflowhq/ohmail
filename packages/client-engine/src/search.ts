import type { EngineMessage } from "@ohmail/wire";
import {
  compareRanked,
  compoundForms,
  excludedOperands,
  MIN_FUZZY_QUERY_LEN,
  MIN_FUZZY_TERM_LEN,
  positiveText,
  SEARCH_STOPWORDS,
  showSimilar,
  type RankedRow,
  type SearchTier,
} from "@trafficflow/core/search-rank";
import type { EntityReader } from "./store.js";
import { folderLeaf, VIEW_OF_FOLDER } from "./types.js";

/**
 * Instant local search over the mirror: field-weighted lexical tokens over
 * subject / from / recipients / the 200-char snippet, plus a padded-trigram
 * fuzzy arm, which runs only when the exact tier is empty.
 *
 * BODY TEXT IS NOT IN THIS INDEX — the archive is the body search (`GET
 * /search`, Postgres FTS). Indexing bodies whole made one build seconds of
 * main-thread work that a version bump asked for again. Coverage is partial
 * by construction: every result reports {@link SearchCoverage}.
 */

export interface SearchMatch {
  /** The query token. */
  token: string;
  /** The indexed term it matched. */
  term: string;
  fuzzy: boolean;
}

export interface SearchHit {
  message: EngineMessage;
  score: number;
  matches: SearchMatch[];
}

/**
 * Which side of a message an address appeared on — the address view's
 * toggle, as a type. `"from"` is mail that address wrote; `"to"` is mail
 * sent to it (`To` or `Cc`); `"any"` is both — the only union of the three.
 * `Cc` counts as `"to"` and is deliberately not its own member: the question
 * is "did this mail go to them", and a person copied on a message received
 * it.
 */
export type AddressDirection = "any" | "from" | "to";

/**
 * How much mail this device holds for one address, per direction. `any` is
 * the UNION and never `from + to`: a self-CC or a list echo sits on both
 * sides, and adding the two would say "All 12" over a list of eleven rows —
 * a number a reader can disprove by counting. So `any <= from + to`, with
 * equality exactly when no message is on both sides.
 */
export interface AddressCounts {
  /** Messages where the address is on EITHER side — each counted once. */
  any: number;
  /** Messages the address SENT (its `From`). */
  from: number;
  /** Messages sent TO the address (its `To` or `Cc`). */
  to: number;
}

/**
 * WHAT THIS DEVICE CAN ANSWER ABOUT ONE ADDRESS — see {@link SearchIndex.messagesWith}.
 *
 * `items` reuses {@link SearchHit} so a surface renders an address result with the same row it
 * renders a search result with. **The `score` on every hit is `0` and `matches` is empty, and
 * both are honest rather than lazy:** an address query is an EQUALITY, so there is no relevance
 * dimension to report and nothing "matched a token". The order is the array's own — newest
 * first — and a caller that re-sorts by `score` gets one arbitrary order for every row.
 */
export interface AddressResult {
  items: SearchHit[];
  counts: AddressCounts;
  /** The index is still filling — see {@link LocalSearchResult.indexing}. Same rule, same sentence. */
  indexing: boolean;
}

/**
 * The address equality, in one place — `lower()`, and deliberately NOT
 * `trim()`. It is the rule the rest of the tree applies:
 * `messages_account_from_addr_idx` folds case and nothing else,
 * `SearchService`'s sender filter is `lower() = lower()` with no trim, and
 * `address-book.ts` keys `raw.toLowerCase()`. A trim here would make the
 * device answer a wider question than the archive; `address-key.ts` states
 * the general form: a grouping may be narrower than the constraint it
 * mirrors, never wider. Trimming is wider.
 */
export function addressMatchKey(address: string): string {
  return address.toLowerCase();
}

export interface SearchFacets {
  /** Counts per client view (ohbox/reads/receipts/…). */
  folder: Record<string, number>;
  sender: Array<{ address: string; name: string | null; count: number }>;
  hasAttachment: { true: number; false: number };
  unread: { true: number; false: number };
}

/**
 * WHAT THE LOCAL INDEX WAS ABLE TO READ — reported with every result, because a surface that
 * shows these hits is implicitly making a claim about the corpus.
 *
 * `full` counts messages whose whole text this index read. It is ZERO, always, and that is the
 * statement rather than an omission: every message contributes subject, sender, recipients and
 * at most 200 characters of preview, and the whole text is searched in the archive. The field
 * stays because the surface's sentence is built from it — a device that indexes bodies again
 * sets it, and the test beside it pins the zero until one does.
 */
export interface SearchCoverage {
  /** Messages in the mirror when this index was built. */
  messages: number;
  /** …of which the FULL text was indexable. Zero — see {@link SearchCoverage}. */
  full: number;
}

export interface LocalSearchResult {
  /**
   * THE EXACT TIER — every token matched literally (an exact term or a prefix of one). This is
   * the answer, and a hit here never carries a fuzzy match.
   *
   * The field keeps its name and its meaning narrows, which is deliberate: a caller that reads
   * only `items` and ignores `similar` gets a strictly better list than it used to, never a
   * mixed one. There is no way to opt into the old interleaving by forgetting a field.
   */
  items: SearchHit[];
  /**
   * THE SIMILAR TIER — hits at least one of whose tokens only matched through typo tolerance.
   *
   * **Non-empty only when `items` is empty** (`showSimilar`, and the argument for the floor is
   * in `@trafficflow/core/search-rank`). A surface renders these under their own heading and
   * below the exact ones; because of the rule, "below the exact ones" is always "below none".
   */
  similar: SearchHit[];
  /** Which tier `items ++ similar` came from — `similar` exactly when `items` is empty. */
  tier: SearchTier;
  facets: SearchFacets;
  /** What this answer is an answer OVER. See {@link SearchCoverage}. */
  coverage: SearchCoverage;
  /**
   * A NEWER INDEX IS STILL BEING BUILT — these rows are over an older mirror than the one on
   * screen, or (with `coverage.messages === 0`) over nothing yet. A surface says so: an empty
   * list while the index is filling is "not yet", never "nothing", and the two are different
   * sentences. {@link SearchIndex.search} always reports `false` — an index that answers is
   * built; whether the ENGINE has a newer build in flight is the engine's fact and it overrides
   * this on the way out.
   */
  indexing: boolean;
}

/**
 * Field weights. Subject over sender over preview text — a term in the subject line is a stronger
 * statement about what a message is about than the same term buried in the first 200 characters.
 *
 * These now only ever compare LIKE WITH LIKE. Before the tiers they also decided exact-versus-
 * guess contests, which is the comparison they are useless for: `3 × 0.43` beat `1 × 1.0` and
 * put a trigram guess above the reader's own word.
 */
const FIELD_WEIGHT = { subject: 3, from: 2, text: 1 } as const;
const FUZZY_THRESHOLD = 0.4;

/**
 * HOW LONG ONE SYNCHRONOUS STRETCH OF AN INDEX BUILD MAY RUN — see {@link SearchIndex.buildSliced}.
 *
 * One frame at 60 Hz is 16.7 ms, so a slice that ends at 16 leaves the browser its frame. It is a
 * FLOOR on the check rather than a ceiling on the work: the slice ends at the first message whose
 * indexing carried it past the mark, so the real stretch is 16 ms plus one message.
 */
export const BUILD_SLICE_MS = 16;

/** The clock a never-yielding fill is handed: it is never read, because `sliceMs` is `null`. */
const ZERO_CLOCK = (): number => 0;

/**
 * Multi-word queries prefer the phrase — a bonus when the typed words appear
 * together, in order. Applied to subject and sender only, a memory decision:
 * those strings are already on the `EngineMessage`, while holding every
 * hydrated body as a searchable string would double the index's footprint
 * for a signal that matters most where it is cheapest — a subject is a
 * phrase, a body is prose. Additive on top of token scores, never a
 * multiplier: a promotion within the exact tier, not a way out of it.
 */
const PHRASE_BONUS = { subject: 2, from: 1 } as const;

/**
 * Text → terms, and a hyphenated compound is itself beside its parts:
 * `compoundForms` (`@trafficflow/core/search-rank`) makes `Your D-U-N-S
 * Number` index `d-u-n-s` beside `your` and `number`, as the stores do, so
 * this first paint never finds what the store's answer drops. The query
 * runs through this same function. Compounds come first so `matches[0]` is
 * the form present in the subject (the view highlights by finding it). A
 * compound-free text is untouched.
 */
function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const words = (lower.match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length >= 2);
  const forms = compoundForms(lower);
  if (forms.length === 0) return words;
  const seen = new Set(words);
  const extra = forms.filter((f) => !seen.has(f));
  return extra.length === 0 ? words : [...extra, ...words];
}

/** A typed path, filename, domain, or address prefix. A period on a single word is sentence punctuation. */
function compoundPrefixOf(text: string): { text: string; first: string } | null {
  if (!/^\/?[\p{L}\p{N}][\p{L}\p{N}./@+_-]*$/u.test(text)) return null;
  const first = /^\/?([\p{L}\p{N}]+)/u.exec(text)?.[1];
  if (first === undefined || first.length < 2) return null;
  const shape = text.endsWith(".") ? text.slice(0, -1) : text;
  if (!/[./@+]/u.test(shape)) return null;
  // The existing lexical arm owns decimals and other digit-only compounds.
  if (!/\p{L}/u.test(shape)) return null;
  return { text: text.toLowerCase(), first: first.toLowerCase() };
}

/** pg_trgm-style padded trigrams: "  t", " te", "ter", …, "rm " */
function trigrams(term: string): Set<string> {
  const padded = `  ${term} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  return out;
}

/**
 * CAN DICE REACH THE THRESHOLD AT ALL, FROM THE TWO SET SIZES? A cheap refusal before the
 * intersection, and it is EXACT rather than a heuristic: `2c/(|A|+|B|)` with `c ≤ min(|A|,|B|)`
 * is at most `2min/(min+max)`, which drops below 0.4 exactly once `max > 4·min`. So a term this
 * refuses could not have cleared the threshold whatever its trigrams were — no match is lost,
 * which is what makes it a prune and not a narrowing of typo tolerance.
 */
function cannotReach(a: number, b: number): boolean {
  return (a > b ? a : b) > 4 * (a < b ? a : b);
}

function diceSimilarity(a: Set<string>, b: Set<string>): number {
  let common = 0;
  for (const t of a) if (b.has(t)) common++;
  return (2 * common) / (a.size + b.size);
}

/** Which sides of ONE message ONE address sat on. Both can be true — see {@link AddressCounts}. */
interface AddressSides {
  from: boolean;
  to: boolean;
}

/** What one message posted, so {@link SearchIndex.apply} can take exactly that back out. */
interface PostedBy {
  terms: string[];
  addresses: string[];
}

/**
 * THE MESSAGES THAT MOVED — what {@link SearchIndex.apply} costs its time in.
 *
 * An update is an `upserted` entry, not a patch: a message is re-indexed whole, which is both
 * simpler and exact, and is still O(one message). `removed` carries ids because a removed message
 * is gone from the mirror and there is nothing left to read fields off.
 */
export interface SearchDelta {
  upserted: readonly EngineMessage[];
  removed: readonly string[];
}

export class SearchIndex {
  /** term → messageId → best field weight */
  // Each posting stores only the strongest field weight for this term and message.
  private readonly postings = new Map<string, Map<string, number>>();
  /**
   * EXACT ADDRESS → messageId → which sides — a SEPARATE map from {@link postings}, and the separation is the whole
   * feature. {@link tokenize} splits on every non-alphanumeric character, so `anna@corp.com` enters `postings` as the
   * three unrelated terms `anna`, `corp`, `com` — and `com` is a term that every address on the internet shares.
   * There is therefore no way to ask `postings` for one ADDRESS: the query `anna@corp.com` matches `anna@other.com`
   * and `bob@corp.com` on two of its three tokens each, and a prefix arm widens it further. That is right for
   * searching and useless for identity. So an address is stored WHOLE and lowercased, and the only operation on this
   * map is a map lookup — no prefix arm, no trigrams, no scoring. It costs one entry per distinct address per
   * message, which is bounded by the recipients a message actually names.
   */
  private readonly addresses = new Map<string, Map<string, AddressSides>>();
  private readonly trigramCache = new Map<string, Set<string>>();
  private readonly messages = new Map<string, EngineMessage>();
  /**
   * messageId → the terms and address keys it posted — the REVERSE MAP that makes a removal
   * exact without a second pass. The alternative that LOOKS equivalent is re-tokenizing the
   * message's fields at removal time, and it is not: it pays the tokenize work again, which is
   * the work this whole change exists to stop paying, and it is correct only while the caller
   * removes BEFORE it replaces. Written by {@link add} from the same loop that posts, so the two
   * cannot disagree about what was posted — which is the property the removal reads.
   */
  private readonly postedBy = new Map<string, { terms: string[]; addresses: string[] }>();

  /**
   * ONE INDEXING LOOP, TWO DOORS — a generator, so the time-sliced door and the synchronous one
   * cannot drift into two loops with two sets of rules. It yields whenever the current slice has
   * run for `sliceMs`; `null` means never yield, which is what {@link SearchIndex.build} passes.
   *
   * `rows` is read from the reader ONCE by the caller and is the corpus for the whole walk: it
   * holds entity references, and every mirror write replaces the entity object rather than
   * mutating it, so what this walk sees is the mirror as of that one read. That is what makes a
   * finished index attributable to one version even though the walk spans several.
   */
  private *fill(rows: readonly EngineMessage[], sliceMs: number | null, now: () => number): Generator<void> {
    let mark = now();
    for (const m of rows) {
      this.add(m);
      if (sliceMs !== null && now() - mark >= sliceMs) {
        yield;
        mark = now();
      }
    }
  }

  /**
   * Build over the mirror in one synchronous pass — the door for a corpus small enough that the
   * cost does not matter (tests, a fixture world) and the fallback shape of the sliced door.
   * A surface on the keystroke path takes {@link SearchIndex.buildSliced} instead.
   */
  static build(reader: EntityReader): SearchIndex {
    return fillSync(new SearchIndex(), reader.list<EngineMessage>("message"));
  }

  /** {@link fill} with no slicing — reachable from {@link fillSync}, which is the only caller. */
  fillAll(rows: readonly EngineMessage[]): Generator<void> {
    return this.fill(rows, null, ZERO_CLOCK);
  }

  /**
   * THE SYNCHRONOUS BUILD, BUT ONLY IF THE CORPUS IS SMALL ENOUGH TO BE WORTH IT — `null` when
   * it is not, and the caller then goes through {@link SearchIndex.buildSliced}.
   *
   * The bound is read from the reader's own row array BEFORE a single message is indexed, so a
   * refusal costs the walk nothing. It exists because a demo world, a fixture mount and a young
   * mailbox all index inside a frame, and making those wait a macrotask for their first answer
   * would be a regression dressed as a fix: the keystroke path is only worth protecting from work
   * that is actually large.
   */
  static buildWithin(reader: EntityReader, maxMessages: number): SearchIndex | null {
    const rows = reader.list<EngineMessage>("message");
    return rows.length > maxMessages ? null : fillSync(new SearchIndex(), rows);
  }

  /**
   * THE SAME BUILD, HANDED BACK TO THE EVENT LOOP EVERY {@link BUILD_SLICE_MS}.
   *
   * The build is main-thread JavaScript over the whole mirror, and it used to run to completion
   * inside one call from a keystroke handler. Sliced, no single stretch of it can miss a frame,
   * so a person keeps typing into a box that is still filling. `cancelled` is asked on both
   * sides of every yield and answering `true` abandons the walk and returns `null`: a mirror
   * that was wiped under a build must not have that build's index installed over the new one.
   */
  static async buildSliced(
    reader: EntityReader,
    opts: {
      sliceMs?: number;
      now?: () => number;
      cancelled?: () => boolean;
      yieldTo?: () => Promise<void>;
    } = {},
  ): Promise<SearchIndex | null> {
    const cancelled = opts.cancelled ?? (() => false);
    const yieldTo = opts.yieldTo ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
    const idx = new SearchIndex();
    if (cancelled()) return null;
    const rows = reader.list<EngineMessage>("message");
    for (const _ of idx.fill(rows, opts.sliceMs ?? BUILD_SLICE_MS, opts.now ?? Date.now)) {
      await yieldTo();
      if (cancelled()) return null;
    }
    return cancelled() ? null : idx;
  }

  /** What this index was able to read. Reported with every result — see {@link SearchCoverage}. */
  coverage(): SearchCoverage {
    // `full` is structurally zero: no body text enters this index. See {@link SearchCoverage}.
    return { messages: this.messages.size, full: 0 };
  }

  private index(term: string, messageId: string, weight: number, posted: PostedBy): void {
    let map = this.postings.get(term);
    if (!map) {
      map = new Map();
      this.postings.set(term, map);
      /*
       * A TRIGRAM SET ONLY FOR A TERM THE FUZZY ARM CAN REACH. `fuzzyHits` skips every term
       * shorter than MIN_FUZZY_TERM_LEN before it looks the set up, so one minted for a shorter
       * term is memory nothing ever reads — and short terms are the common ones. The floor is
       * the same constant both sides read, so the invariant "every term the arm reaches has a
       * set" holds by construction rather than by a check.
       */
      if (term.length >= MIN_FUZZY_TERM_LEN) this.trigramCache.set(term, trigrams(term));
    }
    const existing = map.get(messageId);
    if (existing === undefined) posted.terms.push(term);
    if (existing === undefined || existing < weight) map.set(messageId, weight);
  }

  /**
   * Record that ONE address sat on ONE side of ONE message. Idempotent per side, and a second
   * call for the other side keeps the first: a self-CC is `from` AND `to`, not the later of the
   * two.
   *
   * An empty address is dropped rather than stored under the key `""`. A `From` header can
   * genuinely be blank (`messages.from_address` is `NOT NULL DEFAULT ''` on the server), and a
   * bucket under the empty key would collect every such message and then answer them all to a
   * caller whose address happened to normalize to nothing.
   */
  private indexAddress(address: string, messageId: string, side: "from" | "to", posted: PostedBy): void {
    const key = addressMatchKey(address);
    if (key === "") return;
    let byMessage = this.addresses.get(key);
    if (!byMessage) {
      byMessage = new Map();
      this.addresses.set(key, byMessage);
    }
    const sides = byMessage.get(messageId);
    if (sides) sides[side] = true;
    else {
      byMessage.set(messageId, { from: side === "from", to: side === "to" });
      posted.addresses.push(key);
    }
  }

  /**
   * EVERY MESSAGE ON THIS DEVICE INVOLVING ONE ADDRESS, newest first, with the counts for all three directions — the
   * address view's whole device half. THE COUNTS ARE ALWAYS ALL THREE, WHATEVER `direction` ASKS FOR: `items` is
   * filtered by `direction`; `counts` is not, and that asymmetry is deliberate. The toggle has to be able to say "All
   * 12 · From them 9 · To them 4" while showing one of the three, and a caller that had to call three times to fill
   * in its own control would either walk the postings three times or (far more likely) label the two it did not ask
   * for with the number it did. ORDER: NEWEST FIRST, BY {@link compareRanked} WITH AN EQUAL SCORE: Not a private date
   * comparator.
   */

  /**
   * With every `score` equal, `compareRanked` degrades exactly to `date desc, nulls last, id` — which IS
   * newest-first, with the undated-sorts-last rule and the stable `id` tail that keep a list from reshuffling itself
   * between renders. Writing a second comparator here would be a second place for those two rules to be got wrong.
   */
  messagesWith(address: string, direction: AddressDirection = "any"): AddressResult {
    const key = addressMatchKey(address);
    const byMessage = key === "" ? undefined : this.addresses.get(key);
    if (byMessage === undefined) return { items: [], counts: { any: 0, from: 0, to: 0 }, indexing: false };

    const counts: AddressCounts = { any: 0, from: 0, to: 0 };
    const rows: Array<{ hit: SearchHit; row: RankedRow }> = [];
    for (const [id, sides] of byMessage) {
      const message = this.messages.get(id);
      // A posting with no message would be a torn index. `add` writes both from one call, so
      // this cannot happen — and it is skipped rather than asserted because the alternative is
      // throwing out of a keystroke-path selector on a mirror we could still answer from.
      if (message === undefined) continue;
      counts.any++;
      if (sides.from) counts.from++;
      if (sides.to) counts.to++;
      const wanted = direction === "any"
        || (direction === "from" && sides.from)
        || (direction === "to" && sides.to);
      if (!wanted) continue;
      rows.push({
        // score 0 and no matches — an equality has no relevance. See {@link AddressResult}.
        hit: { message, score: 0, matches: [] },
        row: { score: 0, dateMs: stampOf(message), id: message.id },
      });
    }
    rows.sort((a, b) => compareRanked(a.row, b.row));
    return { items: rows.map((r) => r.hit), counts, indexing: false };
  }

  /**
   * ONE MESSAGE'S HEADERS AND ITS PREVIEW — never its body.
   *
   * It used to take the hydrated `message_body` text as a second argument and tokenize the whole
   * mail. A body is prose of thousands of characters against a subject's handful, so the term set
   * it minted was most of the index and most of the build; the archive already searches bodies
   * with Postgres FTS, and a second whole-text index on the device bought a narrower answer for
   * main-thread seconds. What stays is what the wire already carries on the message row.
   */
  add(m: EngineMessage): void {
    this.messages.set(m.id, m);
    const posted = { terms: [] as string[], addresses: [] as string[] };
    this.postedBy.set(m.id, posted);
    for (const t of tokenize(m.subject)) this.index(t, m.id, FIELD_WEIGHT.subject, posted);
    for (const t of tokenize(`${m.from.name ?? ""} ${m.from.address}`)) this.index(t, m.id, FIELD_WEIGHT.from, posted);
    // THE EXACT ADDRESSES, on top of the tokens above — see {@link SearchIndex.addresses}.
    // `?? []` on the recipients and not on `from`: the mirror is persisted on the device and a
    // row written by a build that predates `to`/`cc` genuinely has neither, exactly as
    // `address-book.ts` guards them; `from` has been on the DTO since the first message row.
    this.indexAddress(m.from.address, m.id, "from", posted);
    for (const who of m.to ?? []) this.indexAddress(who.address, m.id, "to", posted);
    for (const who of m.cc ?? []) this.indexAddress(who.address, m.id, "to", posted);
    // The preview — `bodySnippet()` in core, whitespace-collapsed and cut at 200 characters. The
    // whole of the body text this index holds, and the reason a term past that cut is an archive
    // question rather than a device one.
    for (const t of tokenize(m.snippet)) this.index(t, m.id, FIELD_WEIGHT.text, posted);
  }

  /**
   * BRING THE INDEX UP TO A SET OF CHANGED MESSAGES — O(the messages that moved), never O(the
   * mirror). An upsert is a removal followed by an add, in that order: a message whose subject
   * was edited ends up posting under its new terms and under none of its old ones, and doing it
   * the other way round would add the new postings and then take them straight back out.
   */
  apply(delta: SearchDelta): void {
    for (const id of delta.removed) this.remove(id);
    for (const m of delta.upserted) {
      this.remove(m.id);
      this.add(m);
    }
  }

  /**
   * EVERYTHING ONE MESSAGE POSTED, TAKEN BACK OUT. A term whose last posting goes takes its
   * posting map and its trigram set with it, so a mailbox that turns over does not accumulate
   * empty maps the prefix and fuzzy arms then walk on every keystroke.
   */
  private remove(id: string): void {
    const posted = this.postedBy.get(id);
    this.messages.delete(id);
    this.postedBy.delete(id);
    if (posted === undefined) return;
    for (const term of posted.terms) {
      const map = this.postings.get(term);
      if (map === undefined) continue;
      map.delete(id);
      if (map.size === 0) {
        this.postings.delete(term);
        this.trigramCache.delete(term);
      }
    }
    for (const key of posted.addresses) {
      const byMessage = this.addresses.get(key);
      if (byMessage === undefined) continue;
      byMessage.delete(id);
      if (byMessage.size === 0) this.addresses.delete(key);
    }
  }

  /**
   * BRING THE INDEX UP TO THE MIRROR — the delta producer, and `null` when more than
   * `maxChanges` messages moved, which tells the caller to build afresh instead.
   *
   * The changed set is found by ENTITY IDENTITY, not by a subscription: every mirror write
   * replaces the entity object rather than mutating it, so `messages.get(id) === entity` is an
   * exact "unchanged". Deliberate over hooking the sixteen writers, one of which a hand-wired
   * feed would miss silently. The walk is a pointer compare per row; the INDEXING work, which is
   * the cost this exists to remove, is proportional to what moved.
   */
  refresh(reader: EntityReader, maxChanges: number): number | null {
    const rows = reader.entries<EngineMessage>("message");
    const upserted: EngineMessage[] = [];
    const seen = new Set<string>();
    let added = 0;
    for (const { id, entity } of rows) {
      seen.add(id);
      if (!this.messages.has(id)) added++;
      if (this.messages.get(id) === entity) continue;
      upserted.push(entity);
      if (upserted.length > maxChanges) return null;
    }
    /*
     * REMOVALS WITHOUT A THIRD WALK. After the loop `seen` is the mirror's id set, so
     * |mirror| = |kept| + |added| and the messages this index still holds that the mirror does
     * not are |held| + |added| - |seen|. Equal means none, and the walk below is skipped — which
     * is the common case, since nothing removes a message on an ordinary drain.
     */
    const removed: string[] = [];
    if (this.messages.size + added !== seen.size) {
      for (const id of this.messages.keys()) if (!seen.has(id)) removed.push(id);
    }
    if (upserted.length + removed.length > maxChanges) return null;
    this.apply({ upserted, removed });
    return upserted.length + removed.length;
  }

  /**
   * One query token's hits from the LITERAL arms: exact term (×1), prefix of a term (×0.7).
   *
   * The prefix arm is what makes the index answer as-you-type — "invoi" has to find the invoice
   * before the reader has finished the word — and it is counted as literal rather than as a
   * guess because the reader's characters are all present, in order, at the start of the term.
   * `stopword`: the term itself counts only in the subject or sender, as the server finds it there by
   * its characters; its text never holds it whole.
   */
  private literalHits(q: string, stopword = false): Map<string, { score: number; match: SearchMatch }> {
    const hits = new Map<string, { score: number; match: SearchMatch }>();
    const exact = this.postings.get(q);
    if (exact) {
      for (const [id, weight] of exact) {
        if (stopword && weight === FIELD_WEIGHT.text) continue;
        hits.set(id, { score: weight, match: { token: q, term: q, fuzzy: false } });
      }
    }
    for (const [term, map] of this.postings) {
      if (term === q || !term.startsWith(q)) continue;
      // `your` → `yours`, `agai` → `again`: from four letters the server's text holds no stopword to start.
      const stopTerm = q.length >= 4 && SEARCH_STOPWORDS.has(term);
      for (const [id, weight] of map) {
        if (stopTerm && weight === FIELD_WEIGHT.text) continue;
        const score = weight * 0.7;
        const prev = hits.get(id);
        if (!prev || prev.score < score) hits.set(id, { score, match: { token: q, term, fuzzy: false } });
      }
    }
    return hits;
  }

  /** A typed compound is checked in the source field after a lookup by its first word. */
  private compoundHits(prefix: NonNullable<ReturnType<typeof compoundPrefixOf>>): Map<string, { score: number; match: SearchMatch }> {
    const hits = new Map<string, { score: number; match: SearchMatch }>();
    const literal = prefix.text.replace(/[.+]/g, "\\$&");
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])(${literal})`, "iu");
    for (const id of this.literalHits(prefix.first).keys()) {
      const m = this.messages.get(id)!;
      const people = [m.from, ...m.to, ...m.cc].map((person) => `${person.name ?? ""} ${person.address}`).join(" ");
      for (const [value, weight] of [[m.subject, FIELD_WEIGHT.subject], [people, FIELD_WEIGHT.from], [m.snippet, FIELD_WEIGHT.text]] as const) {
        if (!pattern.test(value)) continue;
        hits.set(id, { score: weight * 0.7, match: { token: prefix.text, term: prefix.text, fuzzy: false } });
        break;
      }
    }
    return hits;
  }

  /**
   * One query token's hits WITH typo tolerance — the literal arms plus the padded-trigram arm. Two length floors, and
   * they bound different strings. The QUERY token must be long enough to be worth guessing about at all; the INDEXED
   * TERM must be long enough that a guess against it means something. The second one did not exist, and its absence
   * was the loudest half of the complaint this tier model answers: on the demo corpus `invoce` matched the two-letter
   * word `in` at a similarity over the threshold and dragged nineteen unrelated messages into a one-answer query, and
   * `anna` reached twelve of them through `and`. Both floors live in `@trafficflow/core/search-rank` so the hosted
   * door can be held to the same shape.
   */
  private fuzzyHits(q: string, stopword = false, compound?: NonNullable<ReturnType<typeof compoundPrefixOf>>): Map<string, { score: number; match: SearchMatch }> {
    const hits = compound === undefined ? this.literalHits(q, stopword) : this.compoundHits(compound);
    if (q.length < MIN_FUZZY_QUERY_LEN) return hits;
    const qTri = trigrams(q);
    const separators = (term: string) => term.replace(/[\p{L}\p{N}]/gu, "");
    const shape = compound === undefined ? null : separators(q);
    for (const [term, map] of this.postings) {
      if (term === q || term.startsWith(q)) continue;
      if (term.length < MIN_FUZZY_TERM_LEN) continue;
      // Every term past that floor has a set — {@link SearchIndex.index} mints on the same floor.
      const tTri = this.trigramCache.get(term)!;
      if (cannotReach(qTri.size, tTri.size)) continue;
      const sim = diceSimilarity(qTri, tTri);
      if (sim < FUZZY_THRESHOLD) continue;
      if (shape !== null && separators(term) !== shape) continue;
      // The server's closest words hold no stopword: `yours` never reaches the text's `your`.
      const stopTerm = SEARCH_STOPWORDS.has(term);
      for (const [id, weight] of map) {
        if (stopTerm && weight === FIELD_WEIGHT.text) continue;
        const score = weight * sim;
        const prev = hits.get(id);
        if (!prev || prev.score < score) hits.set(id, { score, match: { token: q, term, fuzzy: true } });
      }
    }
    return hits;
  }

  /** AND across the query's tokens: a message must answer every one of them. */
  private intersect(
    qTokens: string[],
    arm: (q: string) => Map<string, { score: number; match: SearchMatch }>,
  ): Map<string, { score: number; matches: SearchMatch[] }> {
    let candidates: Map<string, { score: number; matches: SearchMatch[] }> | null = null;
    for (const q of qTokens) {
      const tokenHits = arm(q);
      if (candidates === null) {
        candidates = new Map();
        for (const [id, hit] of tokenHits) candidates.set(id, { score: hit.score, matches: [hit.match] });
      } else {
        const next = new Map<string, { score: number; matches: SearchMatch[] }>();
        for (const [id, acc] of candidates) {
          const hit = tokenHits.get(id);
          if (hit) next.set(id, { score: acc.score + hit.score, matches: [...acc.matches, hit.match] });
        }
        candidates = next;
      }
      if (candidates.size === 0) break;
    }
    return candidates ?? new Map();
  }

  /**
   * The letters excluded words leave out, or `null` when none is excluded: a letter whose terms hold
   * one of their words, a longer word starting with it, or a start of it of four letters or more
   * (`thank` for `thanks`). The stores stem the word; a letter in doubt is left out.
   */
  private holding(excluded: readonly string[]): ((id: string) => boolean) | null {
    const words = excluded.flatMap((t) => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
    if (words.length === 0) return null;
    const holds = (term: string): boolean => words.some((w) => term.startsWith(w) || (term.length >= HELD_START_MIN && w.startsWith(term)));
    return (id) => this.postedBy.get(id)?.terms.some(holds) ?? true;
  }

  /** Score → hit, phrase bonus applied, ordered by {@link compareRanked}, then cut to `limit`. */
  private rank(
    candidates: Map<string, { score: number; matches: SearchMatch[] }>,
    phrase: string | null,
    limit: number,
  ): SearchHit[] {
    const hits: SearchHit[] = [];
    for (const [id, acc] of candidates) {
      const message = this.messages.get(id)!;
      let score = acc.score;
      if (phrase !== null) {
        if (phraseField(message.subject).includes(phrase)) score += PHRASE_BONUS.subject;
        else if (phraseField(`${message.from.name ?? ""} ${message.from.address}`).includes(phrase)) {
          score += PHRASE_BONUS.from;
        }
      }
      hits.push({ message, score, matches: acc.matches });
    }
    hits.sort((a, b) =>
      compareRanked(
        { score: a.score, dateMs: stampOf(a.message), id: a.message.id },
        { score: b.score, dateMs: stampOf(b.message), id: b.message.id },
      ),
    );
    return hits.slice(0, limit);
  }

  /**
   * A query that tokenizes to nothing is still a question — matched verbatim over subject and sender,
   * case-insensitively. This used to return the empty answer, the shape the `D-U-N-S` report arrived as: silence
   * indistinguishable from an empty mailbox. `x`, `#4` and `y@d` all name something; a two-character floor is a
   * sensible rule for TERMS and a wrong answer to a person who typed one character on purpose. The scan is acceptable
   * here and nowhere else: it walks every message — exactly what the postings map exists to avoid — but is reached
   * only by a query the postings map cannot answer at all (every run of letters and digits a single character), which
   * is the first keystroke of an ordinary query and nothing else.
   */

  /**
   * Two strings per message, `includes` on each; `search-budget.test.ts` measures it on a synthetic
   * twenty-thousand-row index so the claim is a number (spelled out — the publish prose gate reads a bare count
   * beside "messages" as a count of somebody's mail). `tier` is `exact`: the reader's characters are present, in
   * order, in the field — not a guess, and not Similar.
   */
  private verbatim(query: string, limit: number, leftOut: ((id: string) => boolean) | null): LocalSearchResult {
    const needle = query.trim().toLowerCase();
    if (needle === "") {
      return { items: [], similar: [], tier: "exact", facets: emptyFacets(), coverage: this.coverage(), indexing: false };
    }
    const match: SearchMatch = { token: needle, term: needle, fuzzy: false };
    /**
     * ORDERED ON A PRECOMPUTED KEY, and this is not a micro-optimisation — it is what keeps the scan inside a
     * keystroke. `rank` calls `stampOf` (a `Date.parse`) on BOTH SIDES OF EVERY COMPARISON, which is right and free
     * for a token arm's handful of candidates and about 285 000 parses for a single common character that matched a
     * whole mirror: measured 25.7 ms on the twenty-thousand-row benchmark index, most of it there, against 12 ms for
     * the scan and the sort themselves. So the date is parsed ONCE PER MESSAGE and the rows are ordered by {@link
     * compareRanked} — the shared comparator, unchanged — before the surviving page is materialised. A top-of-list
     * selection under the ordering rule, never a window ranked after the fact. There is no phrase bonus to apply: a
     * query with no tokens has no token sequence to prefer.
     */
    const rows: RankedRow[] = [];
    for (const [id, m] of this.messages) {
      // Subject over sender, the same weights the token arms use — and the subject is checked
      // first so a message matching both is scored as the stronger of the two, not the last.
      const weight = m.subject.toLowerCase().includes(needle)
        ? FIELD_WEIGHT.subject
        : `${m.from.name ?? ""} ${m.from.address}`.toLowerCase().includes(needle)
          ? FIELD_WEIGHT.from
          : 0;
      if (weight === 0 || leftOut?.(id) === true) continue;
      rows.push({ score: weight, dateMs: stampOf(m), id });
    }
    rows.sort(compareRanked);
    const items: SearchHit[] = rows.slice(0, limit).map((r) => ({
      message: this.messages.get(r.id)!,
      score: r.score,
      matches: [match],
    }));
    return { items, similar: [], tier: "exact", facets: facetsOf(items), coverage: this.coverage(), indexing: false };
  }

  /**
   * THE ANSWER, IN TIERS. Exact and prefix matches are the result; typo tolerance is a second, separately-labelled
   * answer that exists only when the first one is empty. THE FUZZY ARM IS NOT RUN AT ALL WHEN THERE ARE EXACT HITS:
   * That is the rule's shape and it is also where the cost went. The literal arms are a map lookup plus one pass over
   * the term list for prefixes; the fuzzy arm computes a trigram set intersection against EVERY indexed term, for
   * every query token, on every keystroke. On a large mirror that is the dominant cost of a search, and under this
   * rule the common case — a query with an answer — never pays it.
   */
  search(query: string, opts: { limit?: number; accept?: (message: EngineMessage) => boolean; compare?: (a: EngineMessage, b: EngineMessage) => number } = {}): LocalSearchResult {
    // AN EXCLUDED WORD ONLY LEAVES LETTERS OUT, as in the stores: the words asked are searched, and
    // a letter holding an excluded word is left out of both tiers. Excluded words alone paint nothing.
    const asked = positiveText(query);
    const excluded = this.holding(excludedOperands(query));
    const { accept, compare } = opts;
    const leftOut = accept ? (id: string) => {
      const message = this.messages.get(id);
      return excluded?.(id) === true || message === undefined || !accept(message);
    } : excluded;
    const compounds = new Map<string, NonNullable<ReturnType<typeof compoundPrefixOf>>>();
    const qTokens = /[./@+]/u.test(asked)
      ? asked.split(/\s+/u).flatMap((term) => {
        const prefix = compoundPrefixOf(term);
        if (prefix === null) return tokenize(term);
        compounds.set(prefix.text, prefix);
        return [prefix.text];
      })
      : tokenize(asked);
    const hitsOf = (q: string, fuzzy: boolean, stopword: boolean) => {
      const compound = compounds.get(q);
      if (fuzzy) return this.fuzzyHits(q, stopword, compound);
      return compound === undefined ? this.literalHits(q, stopword) : this.compoundHits(compound);
    };
    const limit = opts.limit ?? 50;
    const ordered = (items: LocalSearchResult["items"]) => compare
      ? items.sort((a, b) => compare(a.message, b.message)).slice(0, limit)
      : items;
    const rankLimit = compare ? this.messages.size : limit;
    if (qTokens.length === 0) {
      const result = this.verbatim(asked, rankLimit, leftOut);
      return compare ? { ...result, items: ordered(result.items) } : result;
    }
    // A single-token query has no phrase to prefer — the token IS the phrase, and every hit
    // would earn the same bonus, which is not an ordering.
    const phrase = qTokens.length > 1 ? phraseField(asked) : null;
    // A server stopword alone, from four letters: the server reads it only as the start of a longer word.
    const stopword = qTokens.length === 1 && qTokens[0]!.length >= 4 && SEARCH_STOPWORDS.has(qTokens[0]!);

    const exact = without(this.intersect(qTokens, (q) => hitsOf(q, false, stopword)), leftOut);
    if (!showSimilar(exact.size)) {
      const items = ordered(this.rank(exact, phrase, rankLimit));
      return { items, similar: [], tier: "exact", facets: facetsOf(items), coverage: this.coverage(), indexing: false };
    }

    // `exact` is empty here under today's floor; the subtraction below does not assume that, so
    // the floor can move without this quietly listing a message under both headings.
    const withFuzzy = without(this.intersect(qTokens, (q) => hitsOf(q, true, stopword)), leftOut);
    for (const id of exact.keys()) withFuzzy.delete(id);
    const items = ordered(this.rank(exact, phrase, rankLimit));
    const similar = ordered(this.rank(withFuzzy, phrase, rankLimit));
    return {
      items,
      similar,
      tier: items.length === 0 && similar.length > 0 ? "similar" : "exact",
      facets: facetsOf(items.length > 0 ? items : similar),
      coverage: this.coverage(),
      indexing: false,
    };
  }
}

/**
 * Drain {@link SearchIndex.fill} with no yielding — the shape both synchronous doors take. A
 * function rather than a repeated `for` loop so there is exactly one place that says "never
 * yield" and the two doors cannot come to mean different things by it.
 */
function fillSync(idx: SearchIndex, rows: readonly EngineMessage[]): SearchIndex {
  for (const _ of idx.fillAll(rows)) {
    // `fillAll` never yields; the loop exists to drive the generator to completion.
  }
  return idx;
}

/** The shortest start of an excluded word that holds it, as a stem would (`thank` of `thanks`). */
const HELD_START_MIN = 4;

/** `hits` less the letters `leftOut` names. */
function without<V>(hits: Map<string, V>, leftOut: ((id: string) => boolean) | null): Map<string, V> {
  if (leftOut !== null) for (const id of [...hits.keys()]) if (leftOut(id)) hits.delete(id);
  return hits;
}

/** `Date:` as millis for the tie-break, or `null` for a message that has none. */
function stampOf(m: EngineMessage): number | null {
  if (!m.date) return null;
  const t = Date.parse(m.date);
  return Number.isFinite(t) ? t : null;
}

/**
 * A field reduced to " token token token " — the same normalization {@link tokenize} applies,
 * rejoined and padded. The padding is what makes a plain `includes` a whole-token-sequence
 * test: " glaze evening " cannot match inside "unglazed evenings".
 */
function phraseField(text: string): string {
  return ` ${(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ")} `;
}

/**
 * THE ANSWER WHEN THERE IS NO INDEX YET — an empty list that SAYS it is empty for want of an
 * index rather than for want of mail. The distinction is the whole of it: a surface handed
 * `items: []` with nothing else to read prints "Nothing on this device", which is a claim about
 * somebody's mailbox made by a build that has not run. `coverage.messages` is 0 for the same
 * reason — this is an answer over nothing, and it reports that rather than borrowing a count.
 */
export function indexingResult(): LocalSearchResult {
  return {
    items: [],
    similar: [],
    tier: "exact",
    facets: emptyFacets(),
    coverage: { messages: 0, full: 0 },
    indexing: true,
  };
}

/** {@link indexingResult}'s twin for the address view — same rule, same reason. */
export function indexingAddressResult(): AddressResult {
  return { items: [], counts: { any: 0, from: 0, to: 0 }, indexing: true };
}

function emptyFacets(): SearchFacets {
  return { folder: {}, sender: [], hasAttachment: { true: 0, false: 0 }, unread: { true: 0, false: 0 } };
}

function facetsOf(items: SearchHit[]): SearchFacets {
  const facets = emptyFacets();
  const senders = new Map<string, { address: string; name: string | null; count: number }>();
  for (const { message: m } of items) {
    // Facet keys are view ids where a view exists, and otherwise the folder's
    // LEAF — never the raw path. Views render these keys directly, so a raw
    // path here would put a namespaced string straight on screen for any
    // folder this client has no view for.
    const view = VIEW_OF_FOLDER[m.folder] ?? folderLeaf(m.folder);
    facets.folder[view] = (facets.folder[view] ?? 0) + 1;
    const s = senders.get(m.from.address) ?? { address: m.from.address, name: m.from.name, count: 0 };
    s.count++;
    senders.set(m.from.address, s);
    facets.hasAttachment[m.hasAttachments ? "true" : "false"]++;
    facets.unread[m.unread ? "true" : "false"]++;
  }
  facets.sender = [...senders.values()].sort((a, b) => b.count - a.count);
  return facets;
}
