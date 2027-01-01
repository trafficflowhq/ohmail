import type { EmailAddress, EngineMessage } from "@ohmail/wire";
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
import { arrivalMs } from "./selectors.js";
import type { EntityReader } from "./store.js";
import { folderLeaf, VIEW_OF_FOLDER } from "./types.js";

/**
 * Instant local search over the mirror: weighted words of subject, sender, recipients and the 200-character
 * preview, and a trigram arm for typos that runs only when nothing matches exactly.
 *
 * Body text is not in this index. The archive is the body search (`GET /search`); indexing bodies here cost seconds
 * of the main thread. Every result therefore reports {@link SearchCoverage}.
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
 * Which side of a letter an address appeared on. `"from"`: it wrote the letter. `"to"`: it received it, `Cc`
 * included, since a person copied on a letter received it. `"any"`: either.
 */
export type AddressDirection = "any" | "from" | "to";

/**
 * How much mail this device holds for one address. `any` is the union and not `from + to`: a self-CC or a list echo
 * is on both sides, and a sum would say twelve over a list of eleven rows.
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
 * What this device can answer about one address ({@link SearchIndex.messagesWith}). `items` reuses
 * {@link SearchHit} so a surface draws the same row. Every `score` is 0 and `matches` is empty, because an address
 * either equals or does not; the order is the array's own, newest first.
 */
export interface AddressResult {
  items: SearchHit[];
  counts: AddressCounts;
  /** The index is still filling — see {@link LocalSearchResult.indexing}. Same rule, same sentence. */
  indexing: boolean;
}

/**
 * The address equality, in one place: `lower()` and deliberately no `trim()`. The server's index
 * (`messages_account_from_addr_idx`), its sender filter and `address-book.ts` fold case and nothing else, and a
 * trim here would make the device answer a wider question than the archive.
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
 * What the local index was able to read, reported with every result. `full` counts letters whose whole text was
 * read and is always zero; the surface's sentence is built from it, and a test pins the zero.
 */
export interface SearchCoverage {
  /** Messages in the mirror when this index was built. */
  messages: number;
  /** …of which the FULL text was indexable. Zero — see {@link SearchCoverage}. */
  full: number;
}

export interface LocalSearchResult {
  /**
   * The exact tier: every word matched as a term or the start of one. A fuzzy match is never in here, so a caller
   * that ignores `similar` gets a clean list.
   */
  items: SearchHit[];
  /**
   * The similar tier: at least one word matched only through typo tolerance. Filled only when `items` is empty
   * (`showSimilar` in `@trafficflow/core/search-rank`), and drawn under its own heading.
   */
  similar: SearchHit[];
  /** Which tier `items ++ similar` came from — `similar` exactly when `items` is empty. */
  tier: SearchTier;
  facets: SearchFacets;
  /** What this answer is an answer OVER. See {@link SearchCoverage}. */
  coverage: SearchCoverage;
  /**
   * A newer index is still being built: these rows are over an older mirror than the one on screen, or over nothing
   * yet when `coverage.messages` is 0. The surface must say "not yet" and never "nothing".
   * {@link SearchIndex.search} answers `false`; the engine overrides it while a build runs.
   */
  indexing: boolean;
}

/**
 * Subject over sender over preview: a word in the subject says more about a letter. They only compare exact matches
 * with each other.
 */
const FIELD_WEIGHT = { subject: 3, from: 2, text: 1 } as const;
const FUZZY_THRESHOLD = 0.4;
const DEFAULT_SEARCH_LIMIT = 50;

/**
 * How long one stretch of an index build may run ({@link SearchIndex.buildSliced}): a frame at 60 Hz is 16.7 ms.
 * The slice ends at the first letter that passes the mark, so a stretch is 16 ms plus one letter.
 */
export const BUILD_SLICE_MS = 16;

/** The clock a never-yielding fill is handed: it is never read, because `sliceMs` is `null`. */
const ZERO_CLOCK = (): number => 0;

/**
 * A bonus when the typed words stand together in order. Only for subject and sender, whose text is on the
 * `EngineMessage` already; keeping bodies as strings would double the index. Added to the score, never multiplied:
 * a step up within the exact tier.
 */
const PHRASE_BONUS = { subject: 2, from: 1 } as const;

/** Hebrew and Arabic vowel signs, which people leave out when they type. No composed letter holds them. */
const VOWEL_SIGNS = /(?=[\u0591-\u06ed])\p{Mn}/gu;

/**
 * The one spelling the index, the query and the marked word are read in: pasted text mixes the composed and the
 * decomposed umlaut, and Hebrew and Arabic come with and without vowel signs. A dotted capital I (`İkbal`) is a plain
 * one: its small letter is an i and a loose dot, which would end the word behind the i.
 */
export function searchSpelling(text: string): string {
  const composed = text.normalize("NFC").replaceAll("\u0130", "I").replaceAll("i\u0307", "i");
  return /[\u0591-\u06ed]/.test(composed) ? composed.replace(VOWEL_SIGNS, "") : composed;
}

/** Split text into prose and DNS domains, which can use either Unicode composition. */
export function splitAddressDomains(text: string): string[] {
  return text.split(/(@[\p{L}\p{N}\p{M}.-]+)/gu);
}

export function addressSearchSpelling(text: string): string {
  return splitAddressDomains(text).map((part, i) => i % 2 === 0 ? part : part.normalize("NFC")).join("");
}

/**
 * Text to terms. A hyphenated compound is indexed whole beside its parts (`compoundForms` in core: `d-u-n-s` beside
 * `your` and `number`), as the stores do, so this first answer never finds what the store's drops. The query runs
 * through the same function. Compounds come first so `matches[0]` is the form the subject shows.
 */
function tokenize(text: string): string[] {
  const lower = searchSpelling(text).toLowerCase();
  const words = (lower.match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length >= 2);
  const forms = compoundForms(lower);
  if (forms.length === 0) return words;
  const seen = new Set(words);
  const extra = forms.filter((f) => !seen.has(f));
  return extra.length === 0 ? words : [...extra, ...words];
}

/** One person as words for the index: the name or the empty string, one space, then the address. */
function personWords(person: EmailAddress): string {
  return `${person.name ?? ""} ${person.address}`;
}

/** A typed path, filename, domain, or address prefix. A period on a single word is sentence punctuation. */
function compoundPrefixOf(text: string): { text: string; anchor: string } | null {
  const spelling = searchSpelling(text);
  const address = text.includes("@");
  const shapePattern = address
    ? /^[\p{L}\p{N}][\p{L}\p{N}\p{M}.'’@+_-]*$/u
    : /^\/?[\p{L}\p{N}][\p{L}\p{N}./+_-]*$/u;
  if (!shapePattern.test(address ? text : spelling)) return null;
  // The first run at tokenize's length, wherever it starts: `j@site.exa` anchors on `site`, not on the lone `j`.
  const anchor = /[\p{L}\p{N}]{2,}/u.exec(spelling)?.[0];
  if (anchor === undefined) return null;
  const shape = text.endsWith(".") ? text.slice(0, -1) : text;
  if (!/[./@+]/u.test(shape)) return null;
  // The lexical arm owns decimals: literalHits answers a complete decimal exactly, without longer prefixes.
  if (!/\p{L}/u.test(shape)) return null;
  return { text: (address ? addressSearchSpelling(text) : spelling).toLowerCase(), anchor: anchor.toLowerCase() };
}

/** pg_trgm-style padded trigrams: "  t", " te", "ter", …, "rm " */
function trigrams(term: string): Set<string> {
  const padded = `  ${term} `;
  const out = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  return out;
}

/**
 * Can the similarity reach the threshold at all, given the two set sizes? Exact, not a guess: `2c/(|A|+|B|)` with
 * `c ≤ min(|A|,|B|)` falls below 0.4 once `max > 4·min`, so no match is lost.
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
 * The letters that moved; {@link SearchIndex.apply} costs time only for these. An update is an `upserted` entry,
 * because a letter is indexed whole. `removed` carries ids: there is nothing left to read.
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
   * Whole address, lowercased, to the letters and sides it is on. Apart from {@link postings}, because
   * {@link tokenize} splits an address into words every address shares (`com`), which is right for searching and
   * useless for identity. Only ever looked up, never matched by prefix or similarity.
   */
  private readonly addresses = new Map<string, Map<string, AddressSides>>();
  private readonly trigramCache = new Map<string, Set<string>>();
  private readonly messages = new Map<string, EngineMessage>();
  /**
   * What each letter posted, so a removal takes exactly that back out. Reading the fields again at removal would
   * repeat the work, and would be wrong once the caller has replaced the letter. {@link add} writes it in the loop
   * that posts, so the two cannot disagree.
   */
  private readonly postedBy = new Map<string, { terms: string[]; addresses: string[] }>();

  /**
   * The one indexing loop behind both doors. Yields when a slice has run for `sliceMs`, never when that is `null`.
   * The caller reads `rows` once: every mirror write replaces the entity object, so the finished index belongs to
   * one version of the mirror even though the walk spans several.
   */
  private *fill(rows: readonly EngineMessage[], sliceMs: number | null, now: () => number): Generator<void> {
    // Words of this build only, keyed by the exact person string: a repeated sender is tokenized once here.
    const words = new Map<string, string[]>();
    let mark = now();
    for (const m of rows) {
      this.post(m, words);
      if (sliceMs !== null && now() - mark >= sliceMs) {
        yield;
        mark = now();
      }
    }
  }

  /**
   * Build in one synchronous pass, for a small corpus: tests and fixtures. A surface that is typed into takes
   * {@link SearchIndex.buildSliced}.
   */
  static build(reader: EntityReader): SearchIndex {
    return fillSync(new SearchIndex(), reader.list<EngineMessage>("message"));
  }

  /** {@link fill} with no slicing — reachable from {@link fillSync}, which is the only caller. */
  fillAll(rows: readonly EngineMessage[]): Generator<void> {
    return this.fill(rows, null, ZERO_CLOCK);
  }

  /**
   * The synchronous build if the mirror is small enough, else `null` and the caller takes
   * {@link SearchIndex.buildSliced}. Asked before a letter is indexed, so a refusal costs nothing. A demo or a
   * young mailbox indexes within a frame and should not wait.
   */
  static buildWithin(reader: EntityReader, maxMessages: number): SearchIndex | null {
    const rows = reader.list<EngineMessage>("message");
    return rows.length > maxMessages ? null : fillSync(new SearchIndex(), rows);
  }

  /**
   * The same build, handing the main thread back every {@link BUILD_SLICE_MS}, so typing never stalls. `cancelled`
   * is asked on both sides of every yield; `true` ends the walk with `null`, because the index of a mirror that was
   * wiped meanwhile must not replace the new one's.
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
      /* Only for a term the fuzzy arm can reach: `fuzzyHits` skips shorter ones by the same constant, so every term
         it reaches has a set. */
      if (term.length >= MIN_FUZZY_TERM_LEN) this.trigramCache.set(term, trigrams(term));
    }
    const existing = map.get(messageId);
    if (existing === undefined) posted.terms.push(term);
    if (existing === undefined || existing < weight) map.set(messageId, weight);
  }

  /**
   * Record that one address sat on one side of one letter. A second call for the other side keeps the first: a
   * self-CC is both. An empty address is dropped: `From` can really be blank, and all those letters would answer
   * under the empty key.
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
   * Every letter on this device involving one address, newest first. The three counts are always given, whatever
   * `direction` asks for, because the toggle shows all three. Ordered by {@link compareRanked} with equal scores,
   * which gives newest first, undated last, and a stable order; a second comparator would be a second place for
   * those rules.
   */
  messagesWith(address: string, direction: AddressDirection = "any"): AddressResult {
    const key = addressMatchKey(address);
    const byMessage = key === "" ? undefined : this.addresses.get(key);
    if (byMessage === undefined) return { items: [], counts: { any: 0, from: 0, to: 0 }, indexing: false };

    const counts: AddressCounts = { any: 0, from: 0, to: 0 };
    const rows: Array<{ hit: SearchHit; row: RankedRow }> = [];
    for (const [id, sides] of byMessage) {
      const message = this.messages.get(id);
      // Cannot happen, since `add` writes both. Skipped, because throwing here would break the answer to a
      // keystroke.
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
        row: { score: 0, dateMs: arrivalMs(message), id: message.id },
      });
    }
    rows.sort((a, b) => compareRanked(a.row, b.row));
    return { items: rows.map((r) => r.hit), counts, indexing: false };
  }

  /**
   * One letter's headers and preview, never its body: bodies would be most of the index and most of the build, and
   * the archive searches them already.
   */
  add(m: EngineMessage): void {
    this.post(m);
  }

  private post(m: EngineMessage, words?: Map<string, string[]>): void {
    this.messages.set(m.id, m);
    const posted = { terms: [] as string[], addresses: [] as string[] };
    this.postedBy.set(m.id, posted);
    for (const t of tokenize(m.subject)) this.index(t, m.id, FIELD_WEIGHT.subject, posted);
    // `?? []` for the recipients only: a row an older build stored may lack `to` and `cc`, `from` was always there.
    const person = (who: EmailAddress, side: "from" | "to"): void => {
      const key = personWords(who);
      let terms = words?.get(key);
      if (terms === undefined) {
        terms = tokenize(key);
        // A bounded cache: past 512 keys stored, hits still read, further misses tokenize as before.
        if (words !== undefined && words.size < 512) words.set(key, terms);
      }
      for (const t of terms) this.index(t, m.id, FIELD_WEIGHT.from, posted);
      this.indexAddress(who.address, m.id, side, posted);
    };
    person(m.from, "from");
    for (const who of m.to ?? []) person(who, "to");
    for (const who of m.cc ?? []) person(who, "to");
    // The preview is at most 200 characters (`bodySnippet()` in core). A word past that cut is a question for the
    // archive.
    for (const t of tokenize(m.snippet)) this.index(t, m.id, FIELD_WEIGHT.text, posted);
  }

  /**
   * Bring the index up to a set of changed letters. An upsert removes before it adds: the other way round would
   * take the new postings straight back out.
   */
  apply(delta: SearchDelta): void {
    for (const id of delta.removed) this.remove(id);
    for (const m of delta.upserted) {
      this.remove(m.id);
      this.add(m);
    }
  }

  /**
   * Take back everything one letter posted. A term without postings goes whole, or empty maps would pile up and be
   * walked on every keystroke.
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
   * Bring the index up to the mirror, or answer `null` when more than `maxChanges` letters moved: build anew then.
   * A change is found by identity, because every mirror write replaces the entity object; hooking each writer would
   * silently miss the next one.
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
    /* How many removals there are, without another walk: held + added - seen. Zero is the common case, and the walk
       below is skipped. */
    const removed: string[] = [];
    if (this.messages.size + added !== seen.size) {
      for (const id of this.messages.keys()) if (!seen.has(id)) removed.push(id);
    }
    if (upserted.length + removed.length > maxChanges) return null;
    this.apply({ upserted, removed });
    return upserted.length + removed.length;
  }

  /**
   * One word's literal hits: the exact term, or the start of one, which is what answers while a person is still
   * typing. `stopword`: the term itself counts only in subject or sender, where the server finds it too; its text
   * index never holds one.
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
    // A complete decimal is a finished number: `3.14` is its own term, and `3.141` is another number, not a prefix.
    if (/^\d+\.\d+$/u.test(q)) return hits;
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

  /** A typed compound is checked in the source field after a lookup by its first indexable run. */
  private compoundHits(prefix: NonNullable<ReturnType<typeof compoundPrefixOf>>): Map<string, { score: number; match: SearchMatch }> {
    const hits = new Map<string, { score: number; match: SearchMatch }>();
    const literal = prefix.text.replace(/[.+]/g, "\\$&");
    // A typed leading slash is its own boundary: `/docs/set` starts mid-word in `team/docs/Setup`.
    const edge = prefix.text.startsWith("/") ? "" : "(^|[^\\p{L}\\p{N}])";
    const address = prefix.text.includes("@");
    const spelling = address ? (value: string) => addressMatchKey(addressSearchSpelling(value)) : searchSpelling;
    const pattern = address
      ? new RegExp(`(^|[^\\p{L}\\p{N}\\p{M}])${literal}(?!\\p{M})`, "u")
      : new RegExp(`${edge}(${literal})`, "iu");
    for (const id of this.literalHits(prefix.anchor).keys()) {
      const m = this.messages.get(id)!;
      // Subject first: when it carries the compound, the recipient strings are never built.
      if (pattern.test(spelling(m.subject))) {
        hits.set(id, { score: FIELD_WEIGHT.subject * 0.7, match: { token: prefix.text, term: prefix.text, fuzzy: false } });
        continue;
      }
      const people = [m.from, ...(m.to ?? []), ...(m.cc ?? [])].map(personWords).join(" ");
      for (const [value, weight] of [[people, FIELD_WEIGHT.from], [m.snippet, FIELD_WEIGHT.text]] as const) {
        if (!pattern.test(spelling(value))) continue;
        hits.set(id, { score: weight * 0.7, match: { token: prefix.text, term: prefix.text, fuzzy: false } });
        break;
      }
    }
    return hits;
  }

  /**
   * One word's hits with typo tolerance: the literal arms and the trigram arm. Two length floors: the typed word
   * must be long enough to guess about, and so must the indexed term, or `invoce` would match every `in`. Both live
   * in `@trafficflow/core/search-rank`, shared with the server.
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
   * The letters that excluded words leave out, `null` when none is excluded: a letter with the word, a longer word
   * starting with it, or a start of it of four letters or more (`thank` for `thanks`), since the stores stem. A
   * letter in doubt is left out.
   */
  private holding(excluded: readonly string[]): ((id: string) => boolean) | null {
    const addresses = new Set<string>();
    const words = excluded.flatMap((t) => {
      const address = t.includes("@") ? compoundPrefixOf(t) : null;
      if (address === null) return searchSpelling(t).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      for (const id of this.compoundHits(address).keys()) addresses.add(id);
      return [];
    });
    if (words.length === 0) return addresses.size === 0 ? null : (id) => addresses.has(id);
    const holds = (term: string): boolean => words.some((w) => term.startsWith(w) || (term.length >= HELD_START_MIN && w.startsWith(term)));
    return (id) => addresses.has(id) || (this.postedBy.get(id)?.terms.some(holds) ?? true);
  }

  /** Score → hit, phrase bonus applied, ordered by {@link compareRanked}, then cut to `limit`. */
  private rank(
    candidates: Map<string, { score: number; matches: SearchMatch[] }>,
    phrase: string | null,
    limit: number,
  ): SearchHit[] {
    const rows: Array<{ hit: SearchHit; row: RankedRow }> = [];
    const bounded = limit === DEFAULT_SEARCH_LIMIT && candidates.size > limit;
    for (const [id, acc] of candidates) {
      const message = this.messages.get(id)!;
      let score = acc.score;
      if (phrase !== null) {
        if (phraseField(message.subject).includes(phrase)) score += PHRASE_BONUS.subject;
        else if (phraseField(`${message.from.name ?? ""} ${message.from.address}`).includes(phrase)) {
          score += PHRASE_BONUS.from;
        }
      }
      const row = { score, dateMs: arrivalMs(message), id };
      // Keep a sorted first page. A custom order needs every candidate and passes the whole index size.
      if (bounded) {
        if (rows.length === limit) {
          if (compareRanked(row, rows[limit - 1]!.row) >= 0) continue;
          rows.pop();
        }
        let lo = 0;
        let hi = rows.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (compareRanked(row, rows[mid]!.row) < 0) hi = mid;
          else lo = mid + 1;
        }
        rows.splice(lo, 0, { row, hit: { message, score, matches: acc.matches } });
      } else {
        rows.push({ row, hit: { message, score, matches: acc.matches } });
      }
    }
    if (!bounded) rows.sort((a, b) => compareRanked(a.row, b.row));
    return rows.slice(0, limit).map((r) => r.hit);
  }

  /**
   * A query without a single whole word (`x`, `#4`) still names something, so it is matched as typed over subject,
   * sender and every recipient. This walks every letter, which only such a query may do.
   *
   * A few strings per letter; `search-budget.test.ts` holds the time on a synthetic index of twenty thousand rows
   * (spelled out, because the publish gate reads a bare count beside "messages" as somebody's mail). `tier` is
   * `exact`: the typed characters are there, in order.
   */
  private verbatim(query: string, limit: number, leftOut: ((id: string) => boolean) | null): LocalSearchResult {
    const spelling = query.includes("@") ? addressMatchKey : (value: string) => searchSpelling(value).toLowerCase();
    const needle = spelling(query.trim());
    if (needle === "") {
      return { items: [], similar: [], tier: "exact", facets: emptyFacets(), coverage: this.coverage(), indexing: false };
    }
    const match: SearchMatch = { token: needle, term: needle, fuzzy: false };
    /**
     * Dates are parsed once per letter, before the sort: parsing inside the comparator would run again on both
     * sides of every comparison, which is fine for a handful of hits and too slow when one common character
     * matches the whole mirror. Same comparator, {@link compareRanked}, and {@link rank} parses the same way.
     * No phrase bonus, there are no words to stand together.
     */
    const rows: RankedRow[] = [];
    // One predicate for every person on a letter: same words, same case folding as the index posted.
    const holdsNeedle = (person: EmailAddress): boolean =>
      spelling(personWords(person)).includes(needle);
    for (const [id, m] of this.messages) {
      // Subject first, so a letter that matches more than one field scores as the strongest one.
      const weight = spelling(m.subject).includes(needle)
        ? FIELD_WEIGHT.subject
        : holdsNeedle(m.from) || m.to?.some(holdsNeedle) || m.cc?.some(holdsNeedle)
          ? FIELD_WEIGHT.from
          : 0;
      if (weight === 0 || leftOut?.(id) === true) continue;
      rows.push({ score: weight, dateMs: arrivalMs(m), id });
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
   * The answer in tiers: exact and prefix matches, and only when there are none the similar ones under their own
   * heading. The fuzzy arm compares every indexed term and is the dear part of a search, so a query with an answer
   * never runs it.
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
        // A token wrapped in one pair of quotes asks for its inside: the quotes only mark a path.
        const prefix = compoundPrefixOf(/^"([^"]*)"$/.exec(term)?.[1] ?? term);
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
    const limit = opts.limit ?? DEFAULT_SEARCH_LIMIT;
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

    // `exact` is empty here under today's floor. The subtraction does not rely on that, so a letter is never listed
    // twice.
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

/** Run {@link SearchIndex.fill} to its end without yielding, for both synchronous doors. */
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

/**
 * A field as " token token token ", padded so that a plain `includes` tests a sequence of whole words: " glaze
 * evening " is not found in "unglazed evenings".
 */
function phraseField(text: string): string {
  return ` ${(searchSpelling(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ")} `;
}

/**
 * The answer while there is no index yet. It says so, because an empty list alone reads as "nothing on this
 * device", a claim about somebody's mailbox.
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
  // Null-prototype record: a folder leaf like `constructor` or `toString`
  // must read as absent on the first count, not as a prototype function.
  return {
    folder: Object.create(null),
    sender: [],
    hasAttachment: { true: 0, false: 0 },
    unread: { true: 0, false: 0 },
  };
}

function facetsOf(items: SearchHit[]): SearchFacets {
  const facets = emptyFacets();
  const senders = new Map<string, { address: string; name: string | null; count: number }>();
  for (const { message: m } of items) {
    // Facet keys are view ids where a view exists, and otherwise the folder's
    // LEAF — never the raw path. Views render these keys directly, so a raw
    // path here would put a namespaced string straight on screen for any
    // folder this client has no view for.
    // Own properties only: a folder named `constructor` would otherwise
    // resolve the view through the prototype and take the function as its name.
    const view = Object.prototype.hasOwnProperty.call(VIEW_OF_FOLDER, m.folder)
      ? VIEW_OF_FOLDER[m.folder]
      : folderLeaf(m.folder);
    facets.folder[view] = (facets.folder[view] ?? 0) + 1;
    // The facet keys by the filter's own equality, so both case spellings of one address count together.
    const key = addressMatchKey(m.from.address);
    const s = senders.get(key) ?? { address: m.from.address, name: m.from.name, count: 0 };
    s.count++;
    senders.set(key, s);
    facets.hasAttachment[m.hasAttachments ? "true" : "false"]++;
    facets.unread[m.unread ? "true" : "false"]++;
  }
  facets.sender = [...senders.values()].sort((a, b) => b.count - a.count);
  return facets;
}
