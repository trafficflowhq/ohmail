import { sql, type SQL } from "drizzle-orm";
import { exactAsked, positiveText, showSimilar, substringOpen, type SearchTier } from "@trafficflow/core/search-rank";
import { searchIndexBuilt, searchIndexProgress } from "@trafficflow/core/mail";
import { HELD_FOLDERS } from "@trafficflow/core/destinations";
import { cleanDisplayName } from "@trafficflow/core/mailbox-address";
import { messageSearch, messages, passDone, poolKeyOf, readFlightOf, type AccountRelations } from "@trafficflow/db";
import type { ServiceContext, Db } from "./context.js";
import { boolLiteral, dialect, orSidesOf, pgOnly, queryOperandsOf, partSidesOf, type Dialect, type SearchArm } from "@trafficflow/db/dialect";
import { materializeMessages, materializePage, type MaterializedRow, type MaterializeSource } from "./dto/materialize.js";
import { clampLimit } from "./pagination.js";
import type {
  AddressSearchResult,
  Assert,
  Complete,
  Facets,
  MessageDTO,
  SearchConversation,
  SearchItem,
  SearchPlacesResult,
  SearchSender,
  SearchResult,
  AddressSearchDirection as WireAddressSearchDirection,
} from "@ohmail/wire";
import { ServiceError } from "./errors.js";
import { senderDirectory } from "./search-senders.js";
import { storeProbe } from "./store-probe.js";
import { afterSettings, afterSettingsRead } from "./settings-first.js";
import { importOpen, storeStillImporting, truthy } from "./search-coverage.js";
import { instantRefusal, readInstant } from "./instant.js";
import type { SearchSize } from "./search-timing.js";
import type { SearchSupersede } from "./context.js";
import { searchGateOf, SearchBusyError, type SearchAsk } from "./search-gate.js";

/**
 * SEARCH OVER THE STORE'S SEARCH DOCUMENT (mail 0125), fused from index-shaped ARMS — each its own
 * id set on its own index, never an OR across a join. EXACT tier: `head` (subject, people, file
 * names — ranked), `text` (the body — newest first) and `substring` (`axa` in `myAXA`), each cut at
 * its TOP-K, fused by reciprocal rank, paged AFTER fusion by a `(score, date, id)` cursor. The
 * SIMILAR tier (typo guesses) runs only when the exact tier is empty. The first page carries no
 * count; `total` and facets are {@link SearchService.summary}. Rows without a document yet are
 * read through the pre-0125 columns until the account's backfill marker is written.
 */

/** pg_trgm word-similarity floor for the typo tier (Postgres default is 0.3). */
const FUZZY_THRESHOLD = 0.3;
/** The RRF constant: an arm's row at position `r` contributes `RRF_SCALE / (RRF_K + r)`. */
const RRF_K = 60;
/** Integer scores, so a page cursor compares exactly on every store. */
const RRF_SCALE = 1_000_000_000;
/** The page ceiling for search — each arm reads {@link SEARCH_ARM_FACTOR} pages' worth. */
const SEARCH_PAGE_MAX = 50;
/**
 * Each arm's cut, in pages: RRF fuses the top `factor × page` of every arm, never a whole id set.
 * Four, the floor: a recency arm's walk and the typo tier's similarity checks are proportional to it.
 * Paired against eight on the desktop's own store, the typo page went 95 to 59 ms p95.
 */
const SEARCH_ARM_FACTOR = 4;
/**
 * A RANKED arm ranks only its newest `window × page` candidates: ranking every match of a broad
 * word costs one rank per match, where the newest window is read off the History index in order
 * and costs the window. A narrow word has fewer matches than the window, so its ranking is exact.
 */
const SEARCH_RANK_WINDOW_FACTOR = 40;
/** Below this size, the planner's direct ranked read does less work than building a match set. */
const SEARCH_ORDERED_RANK_MIN_DOCS = 100_000;
/**
 * A BOUNDED arm walks at most this many cuts' worth of the newest messages. The planner prices a
 * part's tsquery (`word:*` and its stems) at a per-term floor, never by its matches: a rare part
 * was planned as a walk of the whole mailbox asking every body (131 ms in the budget file, for no
 * match), a common one as a read of every match. So the walk has a bound, and the GIN is the
 * fallback for a part too rare to fill it.
 */
const SEARCH_PART_WALK_FACTOR = 6;
/**
 * A BOUNDED arm first asks the newest page-cut of mail (K messages) and walks the full bound only
 * when at least K / {@link SEARCH_PART_WALK_FACTOR} of them match: a sparser part could not fill
 * its cut inside the walk, so it is read off the GIN at once. A part in one message of 200 was
 * walked 1,200 documents deep for six hits (11.7 ms of a 30 ms page at 74k), then read anyway.
 */
const SEARCH_PART_PROBE_SHARE = SEARCH_PART_WALK_FACTOR;
/**
 * On the desktop's own store an arm reads its matches off its index only while it has at most this
 * many cuts' worth (counted off the search document alone); past that it walks the newest
 * {@link SEARCH_PART_WALK_FACTOR} cuts of mail. Each match read that way costs a lookup of its
 * message, and in-process PGlite plans a few thousand as a scan of the whole mailbox (0.1-0.6 s).
 */
const LOCAL_ARM_READ_FACTOR = 4;
/**
 * The typo arm walks at most this many cuts of the newest mail, asking each document the cheap
 * necessary condition (`typoPrefilter`) before the similarity: ~7-10 µs a 75-character document
 * for the similarity, ~3-4 for the condition and the lookup, so 8 000 at most (~35 ms at 74k).
 */
const SEARCH_TYPO_WALK_FACTOR = 40;
/** A small trigram match set can skip the density probe past an upper date cutoff. */
const SEARCH_DATED_TYPO_INDEX_CUTS = 10;
/** Date-filtered walks fetch each message to compare its displayed date. */
const SEARCH_DATED_TYPO_WALK_FACTOR = 10;
/**
 * A BOUNDED arm held to an excluded word walks on past its bound, to this many cuts of the newest
 * mail, when its words are dense there and the exclusion leaves too few: reading their matches off
 * the GINs reads every match (two common words and a common exclusion: 67k matches, 265 ms at 74k),
 * the walk ~6 µs a letter (8 000 at most, ~45 ms).
 */
const SEARCH_EXCLUSION_WALK_FACTOR = 40;
/**
 * On the account-keyed word index a bounded arm walks at most this many cuts of the newest mail
 * before it reads its matches as a set: a walked letter costs about 5 µs for its body vector.
 */
const SEARCH_WALK_NEED_CUTS = 15;
/**
 * A keyed bounded arm first asks this many of the newest letters. Where its words are as sparse
 * there as a walk would refuse, each term's matches are read off the word index, at most a page and
 * one each, and a set that small is the arm, read as the arm reads its set, no walk. A cold walk read
 * about two blocks a letter: a rare word's seven rows cost over 600 blocks, now about 150.
 */
const SEARCH_FIRST_LETTERS = 20;
/** A word set of fewer than this many cuts is dated one lookup a member; a larger one is walked against History. */
const SEARCH_SET_DATED_CUTS = 4;
/**
 * A set's History walk stops after this many letters a member, then dates every member instead: a
 * walked letter is a fraction of a microsecond off the index, a member's lookup a few.
 */
const SEARCH_SET_WALK_FACTOR = 20;
/**
 * No set walk ({@link SearchService.setRead}) reads more than this many letters a member: 140 letters are a block of the
 * History index, and a dated member reads a block or more cold (its id's index leaf, and its row where the members are
 * spread: about 1.7). Warm a member's lookup costs about 30 walked letters.
 */
const SEARCH_SET_READ_WALK_FACTOR = 140;
/** A set walk reads at most this many times the letters its estimate assumed, then dates the members it has not met. */
const SEARCH_SET_WALK_MARGIN = 2;
/**
 * A set is walked only where a window inside the walk's range saw members at a rate that puts what the walk is asked
 * within this many letters a member of the set, the lookups it saves: cold such a walk reads under half the blocks of
 * dating the set, warm at most about twice its lookups. A rate read in one window and carried past a
 * long stretch no window saw had walked 144,000 letters for 22 members and then dated 1,493 on 240,000 letters.
 */
const SEARCH_SET_RATE_FACTOR = 60;
/**
 * A set read walks History whole newest first, until it meets what it is asked, where the account's letters, as the
 * catalog's statistics estimate them ({@link docsOf}), are at most this many a member: History whole then reads under
 * half the blocks of dating the set cold. On 74,000 letters a set of 1,500 dated where no window placed it had read
 * 1.6 to 1.8 times the base's blocks, whose plan walks History whole there; on 240,000 the base dates it too.
 */
const SEARCH_SET_WHOLE_FACTOR = 60;
/**
 * A set read asks this many cuts of the letters just past its newest window, and as many of the letters just before its
 * oldest window: the next ones' rate is the rate a newest-first walk is estimated at (the newest letters may be a recent
 * burst), and the oldest letters' with them an oldest-first walk's. Twenty of the newest 1,200 letters, two in the 2,400
 * after them and the rest past 200,000 had been walked 144,000 letters newest first; five of the oldest 200 and the
 * rest within the newest 10,000 had been walked 120,000 oldest first.
 */
const SEARCH_SET_NEXT_CUTS = 12;
/**
 * The part arm's set over the head ({@link Branch.head}) walks within this many letters a member: its words
 * typed whole, the head arm reads and dates the same letters in the same statement, so dating them reads few
 * blocks cold and the walk's warm cost is what is left to weigh (a walked letter about a 60th of a lookup).
 * Walked 190,000 letters for 1,200 of a subject word's 1,529 spread members, a page cost 7 ms over the base.
 */
const SEARCH_SET_HEAD_WALK_FACTOR = 40;
/** How many senders the sender facet returns. */
const SENDER_FACET_LIMIT = 10;
/**
 * THE SERVER'S COUNTS READ AT MOST THIS MANY DOCUMENTS A BRANCH. Up to it the count and the facets
 * are exact; past it the count is "at least" and the facets are the page's candidates'. A broad
 * word's whole set was read for its count: about a million buffers, 4-7 s cold.
 */
const SUMMARY_EXACT_CAP = 2_000;
/** The exact count's own time box, transaction-local; past it the summary answers as past the cap. */
const SUMMARY_EXACT_TIMEOUT_MS = 1_500;
/**
 * A PAGE'S TIME LIMIT ON A POOLED STORE, and the estimate's: every statement of the part is held to it,
 * transaction-local, set by the session's own settings statement (no round trip of its own). Past it the part answers
 * what it knows and says so (`partial`), its connection back at once, never a fault: a search held a connection for
 * 22 s on 21 Dec and the pool's other routes were refused. Pages measured 13-200 ms on the budget's 74k mailbox.
 */
const SEARCH_PAGE_TIMEOUT_MS = 2_500;
/** The typo tier's own limit where it is a statement of its own: an exact miss never becomes a long scan. */
const SEARCH_SIMILAR_TIMEOUT_MS = 1_000;
/** The most letters a file name's attachments are read for: a name shared by more is a word, read by the other arms too. */
const FILES_READ_MAX = 2_000;
/** The id of a cursor that asks page one again ({@link SearchService.againCursor}): after every letter's id. */
const AGAIN_ID = "ffffffff-ffff-ffff-ffff-ffffffffffff";
/** The account-wide Place inventory is a single menu and one response. */
const SEARCH_PLACES_MAX = 1_000;
/** The address view counts exactly up to this many letters, then says "at least". */
const ADDRESS_EXACT_CAP = 10_000;
/**
 * NEWEST FIRST walks at most this many of the newest letters after its cursor, each asked once,
 * before it reads the query's matches as one set of at most {@link SUMMARY_EXACT_CAP}
 * ({@link SearchService.newestPage}).
 */
const NEWEST_WALK = 2_000;
/**
 * Under a filter a branch reads at most this many of its documents to find the
 * {@link SUMMARY_EXACT_CAP} the filter keeps: a filter that keeps fewer is counted exactly up to here.
 */
const FILTERED_SCAN = 20_000;
/**
 * A SEARCH WITH NO WORDS reads a person's letters off their own index while they are at most this
 * many, whatever else is asked: what one walk would ask ({@link SearchService.filterRows}). Each person
 * is counted to one past it.
 */
const PERSON_FEW = FILTERED_SCAN;
/**
 * UNDER A FOLDER an arm whose words have at most this many cuts of matches (counted off the index, at most one more)
 * reads them there, each asked its folder by key, and walks nothing: in a folder of one letter in 100 a walk reads
 * 100 letters for each it keeps. An arm with more walks the folder's letters, which every arm of the page reads
 * from one walk of History ({@link SearchService.folderStream}), and reads its index only where that walk fell
 * short: read off the index, a common word's 200,000 matches had cost two lookups each, 0.7-2.8 s on 240,000 letters.
 */
const FOLDER_INDEX_CUTS = 10;
/**
 * The page's walk of History under a folder reads at most this many cuts of letters (48,000 for a page of 50): a
 * common word in a folder of one letter in 100 fills its cut within about 25,000. Past it the walk's arms read as
 * where their bound was full, so a folder of few letters is never looked for through the whole mailbox.
 */
const FOLDER_HISTORY_CUTS = 240;
/** A small folder can be dated directly before reading any search documents. */
const SPARSE_FOLDER_LIMIT = 4_000;
const DENSE_FOLDER_HINT_MS = 5 * 60_000;

export interface SearchFilters {
  folder?: string;            // a Destination (folder_state.desiredFolder, else native/INBOX)
  sender?: string;            // exact from_address (case-insensitive) — a facet click
  to?: string;                // an exact To or Cc address, case-folded (mail 0154's keys)
  party?: string;             // an exact address on either side: From, To or Cc
  unread?: boolean;
  hasAttachments?: boolean;
  dateFrom?: string;          // ISO — inclusive lower bound on date
  dateTo?: string;            // ISO — inclusive upper bound on date
  /** One mailbox's letters: a folder's own field names its folder in its mailbox. Not a route's filter. */
  mailboxId?: string;
}

/**
 * THE ORDERS A CALLER MAY ASK FOR — a CLOSED set, and unknown values are refused at the route
 * rather than coerced to the default. Answering a different question than the one asked is how
 * a sorted list stops being trustworthy without anybody being able to see that it has.
 *
 * `relevance` is the default and IS the fused RRF ranking below, untouched. The other four are
 * a different query SHAPE, not a different `order by` on the same one — see {@link
 * SearchService.orderedArm} for why that distinction is the whole of this feature.
 */
export const SEARCH_SORTS = ["relevance", "date_desc", "date_asc", "mailbox", "sender"] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

/** Narrow an untrusted string to a {@link SearchSort}. Every route that accepts one uses this. */
export function isSearchSort(v: unknown): v is SearchSort {
  return typeof v === "string" && (SEARCH_SORTS as readonly string[]).includes(v);
}

/**
 * THE LONGEST SEARCH TERM THIS SERVICE ACCEPTS. `q` had no bound and reaches three predicates
 * whose cost is superlinear in its length, paid ONCE PER CANDIDATE ROW: `websearch_to_tsquery`
 * parses it; `word_similarity(q, …)` is O(len(q) × len(column)) per row over the whole table; the
 * offline degrade is `ilike '%' || q || '%'`. One authenticated GET with a large `q` buys
 * arbitrary CPU on a shared database. 200 characters — longer than any phrase a person types (a
 * subject line is ~78 by RFC convention), far shorter than anything whose trigram cost is
 * interesting. Over the limit is a 400, not a truncation and not an empty page: truncating
 * answers a different question silently; an empty page reads as "no mail matches".
 */
export const SEARCH_QUERY_MAX_CHARS = 200;

/**
 * THE FACET FILTERS ARE DELIBERATELY UNBOUNDED. `folder` and `sender` briefly had a 512-character
 * ceiling, removed for the failure a bound can have: IT REFUSED A FACET THIS SERVICE ITSELF
 * EMITTED. `from_address` is `text` from whatever `From:` was delivered, so `facets()` can return
 * a sender longer than any ceiling — rendered clickable, and clicking answered 400. These
 * predicates need no bound: both are EQUALITY comparisons, one length check per row — unlike `q`,
 * whose trigram and `ILIKE` predicates ARE proportional (`SEARCH_QUERY_MAX_CHARS` is where the
 * ceiling belongs). The remaining bound is the host's request-line limit — they arrive in a URL,
 * so `JSON_BODY_MAX_BYTES` (a BODY ceiling) is not it.
 */

/**
 * WHAT ONE ANSWER CARRIES. `both` (the default) is the page, the `total` and the facets; `page` is
 * the first page alone, so a search answers at index speed — `total` is then the fused candidates'
 * count, exact only when `totalExact`; `estimate` is the count and facets over those candidates
 * with no rows, exact when `totalExact`; `summary` is the count and facets over the match set,
 * asked only when the estimate was not exact. On the server a summary is exact up to
 * {@link SUMMARY_EXACT_CAP} matches; past it `total` is a lower bound and the facets are the
 * candidates' (`totalExact` false).
 */
export const SEARCH_PARTS = ["both", "page", "summary", "estimate", "senders"] as const;
export type SearchParts = (typeof SEARCH_PARTS)[number];

/** Narrow an untrusted string to a {@link SearchParts}. */
export function isSearchParts(v: unknown): v is SearchParts {
  return typeof v === "string" && (SEARCH_PARTS as readonly string[]).includes(v);
}

/**
 * HOW AN ANSWER GROUPS ITS ROWS. `conversation`: one row per conversation (core's `searchConversationKey`: its
 * thread, a letter held at the gate alone), the matching letter that stands for it — relevance's best-scoring member,
 * a date order's first member in that order — and every count in conversations. Absent: one row per letter, the
 * answer an older client always had. A door ignores a value it does not know, as an older server ignores the field.
 */
export const SEARCH_GROUPS = ["conversation"] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];

/** Narrow an untrusted string to a {@link SearchGroup}. */
export function isSearchGroup(v: unknown): v is SearchGroup {
  return typeof v === "string" && (SEARCH_GROUPS as readonly string[]).includes(v);
}

/** Core's `conversationKey` in SQL, the same text on every store: the thread, or `msg:` and the letter's id. */
export function conversationKeySql(d: Dialect, thread: SQL, id: SQL): SQL {
  return sql`coalesce(${d.castText(thread)}, 'msg:' || ${d.castText(id)})`;
}

/** A letter in `folder` is held at the gate (core's `isHeldFolder`). */
function heldSql(folder: SQL): SQL {
  return sql`${folder} in (${sql.join(HELD_FOLDERS.map((f) => sql`${f}`), sql`, `)})`;
}

/** Core's `searchConversationKey` in SQL: {@link conversationKeySql}, a letter held at the gate alone. */
export function searchConversationKeySql(d: Dialect, thread: SQL, id: SQL, folder: SQL): SQL {
  return sql`(case when ${heldSql(folder)} then 'msg:' || ${d.castText(id)} else ${conversationKeySql(d, thread, id)} end)`;
}

/**
 * A grouped date-order page reads this many pages' worth of letters in its one read and shows the first page of them
 * the fold keeps: a conversation's later members take places of the read, not a second read. Read again for a page,
 * the order's walk cost two to four times the read (measured on the budget's mailbox).
 */
const GROUPED_READ_FACTOR = 2;
/**
 * A grouped relevance page's arms keep this many times their cut: one conversation of many strong matches would
 * otherwise fill the fused set and leave few conversations to page through.
 */
const GROUPED_ARM_WIDEN = 2;
/**
 * The fold reads at most this many entries of a letter's thread off the thread index (which holds no date, so it
 * reads them in no order) and asks those before it in the order whether they match: a thread of thousands costs this
 * many reads, and only the first letter of each conversation a page reads is asked. Past it a conversation may stand
 * twice; the client's own fold draws it once.
 */
const FOLD_MEMBER_CAP = 200;

export interface SearchOptions {
  q: string;
  filters?: SearchFilters;
  limit?: number;
  /** Absent means `relevance` — the fused ranking, byte-identical to passing it explicitly. */
  sort?: SearchSort;
  /** Absent means `both`. */
  parts?: SearchParts;
  /** The `nextCursor` of the previous page, for the same `q`, filters and sort. */
  cursor?: string;
  /** Absent: one row per letter. See {@link SEARCH_GROUPS}. */
  group?: SearchGroup;
}

/** The text search's answer, its facets, and the address arm's answer: declared with the wire's vocabulary. */

/** A part's reading of {@link SearchResult.importing}, taken in the part's own session. */
interface Coverage { importing?: true }

/** One tier's page rows as their DTOs, the cursor after them, and whether an arm was cut. */
interface TierRows {
  items: SearchItem[]; next: Omit<RelevanceCursor, "t"> | Omit<OrderedCursor, "t"> | null;
  cut: boolean; candidates: number;
  /** Grouped: the conversations among the candidates. */
  conversations?: number;
}

/** One page, before the summary is joined to it. */
interface SearchPage {
  items: SearchItem[];
  tier: SearchTier;
  nextCursor: string | null;
  bounded: boolean;
  /** The fused candidates' count — the whole match set when no arm was cut. */
  candidates: number;
  /** Grouped: the conversations among the candidates. */
  conversations?: number;
  cut: boolean;
  importing?: true;
  /** The typo tier ran out of its own time after an empty exact tier: the answer is the exact tier's, said so. */
  partial?: "time";
}

/** The counts over the match set: exact unless `exact` is false (past the cap, a lower bound). */
interface SearchSummary {
  total: number;
  /** Grouped: the conversations among the same letters, as exactly. */
  conversations?: number;
  /** `null` past the cap when the candidates' facets were not asked ({@link SearchService.summary}). */
  facets: Facets | null;
  tier: SearchTier;
  exact: boolean;
  indexed?: { done: number; total: number };
  importing?: true;
}

/** The counts over the fused candidates: the whole match set exactly when no arm was cut. */
type SearchEstimate = SearchSummary & { facets: Facets };

/**
 * THE ADDRESS ARM — one address, an EQUALITY, in a direction. Not a filter on `search`, which
 * requires a `q` — an address query has no words. `from` is `lower(from_address) = $1`, an INDEX
 * SCAN of `messages_account_from_addr_idx`; `to` is To and Cc through the account-keyed recipients'
 * key (mail 0208's column and its GIN; the device store: its trigger-kept side table); `any` is the two as a UNION
 * of index-served branches, never an OR in one predicate (an OR loses both indexes).
 */
export const ADDRESS_DIRECTIONS = ["any", "from", "to"] as const satisfies readonly WireAddressSearchDirection[];
type _AddressDirectionsComplete = Assert<Complete<WireAddressSearchDirection, typeof ADDRESS_DIRECTIONS>>;
export type AddressSearchDirection = (typeof ADDRESS_DIRECTIONS)[number];

/**
 * THE DIRECTIONS THIS SERVICE CAN SERVE FROM AN INDEX — all three since mail 0154. Kept as a
 * closed list with its refusal (`search_direction_unsupported`), so a direction added to the
 * vocabulary is refused until an index serves it.
 */
export const ADDRESS_DIRECTIONS_SERVED: readonly AddressSearchDirection[] = ["any", "from", "to"];

/** Narrow an untrusted string to a direction. Every door that accepts one uses this. */
export function isAddressSearchDirection(v: unknown): v is AddressSearchDirection {
  return typeof v === "string" && (ADDRESS_DIRECTIONS as readonly string[]).includes(v);
}

export interface AddressSearchOptions {
  /** The address, matched by `lower()` equality. Never a substring and never tokenized. */
  address: string;
  /** Which side of the message. Only the members of {@link ADDRESS_DIRECTIONS_SERVED} are answered. */
  direction: AddressSearchDirection;
  limit?: number;
}

/** The empty facets — a blank query, or a query nothing matches. */
function emptyFacets(): Facets {
  return {
    folder: {}, sender: [],
    unread: { true: 0, false: 0 },
    hasAttachments: { true: 0, false: 0 },
    date: { today: 0, last7: 0, last30: 0, older: 0 },
  };
}

/** Normalize the driver-specific `execute` shape: postgres-js returns an array,
 *  PGlite returns `{ rows }`. Keep every read below driver-agnostic. */
function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return ((result as { rows?: T[] }).rows ?? []) as T[];
}

/**
 * Accounts whose backfill marker this handle has READ as written: the marker is written once and
 * never cleared (`coalesce` on its only writer), so a written marker is remembered and the session
 * statement then carries no parameter — one round trip through the pooler instead of two.
 */
const markerWritten = new WeakMap<object, Set<string>>();
const MARKER_MEMO_MAX = 10_000;
/** The backfill's progress as this handle last read it, per account: a count reads it again after this. */
const progressRead = new WeakMap<object, Map<string, { at: number; p: { done: number; total: number } }>>();
const INDEX_PROGRESS_FRESH_MS = 30_000;
/** Recent folder inventories and page probes keep dense folders on the direct plan. */
const denseFolderHints = new WeakMap<object, Map<string, number>>();

function folderHintKey(account: string, folder: string): string {
  return JSON.stringify([account, folder]);
}

function rememberFolderSize(ctx: ServiceContext, folder: string, dense: boolean): void {
  const handle = poolKeyOf(ctx.db);
  const key = folderHintKey(ctx.accountId, folder);
  const hints = denseFolderHints.get(handle) ?? new Map<string, number>();
  hints.delete(key);
  if (dense) hints.set(key, performance.now() + DENSE_FOLDER_HINT_MS);
  if (hints.size > SEARCH_PLACES_MAX) hints.delete(hints.keys().next().value!);
  denseFolderHints.set(handle, hints);
}

// pg_trgm and the word index are properties of the physical database, not the request: asked once
// per handle, and a "no" to either asked again after a while (`storeProbe`), so a later install is seen.
const trgmProbe = storeProbe();
/**
 * What the probe read, and each account's search documents as the catalog's statistics estimate
 * them (kept in memory only). `oldColumns`: do the columns the search read before the search
 * document (`message_bodies.body_tsv`, with `messages.subject_tsv`) still stand on this store?
 * Mail 0200 drops them where no letter is found by them alone, so a store made from empty has
 * none, and an arm that names them fails there.
 */
interface IndexFacts { readonly trigram: boolean; readonly words: boolean; readonly oldColumns: boolean; readonly docs: ReadonlyMap<string, number> }
const indexFacts = new WeakMap<object, IndexFacts>();
const NO_INDEXES: IndexFacts = { trigram: false, words: false, oldColumns: false, docs: new Map() };
/** From this many search documents a mailbox is `large` in `search_timing`. */
const SEARCH_LARGE_DOCS = 50_000;
function storeIndexes(db: Db): Promise<IndexFacts> {
  // ASKED ONLY OF A STORE THAT COULD ANSWER. `to_regprocedure` is a server function, so composing
  // this for the device store would not return `false` — it would fail to parse, during a search.
  // The seam puts this probe in the caller by contract, because one dialect runs against a
  // database that HAS the extension and one that does not; the device is neither, and its answer
  // is a fact about the store.
  if (dialect(db).name !== "pg") return Promise.resolve(NO_INDEXES);
  const key = poolKeyOf(db);
  return trgmProbe(key, () =>
    /* A DECLARED POSTGRES-ONLY ARM, and it is unreachable elsewhere: the guard above answers no
       for any store that is not the server, so this statement is never composed there.
       It stays in the caller by the seam's own contract — the fuzzy member IS the trigram arm,
       and whether THIS deployment has the extension is a fact about the deployment, not about
       the dialect, which is why the seam takes it as an argument rather than guessing it. The
       question has no second spelling: `to_regprocedure` reads a Postgres catalog. */
    // scoped-by: reads a Postgres catalog only — an extension and an index probe, and the search table's statistics
    db.execute(pgOnly(sql`select to_regprocedure('word_similarity(text,text)') is not null as trigram,
        exists (select 1 from pg_index x where x.indexrelid = to_regclass('public.message_search_words_idx')
          and x.indisvalid and x.indisready) as words,
        exists (select 1 from information_schema.columns c where c.table_schema = 'public'
          and c.table_name = 'message_bodies' and c.column_name = 'body_tsv') as old_columns,
        (select c.reltuples from pg_class c where c.oid = to_regclass('public.message_search')) as tuples,
        (select json_object_agg(u.v, u.f) from (select st.most_common_vals::text::text[] as vals, st.most_common_freqs as freqs
            from pg_stats st where st.schemaname = 'public' and st.tablename = 'message_search' and st.attname = 'account_id'
            order by st.inherited limit 1) st cross join lateral unnest(st.vals, st.freqs) as u(v, f)) as shares`))
      .then((r) => {
        const row = rowsOf<{ trigram: boolean; words: boolean; old_columns: boolean; tuples: unknown; shares: unknown }>(r)[0];
        const facts = {
          trigram: Boolean(row?.trigram), words: Boolean(row?.words), oldColumns: Boolean(row?.old_columns),
          docs: docsOf(row?.tuples, row?.shares),
        };
        indexFacts.set(key, facts);
        return facts.trigram && facts.words;
      })).then(() => indexFacts.get(key) ?? NO_INDEXES);
}

/** Each account's estimated documents: its share of the table's most common values times its estimated rows. */
function docsOf(tuples: unknown, shares: unknown): ReadonlyMap<string, number> {
  const rows = Number(tuples);
  let of: unknown = shares;
  try { if (typeof of === "string") of = JSON.parse(of); } catch { of = null; /* no statistics: every mailbox small */ }
  const out = new Map<string, number>();
  if (!Number.isFinite(rows) || rows <= 0 || of === null || typeof of !== "object") return out;
  for (const [account, f] of Object.entries(of as Record<string, unknown>)) {
    const share = Number(f);
    if (Number.isFinite(share)) out.set(account.toLowerCase(), share * rows);
  }
  return out;
}

/** The account's mailbox size for `search_timing`, from the handle's statistics: `small` when they are unknown. */
function searchSizeOf(db: Db, accountId: string): SearchSize {
  const docs = indexFacts.get(poolKeyOf(db))?.docs.get(accountId.toLowerCase()) ?? 0;
  return docs >= SEARCH_LARGE_DOCS ? "large" : "small";
}

type Transaction = <R>(f: (t: unknown) => Promise<R>) => Promise<R>;

/**
 * A SEARCH'S READ-ONLY TRANSACTION: on a pooled handle its one flight (`readFlightOf`: begin, the
 * settings and the first read in one write, commit after the answer), else the handle's own. With
 * `ctx.timing`, the wait for the connection is `acquire`, the reads less their DTOs `flight`, and
 * every statement is counted, begin and commit included.
 */
function txOf(ctx: ServiceContext): Transaction {
  const handle = (readFlightOf(ctx.db as unknown as object) ?? ctx.db) as unknown as { transaction: Transaction };
  const timing = ctx.timing;
  if (timing === undefined) return (f) => handle.transaction(f);
  return async (f) => {
    const t0 = performance.now();
    return handle.transaction(async (t) => {
      const t1 = performance.now();
      timing.add("acquire", t1 - t0);
      const dto0 = timing.get("dto");
      let n = 2;
      try {
        return await f(counted(t, () => { n++; }));
      } finally {
        timing.add("flight", performance.now() - t1 - (timing.get("dto") - dto0));
        timing.countStatements(n);
      }
    });
  };
}

/** `t` with each statement it is asked for counted: `execute`, a `select` builder, and inside a nested transaction. */
function counted(t: unknown, tick: () => void): unknown {
  return new Proxy(t as object, {
    get(target, prop) {
      const v = Reflect.get(target, prop) as unknown;
      if (typeof v !== "function") return v;
      const fn = v as (...a: unknown[]) => unknown;
      if (prop === "execute" || prop === "select") return (...a: unknown[]) => { tick(); return fn.apply(target, a); };
      if (prop === "transaction") {
        return (f: (inner: unknown) => unknown, ...rest: unknown[]) => fn.call(target, (inner: unknown) => f(counted(inner, tick)), ...rest);
      }
      return fn.bind(target);
    },
  });
}

/** The DTO phase's sink for a materializing read. */
function dtoOf(ctx: ServiceContext): { onDto?: (ms: number) => void } {
  const timing = ctx.timing;
  return timing === undefined ? {} : { onDto: (ms) => timing.add("dto", ms) };
}

/** A statement the server stopped at its `statement_timeout` (57014). */
function isStatementTimeout(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return e?.code === "57014" || e?.cause?.code === "57014";
}

/** Wheres {@link SearchService.whereSql} wrote with a filter: there a bounded arm reads as it always did. */
const filteredWheres = new WeakSet<SQL>();
/** A dated walk may have to discard newer mail before it can start its probe. */
const upperDateWheres = new WeakSet<SQL>();
/** Wheres that name the folder, asked of each letter ({@link SearchService.folderOf}). */
const folderWheres = new WeakSet<SQL>();
/** A folder where's parts: the other filters (`rest`), and the folder asked of a letter `id`. */
const folderParts = new WeakMap<SQL, { rest: SQL; of: (id: SQL) => SQL; accountId: string; name: string; dense?: true }>();

/**
 * What the store says before a search composes its arms: the backfill marker, pg_trgm, the
 * account-keyed word index (`message_search_words_idx`), and whether the account has any search
 * document yet (`docs`, read while the marker is unwritten).
 */
interface StoreFacts {
  readonly built: boolean; readonly trigram: boolean; readonly words: boolean; readonly docs: boolean; readonly letters?: number;
  /** The store still carries the columns the search read before the search document ({@link IndexFacts}). */
  readonly oldColumns: boolean;
}

/** One branch of an arm: an index-served predicate and the rank the arm orders by. */
interface Branch extends SearchArm {
  /** The predicate without its account: what a bounded read asks the index for by itself. */
  readonly raw?: SQL;
  /**
   * Over the document (`s`), asked only of rows the branch has already cut: an excluded word, whose
   * check reads the body vector, so never of every index match ({@link SearchService.keeps}).
   */
  readonly after?: SQL;
  /** The letters `after` refuses, as keyed reads of the word index: their union is the excluded set. */
  readonly exclude?: readonly SQL[];
  /**
   * A branch of an arm held to an excluded word: its words without the exclusion, over the document,
   * which {@link SearchService.boundedRead} asks of the newest mail to choose a deeper walk or the index.
   */
  readonly pos?: SQL;
  /** The branch's matches as terms, each one read of the word index under the arm's key ({@link SearchService.boundedRead}). */
  readonly set?: readonly SQL[];
  /** Over the account's documents: left out while it has none ({@link SearchService.arms}). */
  readonly doc?: true;
  /** This account's documents in the index `raw` reads: the word index's key, else the account. */
  readonly keyRead?: SQL;
  readonly wordIndex?: boolean;
  /** `raw` asks several words, each in head or text: no one index's term, never read alone under the key. */
  readonly letter?: true;
  /** The part arm's branch over the head, whose letters the head arm reads and dates too ({@link SEARCH_SET_HEAD_WALK_FACTOR}). */
  readonly head?: true;
}
/**
 * An arm: its branches (one per index), cut at its top-K after they are merged. `ranked`: ordered
 * by its rank within the newest candidates; otherwise newest first, read off the History index.
 */
interface Arm {
  readonly name: string; readonly ranked: boolean; readonly branches: readonly Branch[];
  /** A recency arm whose selectivity the planner cannot see: see {@link SEARCH_PART_WALK_FACTOR}. */
  readonly bounded?: boolean;
  /** Bounded for the word index only: a filtered search reads it unbounded, as before. */
  readonly keyedOnly?: boolean;
  /** The account as the word index's key, where the store has it: {@link SearchService.boundedRead} may read a set. */
  readonly key?: SQL;
  /** Read by {@link SearchService.localRead} for this account: the desktop's own store, documents built. */
  readonly local?: { readonly account: string };
  /** The account's letters as the catalog estimates them ({@link StoreFacts}): its set reads may walk History whole. */
  readonly letters?: number;
  /**
   * The typo arm's walk test, a cheap necessary condition first: read by {@link SearchService.typoRead}.
   * `candidate` is the condition alone (the letter holds enough of the typo's trigrams to be a candidate
   * of its index), `similar` the similarity it guards.
   */
  readonly typo?: {
    readonly walkPred: SQL; readonly candidate: SQL; readonly similar: SQL; readonly vectors: boolean;
    /** The branch's predicate with the word unpriced (the dialect's `guesses`), for the unfiltered read of its guesses. */
    readonly guesses?: SQL;
  };
  /**
   * A part arm held to an excluded word: it walks on past its bound, or reads its index, only while
   * the text arm is short of its cut ({@link SearchService.fusedArms}). Its words' whole forms are the
   * text arm's, read off the index there; a deeper walk asks every letter's body for a page at most.
   */
  readonly besideText?: true;
}

/**
 * A tier's letters under a folder, newest first ({@link SearchService.folderStream}): `rows` names them (`n`, each one's
 * place in History), read only as far as asked; `cut` holds where the walk stopped at its bound with older letters
 * unasked, and `past` names those.
 */
interface FolderStream {
  readonly rows: SQL;
  readonly cut: SQL;
  readonly past: SQL;
  readonly sparse?: { readonly rows: SQL; readonly complete: SQL; readonly eligible: SQL };
}

interface ExclusionWalk {
  readonly recent: SQL;
  readonly deeper?: SQL;
}

interface OrderedRows {
  readonly rows: SQL;
  readonly limit: number;
}

/**
 * How a set read asks the newest and the oldest letters ({@link SearchService.setRead}): `newest` counts, as one
 * scalar, the set's own members among the newest `newestOf` (never another branch's: a word in
 * the newest bodies says nothing of the same word's subjects); `next`, its members among the {@link SEARCH_SET_NEXT_CUTS}
 * cuts of letters after those; `oldest`, its members among the oldest `oldestOf` (the oldest window and as many cuts
 * before it); the two it counts itself where not given. `oldestRows` shares a bounded oldest-first walk.
 * `reach`: the letters a member a walk may take
 * ({@link SEARCH_SET_READ_WALK_FACTOR}). `letters`: the account's letters as the catalog estimates them, where History
 * may be walked whole ({@link SEARCH_SET_WHOLE_FACTOR}).
 */
interface SetProbe {
  readonly newest: SQL; readonly newestOf: number;
  readonly next?: SQL;
  readonly oldest?: SQL; readonly oldestOf: number;
  readonly oldestRows?: OrderedRows;
  readonly reach: number;
  readonly letters?: number;
}

/** The person filters, in the order a wordless search reads them off an index ({@link SearchService.filterParts}). */
const PERSON_FILTERS = ["sender", "to", "party"] as const;
/**
 * A person filter of a wordless search ({@link SearchService.filterParts}): its own predicate, the
 * other filters, and `count`, its letters counted off its own indexes to at most one past
 * {@link PERSON_FEW}, a scalar.
 */
interface FilterPerson { readonly own: SQL; readonly rest: SQL | null; readonly count: SQL }
/**
 * A wordless search's predicates ({@link SearchService.filterParts}): `base` the account, the
 * deletion and the dates; one entry a person filter present; `asked` every filter but the dates.
 */
interface FilterParts {
  readonly base: SQL;
  readonly datePage: { scope: SQL; ranges: readonly [SQL, SQL] } | null;
  readonly persons: readonly FilterPerson[];
  readonly asked: SQL | null;
  /** The device's store: a person's branch is gated by its limit as well ({@link SearchService.filterRows}). */
  readonly limitGates: boolean;
  /**
   * The server's planner (the desktop's own store has it too): after a dated cursor the walk starts at the cursor by
   * an index condition ({@link SearchService.filterRows}). The device's store asks the cursor of the index entry
   * before it reads the row, and keeps its one read.
   */
  readonly seeks: boolean;
}
/**
 * A wordless read ({@link SearchService.filterRows}): `rows` its letters with the shape picked, `tail`
 * the walk's last letter, `last(pick)` that letter read again for a picked shape, `beyond` whether a
 * letter lies past the walk.
 */
interface FilterRead {
  readonly with: SQL | null;
  readonly rows: SQL;
  readonly pick: SQL;
  readonly tail: SQL | null;
  readonly last: (pick: number) => SQL | null;
  readonly beyond: SQL;
}

/**
 * A relevance cursor: the last row's fused score, date and id, and the tier it belongs to. `g` (1): written by a
 * grouped answer, whose rows are conversations ({@link SEARCH_GROUPS}); a request for letters refuses it.
 */
interface RelevanceCursor { readonly k: "r"; readonly t: SearchTier; readonly s: number; readonly d: number | null; readonly i: string; readonly g?: 1; readonly a?: 1 }
/** A date-order cursor: the last row's sort keys and id; in a grouped answer the last letter read, shown or not. */
interface OrderedCursor { readonly k: "o"; readonly t: SearchTier; readonly o: string; readonly x: string | null; readonly d: number | null; readonly i: string; readonly g?: 1; readonly a?: 1 }
type SearchCursor = RelevanceCursor | OrderedCursor;
/*
 * `a` (1): PAGE ONE ASKED AGAIN, written by an answer cut by its time limit or by a busy store
 * ({@link SearchService.againCursor}). Read as no cursor, and page one is then read the split way (the exact tier, then
 * the typo tier under its own limit). Its other fields read from the start on a server that knows no `a`.
 */

/**
 * A grouped cursor in a request for letters is refused: its position is a conversation's. A letter's cursor in a grouped
 * request is read from where it stands (a client walking across a deploy or an upgrade): the fold is asked of each
 * letter, and the client draws a conversation once.
 */
function cursorOfGrouping(c: SearchCursor | null, grouped: boolean): SearchCursor | null {
  if (c !== null && c.g === 1 && !grouped) throw new ServiceError("validation_failed", 400, "cursor belongs to another grouping");
  return c;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A cursor is ours or refused: the longest one this file writes is well under this. */
const SEARCH_CURSOR_MAX_CHARS = 1024;

function encodeCursor(c: SearchCursor): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

/** Decode a cursor this service wrote, or refuse it — a malformed one is a 400, never a guess. */
function decodeCursor(raw: string): SearchCursor {
  const bad = (): never => { throw new ServiceError("validation_failed", 400, "cursor is not a search cursor"); };
  if (raw.length > SEARCH_CURSOR_MAX_CHARS) bad();
  let v: unknown;
  try { v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")); } catch {
    bad(); // not base64url JSON: refused as not ours
  }
  const c = v as Record<string, unknown>;
  const tierOk = c.t === "exact" || c.t === "similar";
  const dateOk = c.d === null || (typeof c.d === "number" && Number.isFinite(c.d));
  const idOk = typeof c.i === "string" && UUID_RE.test(c.i);
  if (!c || typeof c !== "object" || !tierOk || !dateOk || !idOk || (c.g !== undefined && c.g !== 1) || (c.a !== undefined && c.a !== 1)) bad();
  if (c.k === "r" && typeof c.s === "number" && Number.isInteger(c.s)) return c as unknown as RelevanceCursor;
  if (c.k === "o" && typeof c.o === "string" && (SEARCH_SORTS as readonly string[]).includes(c.o)
    && (c.x === null || typeof c.x === "string")) return c as unknown as OrderedCursor;
  return bad();
}

/** An instant as the cursor carries it — what either driver handed back, in milliseconds. */
function millisOf(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.getTime();
  if (typeof v === "number") return v;
  const n = Date.parse(String(v));
  return Number.isFinite(n) ? n : null;
}

/** Strictly after `(date, id)` under `date desc nulls last, id desc` — the History keyset. */
function afterDateDesc(d: Dialect, date: number | null, id: string, idCol: SQL, dateCol: SQL = sql`m.date`): SQL {
  return date === null
    ? sql`(${dateCol} is null and ${idCol} < ${id})`
    : sql`(${dateCol} < ${d.ts(new Date(date))} or (${dateCol} = ${d.ts(new Date(date))} and ${idCol} < ${id}) or ${dateCol} is null)`;
}

/** Strictly after `(date, id)` under `date asc nulls last, id asc`. */
function afterDateAsc(d: Dialect, date: number | null, id: string): SQL {
  return date === null
    ? sql`(m.date is null and m.id > ${id})`
    : sql`(m.date > ${d.ts(new Date(date))} or (m.date = ${d.ts(new Date(date))} and m.id > ${id}) or m.date is null)`;
}

export class SearchService {
  /**
   * `indexFills: false` for a store no backfill fills (the phone, `composition-passes.ts`): its rows
   * without a document are searched the older way, complete, and nothing writes one, so an answer
   * there states no index progress rather than a percentage that never moves. `localStore` for the
   * desktop's own store, whose exact-tier arms are each read within a bound ({@link localRead}).
   */
  constructor(private readonly opts: {
    readonly indexFills: boolean;
    readonly localStore?: boolean;
    readonly relations?: AccountRelations;
  } = { indexFills: true }) {
    this.letters = sql.raw(opts.relations?.messages ?? "messages");
    this.documents = sql.raw(opts.relations?.messageSearch ?? "message_search");
    this.words = sql.raw(opts.relations?.messageSearchWords ?? "message_search");
    // Index-driven arms choose the account's views on hosted stores. Hydration stays by table key.
    this.from = sql`
      from ${this.letters} m
      left join ${this.documents} s on s.message_id = m.id
      left join message_bodies b on b.message_id = m.id
      left join folder_state fs on fs.message_id = m.id`;
  }

  private readonly letters: SQL;
  private readonly documents: SQL;
  private readonly words: SQL;
  private readonly from: SQL;

  private candidateDocuments(branch: Branch): SQL {
    return branch.wordIndex ? this.words : this.documents;
  }

  /** desiredFolder → native locator folder → INBOX (mirrors materializeMessage). */
  private readonly folderExpr = sql`coalesce(fs.desired_folder, m.native_locator->>'folder', 'INBOX')`;

  /**
   * {@link folderExpr} of the letter `id`, asked of it alone: its `folder_state` row by the table's key, and its own
   * row only where it has none, so a walk reads History alone. Joined, a read of the newest letters under the folder
   * was planned as a pass over every account's folder state, two to five a page.
   */
  private static folderOf(id: SQL): SQL {
    return sql`coalesce((select fq.desired_folder from folder_state fq where fq.message_id = ${id}),
      (select mq.native_locator->>'folder' from messages mq where mq.id = ${id}), 'INBOX')`;
  }

  /** Read the sender directory once when From opens. Keystrokes match these rows locally. */
  private async senders(ctx: ServiceContext): Promise<SearchSender[]> {
    const d = dialect(ctx.db);
    // Apply the mirror's one-day clock allowance when choosing a sender's display name.
    const nameCutoff = d.ts(new Date(ctx.now().getTime() + 86_400_000));
    const query = senderDirectory(this.letters, this.whereSql(d, ctx.accountId, {}), nameCutoff, d);
    const rows = await this.inSession(ctx, d, { tier: "exact", preferIndexes: false, statementTimeoutMs: SUMMARY_EXACT_TIMEOUT_MS },
      (db) => d.exec(db, query));
    return rows.map(([address, name, count, last]) => ({
      address: String(address), name: cleanDisplayName(String(name)),
      count: Number(count), lastAt: millisOf(last) ?? 0,
    }));
  }

  /** The folder filter uses paths across all of the account's mailboxes. Count that same corpus. */
  /** The account's Place inventory, under the pool's search gate ({@link gated}); busy, a retryable refusal. */
  async places(ctx: ServiceContext): Promise<SearchPlacesResult> {
    return this.gated(ctx, { accountId: ctx.accountId, question: "places", replaces: false, ...(ctx.searchSignal ? { signal: ctx.searchSignal } : {}) },
      (c) => this.placesRead(c), SearchService.busyRefusal);
  }

  /** A read the gate could not fit in: the client's own retry, never a fault row. */
  private static busyRefusal(): never {
    throw new ServiceError("rate_limited", 429, "the store's searches are all busy; ask again shortly", undefined, true);
  }

  private async placesRead(ctx: ServiceContext): Promise<SearchPlacesResult> {
    const d = dialect(ctx.db);
    const live = this.whereSql(d, ctx.accountId, {});
    // The two sparse indexes find non-Inbox rows on the server. Inbox is what remains of the
    // live account total after those rows are counted, including messages without folder state.
    const folders = d.name === "pg" ? sql`
      with non_inbox as materialized (
        select folder, count(*) as n
        from (
          select fs.desired_folder as folder
          from folder_state fs
          join ${this.letters} m on m.id = fs.message_id and m.account_id = fs.account_id
          where ${live} and fs.account_id = ${ctx.accountId} and fs.desired_folder <> 'INBOX'
          union all
          select m.native_locator->>'folder' as folder
          from ${this.letters} m
          where ${live} and m.native_locator->>'folder' <> 'INBOX'
            and not exists (select 1 from folder_state fs where fs.message_id = m.id)
        ) filed group by folder
      ), inbox as (
        select (select count(*) from ${this.letters} m where ${live})
          - coalesce((select sum(n) from non_inbox), 0) as n
      )
      select folder, n from non_inbox
      union all
      select 'INBOX' as folder, n from inbox where n > 0
      ` : sql`
      select ${this.folderExpr} as folder, count(*) as n
      from ${this.letters} m
      left join folder_state fs on fs.message_id = m.id
      where ${live}
      group by ${this.folderExpr}
    `;
    const statement = sql`
      select folder, sum(n) as total
      from (
        select folder, n from (${folders}) counted
        union all
        select mf.folder, 0 as n
        from mailbox_folders mf
        join mailboxes mb on mb.id = mf.mailbox_id
        where mf.account_id = ${ctx.accountId} and mb.account_id = ${ctx.accountId}
      ) inventory
      group by folder
      order by total desc, folder
      limit ${SEARCH_PLACES_MAX + 1}
    `;
    let rows: unknown[][];
    try {
      rows = await this.inSession(ctx, d, { tier: "exact", preferIndexes: false, statementTimeoutMs: SUMMARY_EXACT_TIMEOUT_MS },
        (db) => d.exec(db, statement));
    } catch (err) {
      if (!isStatementTimeout(err)) throw err;
      throw new ServiceError("unavailable", 503, "Search folder counts could not be read in time", undefined, true);
    }
    if (rows.length > SEARCH_PLACES_MAX) {
      throw new ServiceError("search_too_many_folders", 422, `Too many folders to list in Search (limit: ${SEARCH_PLACES_MAX})`);
    }
    const places = rows.map(([folder, count]) => ({ folder: String(folder), count: Number(count) }));
    if (d.name === "pg") {
      for (const place of places) {
        if (place.folder !== "INBOX") rememberFolderSize(ctx, place.folder, place.count > SPARSE_FOLDER_LIMIT);
      }
    }
    return { places };
  }

  /** Refuse an over-long query BEFORE anything scans it; see {@link SEARCH_QUERY_MAX_CHARS}. */
  private static termOf(raw: string | undefined): string {
    const q0 = raw ?? "";
    // The RAW length decides, one trailing space allowed: trimming first would scan an unbounded
    // string, slicing first would silently search a prefix of what was typed.
    if (q0.length > SEARCH_QUERY_MAX_CHARS + 1) {
      throw new ServiceError("validation_failed", 400, `q is ${q0.length} characters; the limit is ${SEARCH_QUERY_MAX_CHARS}`);
    }
    const q = q0.trim();
    if (q.length > SEARCH_QUERY_MAX_CHARS) {
      throw new ServiceError("validation_failed", 400, `q is ${q0.length} characters; the limit is ${SEARCH_QUERY_MAX_CHARS}`);
    }
    // Excluded words alone ask for nothing, so nothing matches, as for a blank query.
    return positiveText(q) === "" ? "" : q;
  }

  /** The page size: the route's clamp, and at most {@link SEARCH_PAGE_MAX}. */
  private static pageOf(limit: number | undefined): number {
    if (limit === undefined || !Number.isFinite(limit)) return SEARCH_PAGE_MAX;
    return Math.max(1, Math.min(SEARCH_PAGE_MAX, Math.floor(limit)));
  }

  /**
   * The arms of one tier. `exact`: head, text and (when open) substring; `similar`: the typo
   * arm. While the account's backfill is unfinished each arm also reads the rows without a
   * document through the pre-0125 columns, ANDed with "no document" so no row is read twice.
   * Before the account has any document, only those columns are read, and no row is asked.
   */
  private arms(ctx: ServiceContext, d: Dialect, q: string, tier: SearchTier, store: StoreFacts): Arm[] {
    const { built, trigram } = store;
    const lettersOf = store.letters === undefined ? {} : { letters: store.letters };
    // AN EXCLUDED WORD ONLY LEAVES LETTERS OUT: the words asked (`pos`) are read as the plain query
    // reads them, every branch held to the exclusion.
    const ops = queryOperandsOf(q);
    const pos = positiveText(q);
    // The arm for letters without a document names the old columns: planned only where the store
    // still has them AND the account's index is not stamped built. A store without them has no
    // letter that only they find (mail 0200's guard), so nothing is left unread.
    const legacy = built || !store.oldColumns ? null : d.search.unindexed(pos, { trigram, threshold: FUZZY_THRESHOLD });
    const legacyNone = legacy !== null && pos !== q ? d.search.unindexed(q, { trigram, threshold: FUZZY_THRESHOLD })?.excluded : undefined;
    const docless = legacy !== null && !store.docs;
    const bare = (b: SearchArm): Branch => {
      const pred = legacyNone === undefined ? b.pred : sql`(${b.pred} and ${legacyNone})`;
      return docless ? { pred, rank: b.rank } : { pred: sql`(${pred} and s.message_id is null)`, rank: b.rank };
    };
    // A document branch is planned though it reads nothing (the trigram estimate alone reads
    // message_search's statistics): an arm keeps one only while it has no other branch.
    const read = (arms: Arm[]): Arm[] => (docless ? arms.map((a) => {
      const older = a.branches.filter((b) => b.doc !== true);
      return older.length > 0 ? { ...a, branches: older } : a;
    }) : arms);
    // Where the arms read the document (a store with vectors), a branch names the document's own
    // account too, so an index that leads with the account reads one account's candidates. A
    // store whose word index is over the rows keeps every row, document or not.
    const documents = d.search.document({ subject: "", people: "", body: "" }) !== null;
    const account = sql`s.account_id = ${ctx.accountId}`;
    const own = (b: SearchArm, keyRead: SQL = account): Branch =>
      documents ? { pred: sql`(s.account_id = ${ctx.accountId} and ${b.pred})`, rank: b.rank, raw: b.pred, doc: true, keyRead } : b;
    // A word branch's own documents on the account-keyed word index, where the server has it.
    const wordRead = d.name === "pg" && documents && store.words && this.opts.localStore !== true ? d.search.wordKey(ctx.accountId) ?? account : account;
    const ownWords = (b: SearchArm): Branch => ({ ...own(b, wordRead), wordIndex: wordRead !== account });
    if (tier === "similar") {
      // A guess never holds a word the reader excluded, anywhere in the letter.
      const held = (b: SearchArm, none: SQL | undefined): SearchArm => (none ? { pred: sql`(${b.pred} and ${none})`, rank: b.rank } : b);
      const excluded = d.search.words(q).excluded;
      const typo = d.search.fuzzy(pos, "mail", { trigram, threshold: FUZZY_THRESHOLD });
      const fuzz = held(typo, excluded);
      const old = (legacy?.fuzzy ?? []).map((b) => bare(held(b, legacy!.excluded)));
      const arm: Arm = { name: "similar", ranked: true, branches: [own(fuzz), ...old] };
      // The server's documents only: the desktop's store keeps its scans inside six cuts.
      const pre = trigram && documents && legacy === null && this.opts.localStore !== true
        ? d.search.typoPrefilter(pos, { threshold: FUZZY_THRESHOLD, terms: sql`s.terms`, lowered: sql`s.t` }) : null;
      if (pre === null) return read([arm]);
      const walkPred = sql`(s.account_id = ${ctx.accountId} and (case when ${pre} then ${fuzz.pred} else false end))`;
      const candidate = sql`(s.account_id = ${ctx.accountId} and ${pre})`;
      const guesses = typo.guesses === undefined ? {} : { guesses: own(held({ pred: typo.guesses, rank: typo.rank }, excluded)).pred };
      return [{ ...arm, typo: { walkPred, candidate, similar: fuzz.pred, vectors: excluded !== undefined, ...guesses }, ...lettersOf }];
    }
    const local = this.opts.localStore === true && d.name === "pg" && documents && legacy === null;
    // The server's documents under the account-keyed word index: the recency arms may read sets.
    const key = d.name === "pg" && documents && store.words && this.opts.localStore !== true && legacy === null
      ? d.search.wordKey(ctx.accountId) : null;
    const keyed = (b: Branch, set: readonly SQL[] | null | undefined): Branch => (key !== null && set ? { ...b, set } : b);
    // A word asked beside the exclusion keeps the typed reading (each `or` group with the exclusion);
    // otherwise the words asked are read alone.
    const typedRead = ops.none.length > 0 && ops.any.length > 0;
    const wq = typedRead ? q : pos;
    const typed = d.search.words(q);
    const words = wq === q ? typed : d.search.words(wq);
    // An excluded word: on the server's documents asked of each arm's cut rows only (its check reads
    // the body), elsewhere in the arm's predicate. There the text arm reads, per `or` group, what the
    // text index answers whole (`alone`), and a group of several operands also as its letter, held.
    const keep = typed.excluded;
    const late = keep !== undefined && d.name === "pg" && documents && !local;
    const exclude = late ? typed.excludedTerms?.map((t) => sql`select s.message_id as id from ${wordRead === account ? this.documents : this.words} s where ${wordRead} and ${t}`) : undefined;
    const held = (b: Branch): Branch => (keep === undefined ? b : late ? { ...b, after: keep, ...(exclude ? { exclude } : {}) }
      : { ...b, pred: sql`(${b.pred} and ${keep})`, ...(b.raw ? { raw: sql`(${b.raw} and ${keep})` } : {}) });
    // A held branch takes no keyed set: the set's read asks no exclusion.
    const sets = (set: readonly SQL[] | null): readonly SQL[] | null => (keep === undefined ? set : null);
    const alone = late && words.alone ? words.alone : null;
    const rank = words.text.rank;
    const across = words.across === true;
    const text = alone
      ? alone.flatMap((g) => [{ ...ownWords({ pred: g.pred, rank }), pos: g.letter }, ...(g.whole ? [] : [{ ...held(ownWords({ pred: g.letter, rank })), pos: g.letter, letter: true as const }])])
      : [keyed(held(ownWords(words.text)), sets(across ? d.search.letterTerms(wq) : [words.text.pred]))];
    const on = key !== null ? { key, ...lettersOf } : {};
    // The query's characters inside the file names, where the store reads them apart: a branch of the
    // arm that reads a body word's start (the part arm once it opens, else the text arm, or the substring
    // arm beside a typed text arm), so a letter its file names find is one row there, merged before the
    // arm's cut. Its set leads with the account.
    // Each side of a bare `or` is read by these arms on its own (ANDed, `mail or zzzqx` lost `webmail`),
    // every side in one predicate: a branch a side was a union branch, a CTE and a planned clause each.
    const sides = orSidesOf(pos) ?? [pos];
    const olds = sides.length === 1 && sides[0] === pos ? [legacy] : sides.map((w) => (legacy === null ? null : d.search.unindexed(w, { trigram, threshold: FUZZY_THRESHOLD })));
    const anySide = (bs: readonly SearchArm[]): SearchArm => (bs.length === 1 ? bs[0]! : { pred: sql`(${sql.join(bs.map((b) => b.pred), sql` or `)})`, rank: bs[0]!.rank });
    const inside = sides.flatMap((w, i) => (substringOpen(w) ? [{ w, old: olds[i] ?? null }] : []));
    const asked = inside.length === 1 ? inside[0]!.w : inside.map(({ w }) => w);
    const named = inside.length > 0 ? d.search.names(asked) : null;
    const names = named === null ? [] : [keyed(held(own(named)), sets([sql`(s.account_id = ${ctx.accountId} and ${named.pred})`]))];
    // The part arm reads every side as one (one tsquery on the server), within its words in all.
    const partOf = sides.filter((w) => !exactAsked(w));
    const part = partOf.length === 0 ? null : d.search.partWords(partOf.length === 1 ? partOf[0]! : partOf);
    const opened = part === null ? [] : partSidesOf(partOf) ?? [];
    const oldParts = sides.flatMap((w, i) => (opened.includes(w) && olds[i]?.part ? [olds[i]!.part!] : []));
    const old = oldParts.length === 0 ? null : { head: anySide(oldParts.map((o) => o.head)), text: anySide(oldParts.map((o) => o.text)) };
    const singleWord = ops.none.length === 0 && ops.any.length === 1 && ops.any[0]?.length === 1 && !ops.any[0][0]?.quoted;
    const orderedHead = singleWord && (store.letters ?? 0) >= SEARCH_ORDERED_RANK_MIN_DOCS ? on : {};
    const out: Arm[] = [
      { name: "head", ranked: true, ...orderedHead, branches: [held(ownWords(words.head)), ...(legacy ? [bare(legacy.words.head)] : [])] },
      {
        name: "text", ranked: false,
        ...(across && d.name === "pg" ? { bounded: true, ...on } : key !== null && !wq.includes('"') ? { bounded: true, keyedOnly: true, ...on } : {}),
        branches: [...text, ...(part === null && !typedRead ? names : []), ...(legacy ? [bare(legacy.words.text)] : [])],
      },
    ];
    // A part of a word finds what the whole word finds: the same vectors as `head` and `text`,
    // each word also read as the start of a longer one (`elevat` reaches `elevation`). On Postgres
    // ONE bounded arm over both, so a common part's walk fills at once; the device store's FTS5
    // reads have no such misplan and keep two plain arms (one branch each: no union there).
    const beside = late ? { besideText: true as const } : {};
    if (part !== null && part.across === true) {
      // Words that may straddle the letter's parts: one predicate over the whole letter.
      // No set: a common word's prefix over every account would be read.
      out.push({
        name: "part", ranked: false, ...(d.name === "pg" ? { bounded: true, ...on, ...beside } : {}),
        branches: [{ ...held(ownWords(part.text)), letter: true as const }, ...names, ...(old ? [bare(old.head), bare(old.text)] : [])],
      });
    } else if (part !== null && d.name === "pg") {
      out.push({
        name: "part", ranked: false, bounded: true, ...on, ...beside,
        branches: [{ ...keyed(held(ownWords(part.head)), sets([part.head.pred])), head: true as const }, keyed(held(ownWords(part.text)), sets([part.text.pred])), ...names, ...(old ? [bare(old.head), bare(old.text)] : [])],
      });
    } else if (part !== null) {
      out.push(
        { name: "part-head", ranked: false, branches: [held(ownWords(part.head)), ...(old ? [bare(old.head)] : [])] },
        { name: "part-text", ranked: false, branches: [held(ownWords(part.text)), ...(old ? [bare(old.text)] : [])] },
      );
    }
    if (inside.length > 0) {
      // The older columns' substring branches, one per index, each over every side.
      const oldSubs = inside.flatMap(({ old }) => (old && old.substring.length > 0 ? [old.substring] : []));
      out.push({
        name: "substring",
        ranked: false,
        branches: [held(own(d.search.substring(asked, { trigram }))), ...(part === null && typedRead ? names : []),
          ...(oldSubs[0] ?? []).map((_, j) => bare(anySide(oldSubs.map((o) => o[j]!))))],
      });
    }
    // A FILE NAME TYPED WHOLE (or its start) is read from the attachments first, on a store with the letters' own
    // tables: a letter whose document lacks the name is found, and one found keeps the typo tier off. Never walked:
    // it reads its own index ({@link filesBranch}) on the desktop's store too.
    const files: Arm[] = d.name === "pg" && ops.none.length === 0 && SearchService.fileNameShaped(pos)
      ? [{ name: "files", ranked: false, branches: [this.filesBranch(ctx.accountId, pos)] }] : [];
    // Every branch is then the document's own (`own`), so the bounded read can ask it by itself. An
    // arm with no branch matches nothing and is left out: an empty union is no statement.
    return [...(local ? out.map((a) => ({ ...a, local: { account: ctx.accountId }, bounded: false })) : read(out)), ...files]
      .filter((a) => a.branches.length > 0);
  }

  /**
   * DOES `q` LOOK LIKE A FILE NAME? One token, no space, quote, colon or `@`, ending in a dot and an extension of one
   * to eight letters or numbers, at least one of them a letter (`inv-209900123.pdf`, `Invoice_2025-02-14.PDF`; not `v1.2`, not an address). Such a query is
   * read from the attachments' names first ({@link filesBranch}) and its page one the split way ({@link page}).
   */
  static fileNameShaped(q: string): boolean {
    return /^[^\s"'@:()\-][^\s"'@:()]*\.(?=\p{N}*\p{L})[\p{L}\p{N}]{1,8}$/u.test(q.trim());
  }

  /**
   * THE LETTERS WITH AN ATTACHMENT NAMED `q`, or whose name starts with it, case-folded: read off
   * `attachments_account_filename_idx` (the account, then `lower(filename)`, a prefix-capable key), at most
   * {@link FILES_READ_MAX} letters, then each letter by its key under the search's filters. Its predicate (`pred`) is
   * the same set, for the counts and the date orders.
   */
  private filesBranch(accountId: string, q: string): Branch {
    const like = `${q.trim().toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const named = sql`select fa.message_id from attachments fa where fa.account_id = ${accountId} and lower(fa.filename) like ${like}`;
    return {
      pred: sql`m.id in (${named})`,
      rank: sql`0`,
      newest: (where, cut) => sql`(select m.id as id, m.date as date, 0 as rank, true as kept
        from (${named} group by fa.message_id limit ${FILES_READ_MAX}) fx(id)
        join ${this.letters} m on m.id = fx.id
        left join ${this.documents} s on s.message_id = m.id
        left join message_bodies b on b.message_id = m.id
        left join folder_state fs on fs.message_id = m.id
        where ${where}
        order by m.date desc nulls last, m.id desc limit ${cut})`,
    };
  }

  /**
   * One arm's top-K as `(id, r)`. Every branch is read NEWEST FIRST and cut — at the window for a
   * ranked arm (then ordered by rank), at K otherwise — so no branch reads more than its cut off
   * an index; the branches are merged and the arm numbered by its own order.
   */
  private armSql(where: SQL, arm: Arm, k: number, window: number, walk?: SQL, spare?: SQL, stream?: FolderStream, heldWalk?: ExclusionWalk, oldestRows?: OrderedRows): SQL {
    const cut = arm.ranked ? window : k;
    const rankOf = (b: Branch): SQL => (arm.ranked ? b.rank : sql`0`);
    // Carry the exclusion answer from the same document read. Refused rows still count toward the cut.
    const keeps = (b: Branch): SQL => b.after ?? sql`true`;
    const indexed = (b: Branch): SQL => {
      if (b.newest) return b.newest(where, cut, folderParts.get(where)?.name);
      const selection = sql`${this.from} where ${SearchService.docWhere(where, b)} and ${b.pred}
        order by m.date desc nulls last, m.id desc limit ${cut}`;
      // Count only the rows left after the cut. A window on the inner read would visit every hit.
      if (arm.ranked && b.filteredRank && filteredWheres.has(where)) {
        return sql`(select m.id, m.date, ${b.filteredRank} as rank, m.kept from
          (select m.rowid as rowid, m.id, m.date, ${keeps(b)} as kept ${selection}) m)`;
      }
      return sql`(select m.id as id, m.date as date, ${rankOf(b)} as rank, ${keeps(b)} as kept ${selection})`;
    };
    const indexedCandidates = (b: Branch): SQL => {
      if (filteredWheres.has(where) || b.raw === undefined || b.keyRead === undefined) return indexed(b);
      if (arm.name === "substring" && b.after !== undefined) return this.heldSubstringCandidates(where, b, cut, oldestRows);
      return arm.key !== undefined && arm.ranked && arm.name === "head"
        ? this.orderedDocumentCandidates(where, b, cut, indexed(b), arm.letters) : indexed(b);
    };
    // UNDER A FOLDER a branch whose words have more than a few matches ({@link FOLDER_INDEX_CUTS}, `bl`) and are
    // dense enough in the folder's newest K to fill its cut within {@link SEARCH_EXCLUSION_WALK_FACTOR} cuts (`bp`)
    // walks the folder's letters (`bw`); short of its cut where that walk stopped at its bound, it reads its index.
    const read = (b: Branch): SQL => {
      if (stream === undefined || b.raw === undefined || b.keyRead === undefined) return indexedCandidates(b);
      const doc = sql`select ${rankOf(b)} as rank, ${keeps(b)} as kept from message_search s where s.message_id = w.id and ${b.pred}`;
      const walked = sql`(select v from bp) and ((select count(*) from bw) >= ${cut} or not ${stream.cut})`;
      const sparse = stream.sparse;
      const sparseRead = sparse === undefined ? sql`` : sql`
        union all select id, date, rank, kept from (
          select w.id, w.date, h.rank, h.kept from (select id, date from ${sparse.rows} where (select v from bs)) w
          cross join lateral (${doc} offset 0) h order by w.date desc nulls last, w.id desc limit ${cut}
        ) r`;
      const sparseGate = sparse === undefined ? sql`` : sql`bs as materialized
        (select case when (select v from bl) then false else ${sparse.complete} end as v),`;
      const walkOrIndex = sparse === undefined ? sql`true` : sql`not (select v from bs)`;
      return sql`(with bl as materialized (select ${this.fewMatches([b], FOLDER_INDEX_CUTS * k)} as v), ${sparseGate}
        bp as materialized (select count(*) >= ${Math.ceil(cut / SEARCH_EXCLUSION_WALK_FACTOR)} as v
          from (select id from ${stream.rows} where ${walkOrIndex} and not (select v from bl) limit ${k}) w where exists (${doc} limit 1 offset 0)),
        bw as materialized (select w.id as id, w.date as date, h.rank as rank, h.kept from (select id, date from ${stream.rows} where (select v from bp)) w
          cross join lateral (${doc} offset 0) h limit ${cut})
        select id, date, rank, kept from bw where ${walked}
        union all
        select id, date, rank, kept from ${indexed(b)} r where ${walkOrIndex} and not (${walked})${sparseRead})`;
    };
    const capped = SearchService.capped(arm);
    // A branch held to `after` keeps its cut rows that pass; a full cut says the arm is cut (`x`). A
    // row that fails stays as a row with no id, so the flag outlives every row.
    const branch = (b: Branch): SQL => (b.after !== undefined
      ? sql`(select case when c.kept then c.id end as id, c.date, c.rank, c.x
          from (select r.*, case when count(*) over () >= ${cut} then 1 else 0 end as x from ${read(b)} r) c)`
      : capped ? sql`(select r.id, r.date, r.rank, 0 as x from ${read(b)} r)` : read(b));
    const merged = arm.local && walk ? this.localRead(where, arm, k, cut, walk)
      : arm.typo ? this.typoRead(where, arm.branches[0]!, arm.typo, k, arm.letters, stream)
      // Under a folder the text arm walks the folder's letters too: no index serves the folder.
      : arm.bounded && !(arm.keyedOnly && filteredWheres.has(where) && stream === undefined) ? this.boundedRead(where, arm.branches, k, arm.key, spare, arm.letters, stream, heldWalk, oldestRows)
      : arm.branches.length === 1 ? branch(arm.branches[0]!)
      : sql`(select id, date, max(rank) as rank${capped ? sql`, max(x) as x` : sql``}
          from (${sql.join(arm.branches.map(branch), sql` union all `)}) u group by id, date)`;
    // `SQL_RANK_ORDER`'s key sequence (a recency arm's rank is the constant its branches wrote).
    const rank = sql`m.rank`;
    const rows = (from: SQL): SQL => sql`select m.id, m.date, row_number() over (order by ${rank} desc, m.date desc nulls last, m.id desc) as r
               from (select m.id, m.date, m.rank from ${from} m ${capped ? sql`where m.id is not null` : sql``}
                     order by ${rank} desc, m.date desc nulls last, m.id desc limit ${k}) m`;
    if (!capped) return rows(merged);
    // A capped arm: its rows with `x` 0, and one row with no id when it is cut ({@link SearchService.capped}),
    // whether or not a row survived.
    return sql`with mg as (select * from ${merged} m)
      select id, date, r, 0 as x from (${rows(sql`mg`)}) m
      union all
      select null, null, null, 1 where exists (select 1 from mg where mg.x = 1)`;
  }

  /** Stream recent positive matches. Date the trigram matches by key if the walk falls short. */
  private heldSubstringCandidates(where: SQL, branch: Branch, cut: number, oldestRows?: OrderedRows): SQL {
    const history = sql`select m.id, m.date from ${this.letters} m where ${where}
      order by m.date desc nulls last, m.id desc`;
    const hit = sql`exists (select 1 from ${this.documents} s where s.message_id = w.id
      and ${SearchService.unpriced(branch.raw!)} limit 1 offset 0)`;
    const bound = SEARCH_PART_WALK_FACTOR * cut;
    const full = sql`(select count(*) = ${cut} from recent_matches)`;
    const indexed = sql`select s.message_id as id from ${this.candidateDocuments(branch)} s
      where ${branch.keyRead} and ${branch.raw}`;
    const spread = sql`(select case when n > ${bound} then n else 0 end as n from substring_size)`;
    const small = sql`(select n between 1 and ${bound} from substring_size)`;
    const dated = this.setRead(where, sql`substring_matches`, spread, cut, cut, {
      newest: sql`(select count(*) from recent_matches)`,
      newestOf: bound,
      // The fallback already sampled the recent end. Date any members the older prefix misses by key.
      next: sql`0`,
      oldestOf: bound,
      reach: SEARCH_SET_HEAD_WALK_FACTOR,
      ...(oldestRows === undefined ? {} : { oldestRows }),
    }, small);
    // Walk straight to a dense recent answer. For sparse words, the same index read
    // decides whether to walk and supplies the fallback when the walk falls short.
    return sql`(with substring_matches as materialized (${indexed}),
      recent_matches as materialized (
        select w.id, w.date from (${history}
          limit (case when (select count(*) from (${history} limit ${SEARCH_FIRST_LETTERS}) w where ${hit})
                        >= ${Math.ceil(SEARCH_FIRST_LETTERS / SEARCH_PART_WALK_FACTOR)} then ${bound}
                      when exists (select 1 from substring_matches offset ${cut}) then ${bound} else 0 end)) w
        where ${hit} order by w.date desc nulls last, w.id desc limit ${cut}),
      substring_size as materialized (select count(*) as n from substring_matches where not ${full})
      select n.id, n.date, 0 as rank, ${this.keeps(branch.after!, sql`n.id`)} as kept from (
        select id, date from recent_matches where ${full}
        union all select id, date from (${dated}) d) n)`;
  }

  /**
   * Date a broad match set with the account's order index. Keep the rank from the document read.
   * Very dense terms already stream efficiently in the normal ranked read.
   */
  private orderedDocumentCandidates(where: SQL, branch: Branch, cut: number, original: SQL, letters?: number): SQL {
    const order = sql`date desc nulls last, id desc`;
    const member = sql`(w.id in (select id from matches)) is true`;
    const dated = sql`select t.id, m.date from matches t cross join lateral
      (select m.date from ${this.letters} m where m.id = t.id and ${where} offset 0) m
      order by ${order} limit ${cut}`;
    const enoughToWalk = Math.max(cut + 1, Math.ceil((letters ?? 0) / 40));
    const newestOf = sql`select m.id, m.date from ${this.letters} m where ${where} order by m.date desc nulls last, m.id desc`;
    const dense = sql`(select v from dense)`;
    return sql`(with dense as materialized (
        select count(*) >= 6 as v from (${newestOf} limit 20) w where exists (
          select 1 from ${this.documents} s where s.message_id = w.id and ${branch.raw!} limit 1 offset 0)),
      matches as materialized (select s.message_id as id, ${branch.rank} as rank from ${this.candidateDocuments(branch)} s
        where not ${dense} and ${branch.keyRead} and ${branch.raw}),
      walked as materialized (select w.id, w.date from (
        ${newestOf}
        limit (case when (select count(*) from (select id from matches limit ${enoughToWalk}) m) >= ${enoughToWalk}
          then ${64 * cut} else 0 end)) w where ${member} order by w.date desc nulls last, w.id desc limit ${cut}),
      enough as materialized (select count(*) = ${cut} as v from walked),
      newest as (select id, date from walked where (select v from enough)
        union all select id, date from (${dated}) d where not (select v from enough))
      select n.id, n.date, s.rank, true as kept from newest n join matches s on s.id = n.id
      union all select id, date, rank, kept from ${original} r where ${dense})`;
  }

  /**
   * AN ARM OF THE DESKTOP'S OWN STORE, within a bound whatever its match count: counted off the
   * search document alone up to {@link LOCAL_ARM_READ_FACTOR} cuts; at most that many are read off
   * the index and dated one lookup each (`offset 0` keeps each a lookup: no join, so no scan of the
   * mailbox), else it takes its rows of the tier's one walk ({@link sharedWalk}). A walk that holds
   * fewer than K sets `x`, so the arm reads as cut: its older matches are counted by the summary and
   * walked by the date orders. A walk that holds none reads the index after all.
   */
  private localRead(where: SQL, arm: Arm, k: number, cut: number, walk: SQL): SQL {
    const cap = LOCAL_ARM_READ_FACTOR * k;
    const account = arm.local!.account;
    const raw = sql.join(arm.branches.map((b) => sql`(${b.raw ?? b.pred})`), sql` or `);
    const rank = arm.ranked ? arm.branches[0]!.rank : sql`0`;
    // The document's own predicate by itself (`offset 0`), so its index serves it: with the account
    // beside it the planner reads the account's documents and filters each one's vector.
    const docs = sql`select s.message_id as id, s.account_id as account, ${rank} as rank from ${this.documents} s
      where ${raw} offset 0`;
    const dated = sql`select m.date as date from messages m left join folder_state fs on fs.message_id = m.id
      where m.id = d.id and ${where} offset 0`;
    const indexed = sql`select d.id as id, t.date as date, d.rank as rank from (${docs}) d cross join lateral (${dated}) t
      where d.account = ${account} order by (t.date is null), t.date desc, d.id desc limit ${cut}`;
    // A walk that holds none of an arm's matches is no answer (the page would read as the closest
    // words): that arm is read off its index whatever its count.
    return sql`(with lc as (select count(*) as n from (select 1 from (${docs}) d where d.account = ${account} limit ${cap + 1}) c),
      lw as (select id, date, rank from (${walk}) r where (select n from lc) > ${cap}),
      li as (select id, date, rank from (${indexed}) r where (select n from lc) <= ${cap} or not exists (select 1 from lw))
      select id, date, rank, 0 as x from li
      union all
      select id, date, rank, case when (select count(*) from lw) < ${k} then 1 else 0 end as x from lw)`;
  }

  /**
   * ONE WALK FOR EVERY LOCAL ARM OF A TIER: the newest {@link SEARCH_PART_WALK_FACTOR} cuts of mail
   * under the filters, each asked every arm's predicate (and the ranked arm's rank) in one look at
   * its document. Read only by an arm past its index read, so a narrow search never starts it.
   */
  private sharedWalk(where: SQL, arms: readonly Arm[], k: number): SQL {
    const cols = arms.flatMap((a, i) => a.local ? [
      sql`(${sql.join(a.branches.map((b) => sql`(${b.raw ?? b.pred})`), sql` or `)}) as ${sql.raw("f" + String(i))}`,
      sql`${a.ranked ? a.branches[0]!.rank : sql`0`} as ${sql.raw("r" + String(i))}`,
    ] : []);
    const newest = sql`select m.id as id, m.date as date from ${this.letters} m left join folder_state fs on fs.message_id = m.id
      where ${where} order by m.date desc nulls last, m.id desc limit ${SEARCH_PART_WALK_FACTOR * k}`;
    return sql`select w.id as id, w.date as date, h.* from (${newest}) w
      cross join lateral (select ${sql.join(cols, sql`, `)} from message_search s where s.message_id = w.id offset 0) h`;
  }

  /**
   * A bounded arm's newest K. The newest {@link SEARCH_PART_WALK_FACTOR} × K messages under the
   * filters are walked in order, each asked every branch by itself (`limit 1 offset 0` keeps it a
   * per-row question: no join, so no read of every match); when they hold fewer than K, each
   * branch's matches are read instead, under a sort key no index serves (`date is null` first is
   * `nulls last`), so off its GIN. Exactly one of the two answers.
   */
  private boundedRead(where: SQL, branches: readonly Branch[], k: number, key?: SQL, spare?: SQL, letters?: number, stream?: FolderStream, heldWalk?: ExclusionWalk, oldestRows?: OrderedRows): SQL {
    // Under a folder every walk reads the tier's walk of the folder ({@link folderStream}), in its order: sorted
    // again, a walk would read its whole bound before its first row.
    const skipped = (skip: number): SQL => (skip > 0 ? sql` offset ${skip}` : sql``);
    const newestOf = (n: number, skip = 0): SQL => (stream === undefined
      ? sql`select m.id as id, m.date as date from ${this.letters} m left join folder_state fs on fs.message_id = m.id
      where ${where} order by m.date desc nulls last, m.id desc limit ${n}${skipped(skip)}`
      : sql`select id, date from ${stream.rows} limit ${n}${skipped(skip)}`);
    const inOrder = stream === undefined ? sql` order by w.date desc nulls last, w.id desc` : sql``;
    // Every branch the document's own: each walked row asks its document alone. The walk's row is
    // already the message under the filters, and a second lookup of it was a disk read per row cold.
    const docOnly = branches.every((b) => b.raw !== undefined);
    // `priced: false` for the thin probe ({@link firstRead}), which no plan of the walks depends on.
    const hitOf = (preds: SQL[], priced = true): SQL => {
      const any = priced ? sql`(${sql.join(preds, sql` or `)})` : SearchService.unpriced(sql`(${sql.join(preds, sql` or `)})`);
      return docOnly
        ? sql`exists (select 1 from message_search s where s.message_id = w.id and ${any} limit 1 offset 0)`
        : sql`exists (select 1 from messages m left join message_search s on s.message_id = m.id
      left join message_bodies b on b.message_id = m.id
      where m.id = w.id and ${any} limit 1 offset 0)`;
    };
    // A walked letter's document is asked without the account, the letter being the account's already: keyed by
    // the message alone it is read off the primary key, narrower than the index on account and message (cold, the
    // newest 1,200 letters' documents read about a tenth fewer blocks). Under a filter the page reads as the base's,
    // whose other arms read the index on account and message: both indexes' upper pages had cost 14 blocks more there.
    const docOf = (b: Branch): SQL => (docOnly && !filteredWheres.has(where) ? b.raw! : b.pred);
    const hit = hitOf(branches.map(docOf));
    // The probe: the newest K asked first; a part too sparse there to fill the walk skips it, as do words with few
    // matches under a folder (`pl`, asked once), read off their index.
    // With an upper cutoff, skip the walk if the indexes already show there is no match.
    const counted = stream !== undefined ? this.fewMatches(branches, FOLDER_INDEX_CUTS * k)
      : upperDateWheres.has(where) ? this.fewMatches(branches, 0) : undefined;
    const few = counted === undefined ? undefined : sql`(select v from pl)`;
    const probed = sql`(select count(*) from (${newestOf(k)}) w where ${hit}) >= ${Math.ceil(k / SEARCH_PART_PROBE_SHARE)}`;
    const dense = few === undefined ? probed : sql`not ${few} and ${probed}`;
    const walked = sql`select w.id as id, w.date as date from (${newestOf(SEARCH_PART_WALK_FACTOR * k)}) w where ${dense} and ${hit}${inOrder}
      limit ${k}`;
    const dateMatches = (b: Branch, n: number, enabled?: SQL): SQL => {
      const gate = enabled === undefined ? sql`` : sql` and ${enabled}`;
      const indexed = sql`select m.id as id, m.date as date ${this.from}
        where ${SearchService.docWhere(where, b)} and ${b.pred}${gate}
        order by (m.date is null), m.date desc, m.id desc limit ${n}`;
      const sparse = stream?.sparse;
      if (sparse === undefined || b.raw === undefined) return indexed;
      const fast = sql`case when not ${few ?? sql`false`}${gate} then ${sparse.complete} else false end`;
      const folder = sql`select w.id, w.date from ${sparse.rows} w
        where (select v from fsparse) and exists (select 1 from message_search s where s.message_id = w.id and ${b.raw} limit 1 offset 0)
        order by w.date desc nulls last, w.id desc limit ${n}`;
      return sql`with fsparse as materialized (select ${fast} as v)
        select id, date from (${folder}) f
        union all select id, date from (${indexed}) r where not (select v from fsparse)`;
    };
    const read = (b: Branch): SQL => sql`select id, date from (${dateMatches(b, k)}) r`;
    const matched = sql`select id, date from (${sql.join(branches.map(read), sql` union all `)}) u group by id, date`;
    const plain = branches.every((b) => b.after === undefined && b.pos === undefined);
    if (key !== undefined && plain && docOnly && !filteredWheres.has(where)) return this.keyedRead(where, branches, k, key, newestOf, hit, matched);
    const gated = counted === undefined ? sql`` : sql`pl as materialized (select ${counted} as v), `;
    if (plain) {
      return sql`(with ${gated}pw as (${walked})
      select id, date, 0 as rank from pw where (select count(*) from pw) >= ${k}
      union all
      select id, date, 0 as rank from (${matched}) pm where (select count(*) from pw) < ${k})`;
    }
    // AN EXCLUSION, whose check reads the body: never asked of every index match. The newest bound
    // of mail is walked, each row asked whole. Short of K with older mail unasked, the walk goes on to
    // {@link SEARCH_EXCLUSION_WALK_FACTOR} cuts when what it kept would fill K there at the same rate,
    // or when a held branch's words without the exclusion are dense in the newest K (their matches,
    // too many to read off the index); it walks only until the arm holds a page (K over
    // {@link SEARCH_ARM_FACTOR}), since each letter it asks costs a document read and the arm says it
    // is cut anyway. Otherwise the branches the index answers whole are read, and each held branch's
    // matches newest first under the bound, asked `after` one by one until K pass. The arm is cut
    // (`x`, a row of its own) when the deeper walk stopped short of K with mail past it, or a held
    // read was full. While `spare` holds (a part arm beside a full text arm, {@link Arm.besideText}) the arm
    // keeps what its bound held: no deeper walk, no index read, and it is cut when the bound was full.
    // On the word index, unfiltered, an arm thin in the newest mail ({@link firstRead}: each branch at most
    // K, its positive words probed) skips the walks: the branches the index answers whole and the held
    // reads answer, each off the term the gate read. Not beside a branch of several words
    // ({@link Branch.letter}): read under the key it fetched every letter holding one of them.
    const sure = branches.flatMap((b, i) => (b.after === undefined ? [{ b, i }] : []));
    const late = branches.flatMap((b, i) => (b.after === undefined ? [] : [{ b, i }]));
    // A held branch's words without the exclusion, asked of the newest K (`pb`).
    const words = late.length === 0 ? sql`false` : hitOf(late.map(({ b }) => b.pos ?? docOf(b)));
    // The probe asks every branch's words without the exclusion: where every branch is held, those are
    // `words`, and it takes the newest of `pb`'s own letters (`pz`, read only as far as asked).
    const shared = sure.length === 0;
    const first = key !== undefined && docOnly && branches.every((b) => b.keyRead !== undefined && b.letter === undefined) && !filteredWheres.has(where)
      ? this.firstRead(k, shared ? sql`pz` : sql`(select ${hitOf(branches.map((b) => (b.after === undefined ? (b.pos ?? docOf(b)) : docOf(b))), false)} as h
          from (${newestOf(SEARCH_FIRST_LETTERS)}) w) n`,
        branches.map((b) => sql`select s.message_id as id from ${this.candidateDocuments(b)} s where ${b.keyRead!} and ${b.raw!}`), spare)
      : null;
    // Thin, or few under a folder: no walk, and the index reads answer.
    const skip = first === null ? few : first.thin;
    const open = skip === undefined ? sql`` : sql`not ${skip} and `;
    const bound = SEARCH_PART_WALK_FACTOR * k;
    const far = SEARCH_EXCLUSION_WALK_FACTOR * k;
    const page = Math.ceil(k / SEARCH_ARM_FACTOR);
    const kept = hitOf(SearchService.exclusionWalkPredicates(branches, docOf));
    const count = (n: number, skip = 0): SQL => sql`(select count(*) from (${newestOf(n, skip)}) f)`;
    // A folder's walk stopped at its bound holds older letters unasked.
    const past = (cond: SQL): SQL => (stream === undefined ? cond : sql`(${cond} or ${stream.cut})`);
    // Each asked once, and only once the one before it holds.
    const short = sql`(select count(*) from pw) < ${k}`;
    const full = sql`(select v from pf)`;
    const crowded = sql`(select v from pb)`;
    // The kept rate fills K inside the deeper walk, or a held branch's index read would read every match.
    const rate = sql`(select count(*) from pw) >= ${Math.ceil((k * bound) / far)}`;
    const walkOn = sql`(select v from pv)`;
    const going = sql`${rate}${late.length === 0 ? sql`` : sql` or ${crowded}`}`;
    const held = spare === undefined ? sql`${short} and ${full} and not ${walkOn}` : sql`${short} and ${full} and not ${walkOn} and not ${spare}`;
    const index = first !== null ? sql`(${first.thin} or (${held}))`
      : few === undefined ? held : sql`((${few}${spare === undefined ? sql`` : sql` and not ${spare}`}) or (${held}))`;
    const pr = (i: number): SQL => sql.raw("pr" + String(i));
    // A set read ({@link setRead}) while `index` holds: each held branch's newest `bound` matches off its term
    // (`paN`, which the gate reads first), and the newest K of every branch the index answers whole, their terms
    // read as one set (`pu`: the newest K of a union are the newest K of each one's newest K). A set is read whole
    // once `held` holds (`pcX`, its size) and walked or dated from how many of its own letters the newest bound
    // holds (`pk`, a column a set: the sets of branches the index answers whole count the walk's own, `pw`, the bound
    // walked whole once it is short; a held one the newest letters, `pe`, each asked of its term), the letters after
    // them (`pj`) and the oldest (`pq`: the oldest bound and as many letters as `pj` before it), each letter asked of
    // every set at once. Counted once for every set, and only once a set read asks.
    const units = first === null ? [] : [
      ...(sure.length === 0 ? [] : [{ tag: "u", set: sure.length === 1 ? first.term(sure[0]!.i) : sql`pu`, sure: true, head: false }]),
      ...late.map(({ b, i }) => ({ tag: String(i), set: first.term(i), sure: false, head: b.head === true })),
    ];
    type Unit = (typeof units)[number];
    const col = (prefix: string, u: Unit): SQL => sql.raw(prefix + u.tag);
    const oldest = bound + SEARCH_SET_NEXT_CUTS * k;
    // The set over the head never walks History whole: the head arm dates its letters too.
    const termRead = (u: Unit, n: number): SQL => this.setRead(where, u.set, col("pc", u), n, k, {
      newest: sql`(select ${col("k", u)} from pk)`, newestOf: bound, next: sql`(select ${col("j", u)} from pj)`,
      oldest: sql`(select ${col("q", u)} from pq)`, oldestOf: oldest,
      ...(oldestRows === undefined ? {} : { oldestRows }),
      ...(u.head ? { reach: SEARCH_SET_HEAD_WALK_FACTOR } : { reach: SEARCH_SET_READ_WALK_FACTOR, ...(letters === undefined ? {} : { letters }) }) }, first!.thin);
    // Where held sets read `pe`, the set of the branches the index answers whole still counts only the walk's letters.
    const asked = (u: Unit): SQL => (late.length > 0 && u.sure
      ? sql`(e.id in (select id from pw)) is true and (e.id in (select id from ${u.set})) is true` : sql`(e.id in (select id from ${u.set})) is true`);
    const sizes = first === null ? [] : [
      ...(sure.length > 1 ? [sql`, pu as materialized (${sql.join(sure.map(({ i }) => sql`select id from ${first.term(i)}`), sql` union `)})`] : []),
      ...units.map((u) => sql`, ${col("pc", u)} as (select count(*) as n from ${u.set} where ${held})`),
      sql`, pq as materialized (select ${sql.join(units.map((u) => sql`count(*) filter (where (o.id in (select id from ${u.set})) is true)
          as ${col("q", u)}`), sql`, `)}
        from (select m.id as id from ${this.letters} m where ${where} order by m.date asc nulls first, m.id asc limit ${oldest}) o)`,
      ...(late.length === 0 ? [] : [sql`, pe as materialized (select m.id as id from ${this.letters} m where ${where} order by m.date desc nulls last, m.id desc limit ${bound})`]),
      sql`, pk as materialized (select ${sql.join(units.map((u) => sql`count(*) filter (where ${asked(u)}) as ${col("k", u)}`), sql`, `)}
        from ${late.length === 0 ? sql`pw` : sql`pe`} e)`,
      sql`, pj as materialized (select ${sql.join(units.map((u) => sql`count(*) filter (where (e.id in (select id from ${u.set})) is true)
          as ${col("j", u)}`), sql`, `)}
        from (select m.id as id from ${this.letters} m where ${where} order by m.date desc nulls last, m.id desc
          limit ${SEARCH_SET_NEXT_CUTS * k} offset ${bound}) e)`];
    const deep = late.map(({ b, i }) => (first === null ? sql`, ${pr(i)} as (${dateMatches(b, bound, index)})`
      : sql`, ${pr(i)} as (${termRead(units.find((u) => u.tag === String(i))!, bound)})`));
    const passed = late.map(({ b, i }) => sql`select id, date from (select p.id, p.date from ${pr(i)} p where ${this.keeps(b.after!, sql`p.id`)} limit ${k}) k${pr(i)}`);
    const found = [
      sql`select id, date from pw`, sql`select id, date from pd`,
      ...(first === null ? sure.map(({ b }) => sql`select id, date from (${read(b)}) s where ${index}`)
        : sure.length === 0 ? [] : [sql`select id, date from (${termRead(units[0]!, k)}) s`]), ...passed,
    ];
    const readFull = late.length === 0 ? sql`false` : sql.join(late.map(({ i }) => sql`(select count(*) from ${pr(i)}) >= ${bound}`), sql` or `);
    const crowd = first !== null && shared ? sql`pz z where ${open}z.h` : sql`(${newestOf(k)}) w where ${open}${words}`;
    const gate = first === null ? gated
      : sql`${shared ? sql`pz as materialized (select ${words} as h from (${newestOf(k)}) w), ` : sql``}${first.named}, `;
    // The held branches' words in the newest K, counted once (`pn`) where a set read asks them too.
    const crowding = first === null ? sql`(select count(*) from ${crowd})` : sql`(select h from pn)`;
    // Thin, the bound reads as not full: no deeper walk and no cut, the reads above the arm.
    return sql`(with ${gate}pw as (${heldWalk === undefined
        ? sql`select w.id as id, w.date as date from (${newestOf(bound)}) w where ${open}${kept}${inOrder} limit ${k}`
        : sql`select w.id, w.date from (${heldWalk.recent}) w where ${open}w.kept limit ${k}`}),
      pf as (select ${open}${past(sql`${count(bound)} >= ${bound}`)} as v),${first === null ? sql`` : sql`
      pn as materialized (select count(*) as h from ${crowd}),`}
      pb as (select ${crowding} >= ${Math.ceil(k / SEARCH_PART_PROBE_SHARE)} as v),
      pv as (select ${spare === undefined ? going : sql`not ${spare} and (${going})`} as v),
      pd as (select w.id as id, w.date as date from (${heldWalk?.deeper ?? newestOf(far - bound, bound)}) w
        where ${short} and ${full} and ${walkOn} and ${heldWalk?.deeper ? sql`w.kept` : sql`${kept}${inOrder}`}
        limit (case when ${page} - (select count(*) from pw) > 0 then ${page} - (select count(*) from pw) else 0 end))${sql.join([...sizes, ...deep], sql``)}
      select id, date, 0 as rank, 0 as x from pw where (select count(*) from pw) >= ${k}
      union all
      select id, date, 0 as rank, 0 as x
      from (select id, date from (${sql.join(found, sql` union `)}) a
        order by (date is null), date desc, id desc limit ${k}) pm
      where ${short}
      union all
      select null, null, 0, 1 where ${short} and ${full} and (case when ${walkOn}
        then (select count(*) from pw) + (select count(*) from pd) >= ${page} or ${past(sql`${count(1, far)} > 0`)} else ${spare === undefined ? readFull : sql`(${spare} or ${readFull})`} end)
        ${few === undefined || first !== null ? sql`` : sql`or (${few} and ${spare === undefined ? readFull : sql`(${spare} or ${readFull})`})`})`;
  }

  /**
   * A KEYED BOUNDED ARM'S THIN GATE, as named statements. `hits` is the newest mail newest first, `h`
   * each letter's hit: its first {@link SEARCH_FIRST_LETTERS} decide (`p1`). Where they hold fewer hits
   * than a walk asks for, each term is read off its own index up to a page and one, and the arm is thin (`qz`,
   * never while `spare` holds, asked first) when every term holds a page or fewer: a word sparse there but not
   * thin had read K + 1 of its rows before the walk it takes anyway, 191 blocks of 201 scattered documents on
   * 240,000 letters. Each term is read once (`paN`,
   * materialized: read only as far as asked) and the caller's own reads take their rows from it, so a
   * thin arm is answered by the caller's index reads with its walks skipped, and the gate plans no
   * clause the caller does not: the planner prices each pattern clause over the column's statistics,
   * up to milliseconds. Every gate is an uncorrelated scalar, so a dense word reads no term.
   */
  private firstRead(k: number, hits: SQL, terms: readonly SQL[], spare?: SQL): { named: SQL; thin: SQL; term: (i: number) => SQL } {
    const dense = Math.ceil((3 * SEARCH_FIRST_LETTERS) / (2 * SEARCH_WALK_NEED_CUTS));
    const page = Math.ceil(k / SEARCH_ARM_FACTOR);
    const term = (i: number): SQL => sql.raw("pa" + String(i));
    const sparse = sql`not (select v from p1)`;
    const reads = terms.map((t, i) => sql`, ${term(i)} as materialized (${t})`);
    const small = terms.map((_, i) => sql` and (select count(*) from (select 1 from ${term(i)} where ${sparse} limit ${page + 1}) c) <= ${page}`);
    return {
      named: sql`p1 as materialized (select count(*) >= ${dense} as v from (select h from ${hits} limit ${SEARCH_FIRST_LETTERS}) z where z.h)${sql.join(reads, sql``)},
      qz as materialized (select ${spare === undefined ? sql`` : sql`not ${spare} and `}${sparse}${sql.join(small, sql``)} as v)`,
      thin: sql`(select v from qz)`,
      term,
    };
  }

  /**
   * `where` for a read of a branch's matches off its index: under a folder a document's match is asked its folder by
   * the document's key before its letter is read, a lookup each match outside the folder had cost besides.
   */
  private static docWhere(where: SQL, b: Branch): SQL {
    const parts = folderParts.get(where);
    return parts === undefined || b.raw === undefined ? where : sql`${where} and ${parts.of(sql`s.message_id`)}`;
  }

  /**
   * Every one of `reads` (a document predicate under its index's key) has at most `cap` matches, each counted off
   * its index up to one more: a scalar. False where one has no key, as a branch over the older columns.
   */
  private fewMatches(branches: readonly Branch[], cap: number): SQL {
    if (branches.length === 0 || branches.some((b) => b.keyRead === undefined || b.raw === undefined)) return sql`false`;
    return sql`(${sql.join(branches.map((b) => sql`(select count(*) from (
      select 1 from ${this.candidateDocuments(b)} s where ${b.keyRead!} and ${b.raw!} limit ${cap + 1}
    ) c) <= ${cap}`), sql` and `)})`;
  }

  /**
   * `pred` as the planner leaves unpriced: a flat half rather than an estimate over the column's
   * statistics, which costs a pattern clause milliseconds of planning. Only for a predicate asked of rows
   * already found by key, whose plan its selectivity cannot change. The same rows: null is false in a filter.
   */
  private static unpriced(pred: SQL): SQL {
    return sql`coalesce(${pred}, false)`;
  }

  /**
   * The letter of a set member `t` under `where`, its `date`, for a set larger than its page: one lookup by id, asked
   * as a range of one id, which the planner can neither hash nor merge, so the lookups stay a nested loop whatever the
   * set's estimate; costed over all their loops they read the primary key, where one lookup on its own reads the
   * index on id and account, half again its size (cold, 1,520 lookups and their rows read 2,354 blocks through the
   * primary key, 2,531 through the wider index). A page's own rows are read by that wider index after, so a set no
   * larger than its page is looked up there.
   */
  private static lookup(rel: SQL, where: SQL): SQL {
    return sql`(select m.date as date from ${rel} where m.id >= t.id and m.id <= t.id and ${SearchService.unpriced(where)})`;
  }

  /**
   * A bounded arm on the account-keyed word index, unfiltered. The newest K are asked (`pp`), and their
   * hits `h` say how many letters hold K matches: 1.5·K²/h are walked (`pw`) when that is at most
   * {@link SEARCH_WALK_NEED_CUTS} cuts, stopping at K. Short of K, the last cut of that bound
   * is asked too (`pf`): a word missing from the newest mail but dense by then is walked for over the
   * whole bound (`pb`). Still short, each branch's matches are read as a set (`ps`), one keyed index
   * read a term, never an OR inside one: a large set is walked against History newest first for at
   * most {@link SEARCH_SET_WALK_FACTOR} letters a member (`ph`), and when that walk or a small set
   * leaves K unfilled every member is dated, one lookup each (`pd`). With every branch a set, the newest
   * K are asked once each (`pz`, read only as far as asked), their newest few first: a word thin there
   * skips the walks for the set ({@link firstRead}), whose terms it has read. A branch without a set
   * reads its matches as {@link boundedRead} does. Every walk and lookup is under `where`.
   */
  private keyedRead(where: SQL, branches: readonly Branch[], k: number, key: SQL, newestOf: (n: number) => SQL, hit: SQL, matched: SQL): SQL {
    const minHits = Math.ceil((3 * k) / (2 * SEARCH_WALK_NEED_CUTS));
    const reach = SEARCH_WALK_NEED_CUTS * k;
    const history = sql`select m.id as id, m.date as date from ${this.letters} m where ${where} order by m.date desc nulls last, m.id desc`;
    const pw = sql`pw as (select w.id as id, w.date as date from (${history}
          limit (select case when h >= ${minHits} then (${3 * k * k} + 2 * h - 1) / (2 * h) else 0 end from pp)) w
        where ${hit} order by w.date desc nulls last, w.id desc limit ${k})`;
    if (!branches.every((b) => b.set !== undefined)) {
      return sql`(with pp as (select count(*) as h from (${newestOf(k)}) w where ${hit}), ${pw}
      select id, date, 0 as rank from pw where (select count(*) from pw) >= ${k}
      union all
      select id, date, 0 as rank from (${matched}) pm where (select count(*) from pw) < ${k})`;
    }
    const terms = branches.flatMap((b) => b.set!.map((t) => sql`select s.message_id as id from ${this.words} s where ${key} and ${t}`));
    const first = this.firstRead(k, sql`pz`, terms);
    // Thin: `pp` asks nothing, so `pw` walks nothing, `pf` is skipped and the set answers.
    const set = terms.map((_, i) => sql`select id from ${first.term(i)} where (select v from pr)`);
    const dated = SEARCH_SET_DATED_CUTS * k;
    return sql`(with pz as materialized (select ${hit} as h from (${newestOf(k)}) w), ${first.named},
      pp as (select count(*) as h from pz z where not ${first.thin} and z.h), ${pw},
      pq as (select (select count(*) from pw) < ${k} as v),
      pf as materialized (select count(*) as h from (${history}
          limit (select case when v and not ${first.thin} then ${k} else 0 end from pq) offset ${reach - k}) w where ${hit}),
      pb as (select w.id as id, w.date as date from (${history}
          limit (select case when h >= ${Math.ceil(k / SEARCH_PART_PROBE_SHARE)} then ${reach} else 0 end from pf)) w
        where ${hit} order by w.date desc nulls last, w.id desc limit ${k}),
      pr as (select (select v from pq) and (select count(*) from pb) < ${k} as v),
      ps as materialized (${sql.join(set, sql` union `)}),
      pn as (select count(*) as n from ps),
      ph as (select w.id as id, w.date as date from (${history}
          limit (select case when n >= ${dated} then ${SEARCH_SET_WALK_FACTOR} * n else 0 end from pn)) w
        where (w.id in (select id from ps)) is true order by w.date desc nulls last, w.id desc limit ${k}),
      pd as (select t.id as id, x.date as date from ps t
        cross join lateral (select m.date as date from messages m where m.id = t.id and ${where} offset 0) x
        where (select count(*) from ph) < ${k})
      select id, date, 0 as rank from pw where not (select v from pq)
      union all
      select id, date, 0 as rank from pb where (select v from pq) and not (select v from pr)
      union all
      select id, date, 0 as rank from ph where (select count(*) from ph) >= ${k}
      union all
      select id, date, 0 as rank from (select id, date from pd order by (date is null), date desc, id desc limit ${k}) d)`;
  }

  /**
   * A SET'S NEWEST `n` UNDER `where`, never joined: a join's plan rests on the set's estimate, and a
   * materialized set has no statistics of its rows (a term read under the word index's key is estimated
   * at a fraction of its size). `size` is a row whose `n` is the set's count where it is to be read, else 0. A set of
   * `n` or fewer (the answer whole), or one the caller knows to be small (`small`), is dated one lookup a member. A
   * larger one is read the way its own members lie, chosen before any read (`sv`) from the caller's `probe` (read only
   * for such a set): `h`, its members among the newest `newestOf` letters, `j`, among the
   * {@link SEARCH_SET_NEXT_CUTS} cuts after them, and `o`, among the oldest `oldestOf`. Dated whole, a set of 549 a
   * page's 200 were asked of had read 807 blocks cold where a walk meets the 200 within 30,131 letters.
   * A walk reads History in order, each letter asked whether it is a member (a hashed set), and is taken only where a
   * window inside its range saw members at a rate that puts what it is asked within {@link SEARCH_SET_RATE_FACTOR}
   * letters a member (the probe's `reach` where that is fewer): newest first for `n`, at the next letters' rate; oldest
   * first for every member the newest windows did not see, at the oldest letters' rate, where that is the shorter
   * estimate; or History whole newest first, where the account holds at most {@link SEARCH_SET_WHOLE_FACTOR} letters a
   * member (`letters`). Any other set is dated, as the base dates it on a large mailbox. One walk at most, bounded as it
   * is chosen, never by what it meets: at most {@link SEARCH_SET_WALK_MARGIN} times the letters its estimate assumed and
   * never past `reach` letters a member, History whole within its factor, and the members it did not meet are dated. So
   * no set read walks more than `reach` letters a member, or looks up more than one a member, however its members lie;
   * a deleted letter, whose document is kept until expunge, is a member no walk meets, read as one lookup that keeps
   * nothing. Walked to their answers, a set of one recent letter and the 1,499 oldest, or of the oldest 1,500 with one
   * deleted, had read all 240,000 letters where the base dated them.
   */
  private setRead(where: SQL, from: SQL, size: SQL, n: number, k: number, probe: SetProbe, small?: SQL): SQL {
    const few = n;
    const rel = folderWheres.has(where) ? sql`${this.letters} m left join folder_state fs on fs.message_id = m.id` : sql`${this.letters} m`;
    const member = (id: SQL): SQL => sql`(${id} in (select id from ${from})) is true`;
    const { reach, newestOf, oldestOf } = probe;
    // History newest or oldest first, within `limit` letters past `skip`, each asked whether it is a member.
    const walk = (order: SQL, limit: SQL, most: SQL, skip = 0): SQL => sql`select w.id as id, w.date as date from (select m.id as id, m.date as date
        from ${rel} where ${where} order by ${order} limit ${limit}${skip > 0 ? sql` offset ${skip}` : sql``}) w where ${member(sql`w.id`)} limit ${most}`;
    const newestFirst = sql`m.date desc nulls last, m.id desc`;
    const oldestFirst = sql`m.date asc nulls first, m.id asc`;
    const counted = (rows: SQL): SQL => sql`(select count(*) from (${rows}) c)`;
    // `a`: the set's size `s`, and its members among the newest letters (`h`), the next ones (`j`) and the oldest
    // (`o`). `b`: `t`, the members the newest windows did not see, and the letters a walk is estimated to take: `e1`
    // newest first for `n` at the next letters' rate, `e2` oldest first for `t` at the oldest letters'. `v` (`c`): 0
    // dates every member, 1 walks newest first, 3 History whole newest first, 2 oldest first. Each level is fenced
    // (`offset 0`): flattened, every expression below it is planned once a use.
    const margin = SEARCH_SET_WALK_MARGIN;
    const rate = Math.min(SEARCH_SET_RATE_FACTOR, reach);
    const nextOf = SEARCH_SET_NEXT_CUTS * k;
    const oldestLimit = sql`(select case when v = 2 then l else 0 end from sv)`;
    const oldestMost = sql`(select t from sv)`;
    const shared = probe.oldestRows;
    const oldestWalk = shared === undefined
      ? walk(oldestFirst, oldestLimit, oldestMost)
      : sql`select id, date from (
          select w.id, w.date from (select id, date from ${shared.rows}
            limit (select case when v = 2 and l <= ${shared.limit} then l else 0 end from sv)) w
          where ${member(sql`w.id`)}
          union all
          (${walk(oldestFirst, sql`(select case when v = 2 and l > ${shared.limit} then l else 0 end from sv)`, oldestMost)})
        ) o limit ${oldestMost}`;
    const oldestHeld = probe.oldest ?? counted(
      shared === undefined || oldestOf > shared.limit
        ? walk(oldestFirst, sql`${oldestOf}`, sql`${oldestOf}`)
        : sql`select w.id from (select id from ${shared.rows} limit ${oldestOf}) w where ${member(sql`w.id`)}`,
    );
    const nextHeld = probe.next ?? counted(walk(newestFirst, sql`${nextOf}`, sql`${nextOf}`, newestOf));
    const a = sql`select z.n as s, case when z.n > ${few} then ${probe.newest} end as h, case when z.n > ${few} then ${nextHeld} end as j,
        case when z.n > ${few} then ${oldestHeld} end as o
      from ${size} z offset 0`;
    const b = sql`select a.s, a.s - a.h - a.j as t, case when a.j > 0 then (${n * nextOf} + a.j - 1) / a.j end as e1,
        case when a.o > 0 then ((a.s - a.h - a.j) * ${oldestOf} + a.o - 1) / a.o end as e2
      from (${a}) a offset 0`;
    const whole = probe.letters === undefined ? sql`false` : sql`${Math.ceil(probe.letters)} <= ${SEARCH_SET_WHOLE_FACTOR} * b.s`;
    const newest = sql`b.e1 <= ${rate} * b.s`;
    const c = sql`select b.*, case when b.s <= ${few} then 0
          when b.t > 0 and b.e2 <= ${rate} * b.t and not coalesce(${newest} and b.e1 <= b.e2, false) then 2
          when ${whole} then 3 when ${newest} then 1 else 0 end as v
      from (${b}) b offset 0`;
    // The walks: oldest first (`su`) until every member the newest windows did not see is met, newest first (`sw`) for
    // `n`, each within `margin` times the letters it assumed (oldest first, the oldest window, which was read, and
    // `margin` times the letters it assumed past it) and never past `reach` a member (a case: the device store has no
    // `least`), or History whole within its factor. A walk not chosen is a limit of 0, which starts no read; the members
    // the chosen one did not meet are dated. The statement is planned each time it runs, and a page reading several sets
    // plans every set read in it.
    const bound = (x: SQL, members: SQL): SQL => sql`(case when ${x} <= ${reach} * ${members} then ${x} else ${reach} * ${members} end)`;
    const past = sql`(case when d.e2 <= ${oldestOf} then ${oldestOf} else ${oldestOf} + ${margin} * (d.e2 - ${oldestOf}) end)`;
    const met = (cte: string): SQL => sql`(select count(*) from ${sql.raw(cte)})`;
    // A member's date: a set no larger than its page on the index its rows are read by after, else on the primary key.
    const dated = (rows: SQL, spread: boolean): SQL => sql`select t.id as id, x.date as date from ${rows} t
          cross join lateral ${spread ? SearchService.lookup(rel, where) : sql`(select m.date as date from ${rel} where m.id = t.id and ${where} offset 0)`} x`;
    const tiny = small === undefined ? sql`false` : sql`coalesce(${small}, false)`;
    const unmet = sql`not ((t.id in (select id from su)) is true) and not ((t.id in (select id from sw)) is true)`;
    return sql`(with sv as materialized (select d.s as s, d.t as t, d.v as v,
          case d.v when 1 then ${bound(sql`${margin} * d.e1`, sql`d.s`)} when 2 then ${bound(past, sql`d.s`)} when 3 then ${SEARCH_SET_WHOLE_FACTOR} * d.s else 0 end as l
        from (${c}) d),
      su as materialized (${oldestWalk}),
      sw as materialized (${walk(newestFirst, sql`(select case when v in (1, 3) then l else 0 end from sv)`, sql`${n}`)})
      select id, date from (select id, date from su union all select id, date from sw
        union all
        ${dated(from, false)} where (${tiny} or (select s >= 1 and s <= ${few} from sv)) and ${unmet}
        union all
        ${dated(from, true)}
          where not ${tiny} and (select s > ${few} and (case v when 0 then true when 2 then ${met("su")} < s else ${met("sw")} < ${n} end) from sv)
            and ${unmet}) u
      order by (date is null), date desc, id desc limit ${n})`;
  }

  /** `after` holds for the message `id`: one document lookup, asked by itself. */
  private keeps(after: SQL, id: SQL): SQL {
    return sql`exists (select 1 from message_search s where s.message_id = ${id} and ${after} limit 1 offset 0)`;
  }

  /**
   * An arm that says it is cut apart from its count (`x`): the desktop's walk, and an arm held to an
   * excluded word ({@link boundedRead}'s row with no id), which may read fewer than K and still be cut.
   */
  private static capped(arm: Arm): boolean {
    return arm.local !== undefined || arm.branches.some((b) => b.after !== undefined || b.pos !== undefined);
  }

  /**
   * THE TYPO ARM'S NEWEST K, ranked. The newest K under the filters are asked first, and their hits
   * `h` say about how many messages hold K matches (K²/h): the walk reads them, each document asked
   * `walkPred` (the cheap condition, then the similarity), when that is at most
   * {@link SEARCH_TYPO_WALK_FACTOR} cuts and the mailbox has that many. Otherwise, or when the walk
   * holds fewer than K, the operator's matches are read off the trigram GIN and dated (`tm`). Either
   * answer is the newest K matches, and only those K are ranked. The newest
   * {@link SEARCH_FIRST_LETTERS} are asked first (`tf`): where they hold fewer guesses than a walk asks
   * for, and as few of the GIN's candidates (each costs the GIN's read a similarity), the guesses are
   * read off the GIN up to a page and one (`t0`), and a page or fewer is the arm, dated one lookup each,
   * the newest K never asked. A typo dense in the newest mail, or whose candidates are, never starts
   * that read, and the GIN is read once either way. Under a filter the guesses are joined to the filtered
   * letters instead, as the planner chooses: read first, the account's guesses had cost a broad typo under a
   * sender 15,192 buffers on 240,000 letters, where the sender's 40 letters cost 1,556.
   */
  private typoRead(
    where: SQL, b: Branch, { walkPred, candidate, similar, vectors, guesses }: NonNullable<Arm["typo"]>, k: number, letters?: number, stream?: FolderStream,
  ): SQL {
    // Under a folder the walks read the tier's walk of it, in its order ({@link folderStream}).
    const newestOf = (n: SQL | number): SQL => (stream === undefined
      ? sql`select m.id as id, m.date as date from ${this.letters} m left join folder_state fs on fs.message_id = m.id
      where ${where} order by m.date desc nulls last, m.id desc limit ${n}`
      : sql`select id, date from ${stream.rows} limit ${n}`);
    // Each walked message's document asked by itself (`offset 0`), so the walk streams in its order
    // and stops at K: joined, a mailbox inside the bound was read whole and sorted. `lower` once each.
    // The vectors only for an excluded word, which the walk then asks of the whole letter.
    const tsv = vectors ? sql`, s.head_tsv, s.text_tsv` : sql``;
    const doc = sql`(select s.account_id, s.terms, lower(s.terms) as t${tsv}
      from message_search s where s.message_id = w.id offset 0) s`;
    const asked = (n: number): SQL => sql`(${newestOf(n)}) w cross join lateral ${doc} where ${walkPred}`;
    const h = sql`(select h from tp)`;
    const need = sql`((${k * k} + ${h} - 1) / (case when ${h} > 0 then ${h} else 1 end))`;
    const dense = sql`${h} >= ${Math.ceil(k / SEARCH_TYPO_WALK_FACTOR)}
      and (select count(*) from (${newestOf(need)}) n) >= ${need}`;
    const walked = sql`select w.id as id, w.date as date from ${asked(SEARCH_TYPO_WALK_FACTOR * k)} and ${dense}${stream === undefined
      ? sql` order by w.date desc nulls last, w.id desc` : sql``} limit ${k}`;
    const rank = sql`(select ${b.rank} from message_search s where s.message_id = u.id)`;
    const guessesOf = sql`tg as materialized (select s.message_id as id from ${this.documents} s where ${guesses ?? b.pred})`;
    const parts = folderParts.get(where);
    if (stream !== undefined && parts !== undefined) {
      // UNDER A FOLDER the folder's newest K are asked first (`tp`), and the walk reads on past the folder walk's
      // bound (`past`) where the folder holds the letters it needs, as the catalog's letters estimate it at the rate
      // of those K in History: a common typo's guesses had cost a similarity each, 0.45 s for 77,000 on 240,000
      // letters. Short of K, the guesses are read off the GIN (`tg`), each asked its folder by key, and the folder's dated.
      const all = sql`(select id, date from ${stream.rows} union all select id, date from ${stream.past})`;
      const holds = letters === undefined
        ? sql`(select count(*) from (select 1 from ${stream.rows} limit ${need}) n) >= ${need}`
        : sql`(select count(*) * ${Math.ceil(letters)} / max(n) from (select n from ${stream.rows} limit ${k}) n) >= ${need}`;
      const deep = sql`${h} >= ${Math.ceil(k / SEARCH_TYPO_WALK_FACTOR)} and ${holds}`;
      const far = sql`select w.id as id, w.date as date from (select id, date from ${all} f limit ${SEARCH_TYPO_WALK_FACTOR * k}) w
        cross join lateral ${doc} where ${walkPred} and ${deep} limit ${k}`;
      const walking = sql`tp as (select count(*) as h from ${asked(k)}), tw as (${far})`;
      const indexed = sql`select id, date from tw where (select count(*) from tw) >= ${k}
        union all
        select id, date from (select t.id as id, x.date as date from tg t
          cross join lateral (select m.date as date from messages m where m.id = t.id and ${where} offset 0) x
          where (select count(*) from tw) < ${k} and ${parts.of(sql`t.id`)}
          order by (x.date is null), x.date desc, t.id desc limit ${k}) tm`;
      if (stream.sparse === undefined) {
        return sql`(with ${guessesOf}, ${walking} select u.id, u.date, ${rank} as rank from (${indexed}) u)`;
      }
      const { rows, complete, eligible } = stream.sparse;
      // A few guesses are cheaper to date individually. A broad typo can ask the small folder directly.
      const sparse = sql`(select v from sf)`;
      const direct = sql`select w.id, w.date from ${rows} w cross join lateral ${doc}
        where ${sparse} and ${walkPred} order by w.date desc nulls last, w.id desc limit ${k}`;
      return sql`(with ${guessesOf}, sf as materialized (
        select case when ${eligible} then case when (
          select count(*) from (select 1 from tg limit ${2 * k + 1}) t) > ${2 * k} then ${complete} else false end else false end as v),
        ${walking}
        select u.id, u.date, ${rank} as rank from (select id, date from (${direct}) d
          union all select id, date from (${indexed}) i where not ${sparse}) u)`;
    }
    if (filteredWheres.has(where)) {
      // A selective filter usually makes the history probe cheap. An upper cutoff can make it
      // cross thousands of newer letters, so let a small guess set skip it. The fallback reuses
      // the same guess set and chooses how to date its matches.
      const guessesFirst = upperDateWheres.has(where);
      const cap = SEARCH_DATED_TYPO_INDEX_CUTS * k;
      const tg = guessesFirst ? sql`${guessesOf}, ` : sql``;
      const probe = guessesFirst
        ? sql`and (select count(*) from (select id from tg limit ${cap + 1}) g) > ${cap}`
        : sql``;
      const read = guessesFirst
        ? this.setRead(where, sql`tg`, sql`(select count(*) as n from tg where (select count(*) from tw) < ${k})`, k, k, {
          newest: h, newestOf: k, oldestOf: k + SEARCH_SET_NEXT_CUTS * k, reach: SEARCH_DATED_TYPO_WALK_FACTOR,
          ...(letters === undefined ? {} : { letters }),
        })
        : sql`select m.id as id, m.date as date ${this.from} where ${where} and ${b.pred}
          order by (m.date is null), m.date desc, m.id desc limit ${k}`;
      return sql`(with ${tg}tp as (select count(*) as h from ${asked(k)} ${probe}), tw as (${walked})
      select u.id, u.date, ${rank} as rank from (
        select id, date from tw where (select count(*) from tw) >= ${k}
        union all
        select id, date from (${read}) tm where (select count(*) from tw) < ${k}) u)`;
    }
    const page = Math.ceil(k / SEARCH_ARM_FACTOR);
    const sparse = Math.ceil((3 * SEARCH_FIRST_LETTERS) / (2 * SEARCH_WALK_NEED_CUTS));
    const thin = sql`(select h from tf) < ${sparse} and (select c from tf) < ${sparse}`;
    const few = sql`(select v from ta)`;
    const dated = (from: SQL): SQL => sql`select t.id as id, x.date as date from ${from} t
        cross join lateral (select m.date as date from messages m left join folder_state fs on fs.message_id = m.id where m.id = t.id and ${where} offset 0) x`;
    // The newest K are asked once each (`tz`: a candidate `c`, then a guess `h`; read only as far as asked):
    // the newest few first (`tf`), all K once the guesses are not few (`tp`). The guesses are read off the
    // GIN once (`tg`): a page and one of them first (`t0`), every one when the walk falls short (`tm`). One
    // `<%` clause, its word a run-time value: the planner prices a typed one over the column's statistics, 5-13 ms here.
    // Materialized, so planned for all its rows (the GIN, never a walk of the account's index that a limit
    // makes look cheap) and run only as far as it is read.
    return sql`(with tz as materialized (select z.c as c, case when z.c then ${similar} else false end as h
        from (${newestOf(k)}) w left join lateral ${doc} on true cross join lateral (select ${candidate} as c) z),
      tf as materialized (select count(*) filter (where z.h) as h, count(*) filter (where z.c) as c
        from (select h, c from tz limit ${SEARCH_FIRST_LETTERS}) z),
      ${guessesOf},
      t0 as materialized (select id from tg where ${thin} limit ${page + 1}),
      ta as materialized (select ${thin} and (select count(*) from t0) <= ${page} as v),
      tp as (select count(*) as h from tz z where not ${few} and z.h), tw as (${walked}),
      te as (${dated(sql`t0`)} where ${few}),
      tn as (select count(*) as n from tg where (select count(*) from tw) < ${k} and not ${few}),
      tm as (${this.setRead(where, sql`tg`, sql`tn`, k, k, {
        newest: sql`(select h from tp)`, newestOf: k, oldestOf: k + SEARCH_SET_NEXT_CUTS * k, reach: SEARCH_SET_READ_WALK_FACTOR,
        ...(letters === undefined ? {} : { letters }) })})
      select u.id, u.date, ${rank} as rank from (
        select id, date from tw where (select count(*) from tw) >= ${k}
        union all
        select id, date from tm
        union all
        select id, date from te) u)`;
  }

  /**
   * A TIER'S LETTERS UNDER A FOLDER, newest first, as one walk of History every walking arm reads (`pre` + `fl`):
   * materialized, so read once and only as far as the arm that reads furthest asks. Each letter is asked its
   * folder by key. The walk reads at most {@link FOLDER_HISTORY_CUTS} cuts of History (`fc` says it was cut there).
   * Only on the server, where a bounded or typo arm reads it.
   */
  private folderStream(d: Dialect, where: SQL, arms: readonly Arm[], k: number, pre: string, inherited?: FolderStream["sparse"]): { named: SQL; at: FolderStream } | null {
    const parts = folderParts.get(where);
    if (parts === undefined || d.name !== "pg" || !arms.some((a) => a.local === undefined && (a.typo !== undefined || a.bounded === true))) return null;
    const rows = sql.raw(pre + "fl");
    const cut = sql.raw(pre + "fc");
    const past = sql.raw(pre + "fx");
    const most = FOLDER_HISTORY_CUTS * k;
    const sparse = parts.dense || parts.name === "INBOX" || !arms.some((a) => a.key !== undefined) ? null : this.sparseFolder(parts, pre);
    const order = sql`m.date desc nulls last, m.id desc`;
    const history = sql`select m.id as id, m.date as date from ${this.letters} m where ${parts.rest} order by ${order}`;
    const edge = sql.raw(pre + "fe");
    const boundary = sparse === null ? sql`` : sql`
      ${edge} as materialized (${history} limit (case when ${sparse.at.complete} then 1 else 0 end) offset ${most - 1}), `;
    const recent = sparse === null ? sql`` : sql`
      union all select id, date, 0 as n from (
        select f.id, f.date from ${sparse.at.rows} f where not exists (
          select 1 from ${edge} e where f.date < e.date or (f.date is null and e.date is not null)
            or (f.date is not distinct from e.date and f.id < e.id))
        order by f.date desc nulls last, f.id desc) f`;
    const candidates = inherited ?? sparse?.at;
    const historyLimit = sparse === null ? sql`${most}` : sql`(case when ${sparse.at.complete} then 0 else ${most} end)`;
    return {
      named: sql`${sparse?.named ?? sql``}${boundary}${rows} as materialized (select w.id as id, w.date as date, w.n as n from (select m.id as id, m.date as date,
          row_number() over (order by ${order}) as n from ${this.letters} m where ${parts.rest} order by ${order} limit ${historyLimit}) w where ${parts.of(sql`w.id`)}${recent}),
        ${cut} as materialized (select exists (select 1 from (${history} limit 1 offset ${most}) x) as v),
        ${past} as materialized (select w.id as id, w.date as date from (${history} offset ${most}) w where ${parts.of(sql`w.id`)})`,
      at: { rows, cut: sql`(select v from ${cut})`, past, ...(candidates === undefined ? {} : { sparse: candidates }) },
    };
  }

  /** Collect a small folder by its current filing state and the locator fallback. */
  private sparseFolder(parts: NonNullable<ReturnType<typeof folderParts.get>>, pre: string): { named: SQL; at: NonNullable<FolderStream["sparse"]> } {
    const probe = sql.raw(pre + "fp");
    const ids = sql.raw(pre + "fi");
    const rows = sql.raw(pre + "fd");
    const stored = sql`f.account_id = ${parts.accountId} and f.desired_folder = ${parts.name} and f.desired_folder <> 'INBOX'`;
    const eligible = sql`(select v from ${probe})`;
    const complete = sql`(${eligible} and (select count(*) <= ${SPARSE_FOLDER_LIMIT} from ${ids}))`;
    return {
      // A UUID range probes one thirty-second of the index. The full cap still decides whether the set is complete.
      named: sql`${probe} as materialized (select count(*) < 200 as v from (
        select 1 from folder_state f where ${stored} and f.message_id < '08000000-0000-0000-0000-000000000000' limit 200) f),
      ${ids} as materialized (
        (select f.message_id as id from folder_state f where ${eligible} and ${stored} limit ${SPARSE_FOLDER_LIMIT + 1})
        union all
        (select m.id from ${this.letters} m where ${eligible} and ${parts.rest} and m.native_locator->>'folder' = ${parts.name}
          and m.native_locator->>'folder' <> 'INBOX'
          and not exists (select 1 from folder_state f where f.message_id = m.id)
          limit ${SPARSE_FOLDER_LIMIT + 1})
        limit ${SPARSE_FOLDER_LIMIT + 1}),
      ${rows} as materialized (select f.id, x.date from ${ids} f cross join lateral
        (select m.date from ${this.letters} m where m.id = f.id and ${parts.rest} offset 0) x where ${complete}), `,
      at: { rows, complete, eligible },
    };
  }

  private static exclusionWalkPredicates(branches: readonly Branch[], docOf: (b: Branch) => SQL, checked?: SQL): SQL[] {
    // A group's indexed branch is inside its held branch, which the walk already asks.
    const inside = (b: Branch): boolean => b.after === undefined && b.pos !== undefined
      && branches.some((other) => other.after !== undefined && other.pos === b.pos);
    return branches.filter((b) => !inside(b)).map((b) => b.after === undefined || b.after === checked ? docOf(b) : sql`(${docOf(b)} and ${b.after})`);
  }

  /** Exact and part words ask the same recent documents when both arms have an exclusion. */
  private sharedExclusionWalk(where: SQL, arms: readonly Arm[], k: number, pre: string): { named: SQL; rows: Map<Arm, ExclusionWalk>; oldest: OrderedRows } | null {
    if (filteredWheres.has(where)) return null;
    const text = arms.find((a) => a.name === "text");
    if (!text || text.branches[0]?.after !== undefined) return null;
    // A group of several words has both an indexed branch and the same group across the
    // letter. Its exact and prefix reads may both continue past the first recent rows.
    const [whole, letter] = text.branches;
    const paired = text.branches.length === 2 && whole?.pos !== undefined
      && whole.pos === letter?.pos && letter.after !== undefined;
    if (text.branches.length !== 1 && !paired) return null;
    const held = arms.filter((a) => a.bounded && a.key !== undefined &&
      a.branches.some((b) => b.after !== undefined || b.pos !== undefined) && a.branches.every((b) => b.raw !== undefined));
    if (held.length < 2) return null;
    const name = sql.raw(pre + "ew");
    // Apply the common exclusion before asking either positive question. Otherwise a
    // frequent excluded word makes us fetch the same body vector for every operand.
    const checked = paired && held.every((a) => a.branches.every((b) =>
      b.after === letter.after || b === whole)) ? letter.after : undefined;
    const flags = held.map((a, i) => ({
      arm: a,
      column: sql.raw("f" + String(i)),
      pred: sql`(${sql.join(SearchService.exclusionWalkPredicates(a.branches, (b) => b.raw!, checked), sql` or `)})`,
    }));
    const select = sql.join(flags.map(({ column, pred }) => sql`${pred} as ${column}`), sql`, `);
    // Exclusion arms can date candidates at the same end of History. Share their
    // ordered prefix so a second arm can reuse the rows the first one has already read.
    const oldest = { rows: sql.raw(pre + "exclusion_oldest"), limit: SEARCH_EXCLUSION_WALK_FACTOR * k };
    const recent = SEARCH_PART_WALK_FACTOR * k;
    const extent = paired ? SEARCH_EXCLUSION_WALK_FACTOR * k : recent;
    const named = sql`${name} as materialized (select w.id, w.date, h.* from (
      select m.id, m.date from ${this.letters} m where ${where} order by m.date desc nulls last, m.id desc
      limit ${extent}) w left join lateral (
      select ${select} from message_search s where s.message_id = w.id${checked ? sql` and ${checked}` : sql``} offset 0) h on true),
      ${oldest.rows} as materialized (select m.id, m.date from ${this.letters} m where ${where}
        order by m.date asc nulls first, m.id asc limit ${oldest.limit})`;
    // Slice before filtering. Even a missing document occupies one place in the walk.
    const rows = new Map<Arm, ExclusionWalk>();
    for (const { arm, column } of flags) {
      const scan = sql`select id, date, ${column} as kept from ${name}`;
      rows.set(arm, paired
        ? { recent: sql`${scan} limit ${recent}`, deeper: sql`${scan} offset ${recent}` }
        : { recent: scan });
    }
    return { named, rows, oldest };
  }

  /** The union of every branch's id set — what `total` and the facets count over. */
  private unionSql(where: SQL, arms: readonly Arm[]): SQL {
    const selects = arms.flatMap((a) => a.branches)
      .map((b) => sql`select m.id as id ${this.from} where ${where} and ${b.pred}${b.after ? sql` and ${b.after}` : sql``}`);
    return sql.join(selects, sql` union `);
  }

  /**
   * One tier's arms as the named statements `a0…` cut at K, their `(id, r)` rows and each one's
   * size (named apart: positional rows collapse same-named columns on the server's driver). The
   * typo tier ranks its newest K only: every candidate costs one similarity, and the tier is a
   * guess list, where the closest recent guesses are the useful ones.
   */
  private fusedArms(
    d: Dialect, where: SQL, arms: readonly Arm[], tier: SearchTier, limit: number,
    opts: { prefix?: string; gate?: SQL; sparse?: FolderStream["sparse"]; widen?: number } = {},
  ): { k: number; named: SQL; all: SQL; sizes: SQL[]; sizeNames: string[]; cutRow: SQL; denseFolder?: SQL; sparse?: FolderStream["sparse"] } {
    // A grouped page's arms keep more ({@link GROUPED_ARM_WIDEN}); the ranked window stays the page's.
    const k = SEARCH_ARM_FACTOR * limit * (opts.widen ?? 1);
    const window = tier === "similar" ? k : SEARCH_RANK_WINDOW_FACTOR * limit;
    const pre = opts.prefix ?? "";
    const walkName = sql.raw(pre + "lwalk");
    const walking = arms.some((x) => x.local);
    // A local arm's rows of the one shared walk ({@link sharedWalk}), newest first, at its cut.
    const walkOf = (i: number): SQL => sql`select id, date, ${sql.raw("r" + String(i))} as rank from ${walkName}
      where ${sql.raw("f" + String(i))} order by date desc nulls last, id desc limit ${arms[i]!.ranked ? window : k}`;
    const a = (i: number): SQL => sql.raw(pre + "a" + String(i));
    // A part arm beside the text arm walks on only while the text arm, named before it, is short of K.
    const text = arms.findIndex((x) => x.name === "text");
    const spare = text < 0 ? undefined : sql`(select count(id) from ${a(text)}) >= ${k}`;
    const stream = this.folderStream(d, where, arms, k, pre, opts.sparse);
    const exclusion = this.sharedExclusionWalk(where, arms, k, pre);
    const armSqls = arms.map((x, i) => this.armSql(where, x, k, window, x.local ? walkOf(i) : undefined,
      x.besideText && i > text ? spare : undefined, stream?.at, exclusion?.rows.get(x), exclusion?.oldest));
    const sizeNames = armSqls.map((_, i) => pre + "n" + String(i));
    // A gated arm is counted only when its gate holds, so a count never starts the arm either.
    // A local arm whose walk fell short counts as cut ({@link localRead}'s `x`), as does an arm an
    // exclusion cut short ({@link armSql}'s and {@link boundedRead}'s).
    const held = (i: number): SQL => (SearchService.capped(arms[i]!) ? sql`(select count(id) + ${k} * coalesce(max(x), 0) from ${a(i)})`
      : sql`(select count(*) from ${a(i)})`);
    const size = (i: number): SQL => (opts.gate === undefined ? held(i)
      : sql`(case when ${opts.gate} then ${held(i)} else 0 end)`);
    return {
      k,
      named: sql.join([
        ...(stream === null ? [] : [stream.named]),
        ...(exclusion === null ? [] : [exclusion.named]),
        ...(walking ? [sql`${walkName} as (${this.sharedWalk(where, arms, k)})`] : []),
        ...armSqls.map((x, i) => sql`${a(i)} as (${x})`),
      ], sql`, `),
      // Each row carries the date its arm read, so the fused candidates are ordered without being
      // looked up again: one read of a message per candidate, a disk read each on a cold page.
      all: sql.join(armSqls.map((_, i) => sql`select id, date, r from ${a(i)}${SearchService.capped(arms[i]!) ? sql` where id is not null` : sql``}`), sql` union all `),
      sizes: armSqls.map((_, i) => sql`${d.castInt(size(i))} as ${sql.raw(sizeNames[i]!)}`),
      sizeNames,
      ...(stream?.at.sparse === undefined ? {} : { sparse: stream.at.sparse, denseFolder: sql`not ${stream.at.sparse.eligible}` }),
      // Some arm says it is cut apart from its rows: it may be cut with no row at all.
      cutRow: sql.join([sql`false`, ...armSqls.flatMap((_, i) => (SearchService.capped(arms[i]!) ? [sql`exists (select 1 from ${a(i)} where x = 1)`] : []))], sql` or `),
    };
  }

  /**
   * ONE PAGE — the first response, with nothing counted on its path. Relevance: the arms' top-K,
   * fused by reciprocal rank and paged by `(score, date, id)`. A chosen order: the union of the
   * arms' predicates, walked by its own keyset. The tier is the exact tier unless it has no row.
   */
  async page(ctx: ServiceContext, opts: SearchOptions): Promise<SearchPage> {
    const asked = SearchService.wordless(opts);
    if (asked !== null) return this.filterPage(ctx, opts, asked);
    const q = SearchService.termOf(opts.q);
    if (!q) return { items: [], tier: "exact", nextCursor: null, bounded: false, candidates: 0, cut: false };
    const limit = SearchService.pageOf(opts.limit);
    const sort: SearchSort = opts.sort ?? "relevance";
    const grouped = opts.group === "conversation";
    const asked0 = cursorOfGrouping(opts.cursor ? decodeCursor(opts.cursor) : null, grouped);
    // Page one asked again (`a`): read from the start, the split way; a file name's page one too, so an exact miss
    // reads its typo tier under that tier's own limit, never a long scan inside the page's one statement.
    const again = asked0?.a === 1;
    const split = again || SearchService.fileNameShaped(q);
    const cursor = again ? null : asked0;
    const d = dialect(ctx.db);
    const where = this.whereSql(d, ctx.accountId, opts.filters ?? {});
    const folder = folderParts.get(where);
    if (folder !== undefined && (denseFolderHints.get(poolKeyOf(ctx.db))?.get(folderHintKey(ctx.accountId, folder.name)) ?? 0) > performance.now()) {
      folderParts.set(where, { ...folder, dense: true });
    }

    // ONE session for the page: its settings and the marker, the tier's rows joined into their
    // DTOs, and the typo tier in the same transaction when the exact tier is empty — on Postgres
    // in the same statement ({@link firstRelevancePage}), unless page one is read the split way.
    // Every statement is held to the page's limit on a pooled store; the typo tier read on its own to its own.
    let exactEmpty = false;
    const bounded0 = this.bounds(d);
    let read: { tier: SearchTier; got: TierRows } & Coverage;
    try {
      read = await this.session(ctx, d, async (db, built) => {
        if (cursor === null && sort === "relevance" && d.name === "pg" && !split) {
          return this.firstRelevancePage(ctx, db, d, q, where, limit, built, grouped);
        }
        let t: SearchTier = cursor?.t ?? "exact";
        let rows = await this.pageRows(ctx, db, d, q, t, where, sort, limit, cursor, built, grouped);
        // The typo tier only when the exact tier is truly empty: never beside a cursor, and a cut exact
        // tier with no row stays exact.
        if (cursor === null && t === "exact" && rows.items.length === 0 && rows.next === null
          && !(await this.cutEmpty(ctx, db, d, q, where, limit, built, grouped))) {
          exactEmpty = true;
          ctx.searchSupersede?.check();
          const lower = bounded0 ? d.search.searchSession({ typoThreshold: FUZZY_THRESHOLD, statementTimeoutMs: SEARCH_SIMILAR_TIMEOUT_MS }) : null;
          if (lower !== null) await d.exec(db, lower);
          t = "similar";
          rows = await this.pageRows(ctx, db, d, q, t, where, sort, limit, null, built, grouped);
        }
        return { tier: t, got: rows };
      }, false, bounded0 ? SEARCH_PAGE_TIMEOUT_MS : undefined);
    } catch (err) {
      // The exact tier answered empty and the typo tier ran out of its time: the exact tier's answer, said so.
      if (exactEmpty && isStatementTimeout(err)) {
        return { items: [], tier: "exact", nextCursor: null, bounded: false, candidates: 0, cut: false, partial: "time" };
      }
      throw err;
    }
    const { tier, got, importing } = read;
    const items = got.items;
    const nextCursor = got.next === null ? null : encodeCursor({ ...got.next, t: tier, ...(grouped ? { g: 1 } : {}) } as SearchCursor);
    const bounded = sort === "relevance" && nextCursor === null && got.cut;
    return {
      items, tier, nextCursor, bounded, candidates: got.candidates, cut: got.cut,
      ...(got.conversations !== undefined ? { conversations: got.conversations } : {}), ...(importing ? { importing } : {}),
    };
  }

  /**
   * A GROUPED PAGE'S RELEVANCE ROWS over the fused candidates `fused` (`id, date, score[, t]`): each conversation's
   * best-scoring member (then the newer, then the higher id), its members among the candidates (`matched`) and its
   * conversation key; `fused` the candidates, `convs` their conversations. The fused set does not
   * depend on the cursor, so a conversation's member is the same on every page; `after` is asked of that member.
   * `cols` are the caller's further columns (scalars over its named statements), kept in its order. The page's rows
   * are materialized on the server, read once however the page's join rescans them ({@link foldedRows}).
   */
  private groupedRelevance(d: Dialect, accountId: string, fused: SQL, opts: {
    tiered: boolean; cols: readonly SQL[]; after: SQL | null; limit: number;
  }): SQL {
    const part = opts.tiered ? sql`f.t, ` : sql``;
    const conv = searchConversationKeySql(d, sql`mt.thread_id`, sql`mt.id`, sql`coalesce(fx.desired_folder, mt.native_locator->>'folder', 'INBOX')`);
    const tier = opts.tiered ? sql`, g.t as t` : sql``;
    const shown = opts.tiered ? sql` where t < 2` : sql``;
    const firsts = opts.tiered ? sql` where t < 2 and rn = 1` : sql` where rn = 1`;
    return sql`
      gf as (select f.id as id, f.date as date, f.score as score${opts.tiered ? sql`, f.t as t` : sql``}, ${conv} as conv,
          row_number() over (partition by ${part}${conv} order by f.score desc, f.date desc nulls last, f.id desc) as rn,
          count(*) over (partition by ${part}${conv}) as matched
        from ${fused} f join ${this.letters} mt on mt.id = f.id and mt.account_id = ${accountId}
        left join folder_state fx on fx.message_id = mt.id),
      gq ${d.name === "pg" ? sql`as materialized` : sql`as`} (
        select g.id as id, g.score as score${tier}, ${d.castInt(sql`(select count(*) from gf${shown})`)} as fused,
          ${d.castInt(sql`(select count(*) from gf${firsts})`)} as convs,
          ${opts.cols.length > 0 ? sql`${sql.join([...opts.cols], sql`, `)}, ` : sql``}${d.castInt(sql`g.matched`)} as matched, g.conv as conv, g.date as date
        from gf g
        where g.rn = 1${opts.after === null ? sql`` : sql` and ${opts.after}`}
        order by g.score desc, g.date desc nulls last, g.id desc
        limit ${opts.limit + 1})
      select * from gq`;
  }

  /** A grouped row's DTO with its conversation, read off the page row's `matched` and `conv` keys at `at`. */
  private static withConversation(dto: MessageDTO, keys: readonly unknown[], at: number): SearchItem {
    const conversation: SearchConversation = { key: String(keys[at + 1]), matched: Math.max(1, Number(keys[at] ?? 1)) };
    return { ...dto, conversation };
  }

  /**
   * THE FIRST RELEVANCE PAGE AND ITS TYPO TIER AS ONE STATEMENT, for a store where a statement is
   * a round trip: the typo arms sit behind a count of the exact tier's fused rows, which Postgres
   * plans as a one-time filter, so they never start when the exact tier answers and a closest-
   * words page costs the round trips of an exact one. No row at all answers as the typo tier,
   * unless an exact arm says it is cut with no row ({@link fusedArms}' `cutRow`: every newest match
   * held an excluded word): then no guess is read, and the answer is the exact tier, cut and empty,
   * so the count and the date orders read on. Its marker row (`t` 2) is the newest message under the
   * filters, which the materializing join keeps, and is never shown.
   */
  private async firstRelevancePage(
    ctx: ServiceContext, db: unknown, d: Dialect, q: string, where: SQL, limit: number, built: StoreFacts, grouped = false,
  ): Promise<{ tier: SearchTier; got: TierRows }> {
    const empty = sql`(select count(*) from fused_e) = 0`;
    const widen = grouped ? { widen: GROUPED_ARM_WIDEN } : {};
    const e = this.fusedArms(d, where, this.arms(ctx, d, q, "exact", built), "exact", limit, widen);
    const none = sql`${empty} and not (${e.cutRow})`;
    const s = this.fusedArms(d, where, this.arms(ctx, d, q, "similar", built), "similar", limit, { prefix: "s", gate: none, ...widen, ...(e.sparse ? { sparse: e.sparse } : {}) });
    const sizeCount = e.sizes.length + s.sizes.length;
    const dense = e.denseFolder === undefined ? sql`` : sql`, ${e.denseFolder} as dense_folder`;
    const marker = sql`select m.id as id, m.date as date, 0 as score, 2 as t from ${this.letters} m left join folder_state fs on fs.message_id = m.id
      where ${where} and ${empty} and (${e.cutRow}) order by m.date desc nulls last, m.id desc limit 1`;
    const score = d.castInt(sql`sum(${sql.raw(String(RRF_SCALE))} / (${sql.raw(String(RRF_K))} + r))`);
    const fusedNamed = sql`
      with ${e.named}, fused_e as (select id, date, ${score} as score from (${e.all}) x group by id, date),
      ${s.named}, fused_s as (select id, date, ${score} as score from (${s.all}) x where ${none} group by id, date),
      fused as (select id, date, score, 0 as t from fused_e union all select id, date, score, 1 as t from fused_s
        union all select id, date, score, t from (${marker}) mk)`;
    const keys = ["score", "t", "fused", ...e.sizeNames, ...s.sizeNames, ...(e.denseFolder ? ["dense_folder"] : [])];
    const rows = await materializePage(db as Db, ctx.accountId, {
      rows: grouped
        ? sql`${fusedNamed}, ${this.groupedRelevance(d, ctx.accountId, sql`fused`, {
          tiered: true, after: null, limit,
          cols: [...e.sizes, ...s.sizes, ...(e.denseFolder === undefined ? [] : [sql`${e.denseFolder} as dense_folder`])],
        })}`
        : sql`${fusedNamed}
      select f.id as id, f.score as score, f.t as t, ${d.castInt(sql`(select count(*) from fused where t < 2)`)} as fused,
        ${sql.join([...e.sizes, ...s.sizes], sql`, `)}${dense}
      from fused f
      order by f.score desc, f.date desc nulls last, f.id desc
      limit ${limit + 1}`,
      keys: grouped ? [...keys, "matched", "conv", "convs"] : keys,
      order: sql`p.score desc, ${messages.date} desc nulls last, ${messages.id} desc`,
    }, dtoOf(ctx));
    const folder = folderParts.get(where);
    if (folder !== undefined && e.denseFolder !== undefined && rows[0]?.keys[3 + sizeCount] === true) {
      rememberFolderSize(ctx, folder.name, true);
    }
    if (rows.length > 0 && Number(rows[0]!.keys[1]) === 2) {
      return { tier: "exact", got: { items: [], next: null, cut: true, candidates: 0 } };
    }
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const tier: SearchTier = rows.length > 0 && Number(rows[0]!.keys[1]) === 0 ? "exact" : "similar";
    const sizes = (rows[0]?.keys ?? []).slice(3, 3 + sizeCount).map((n) => Number(n));
    const own = tier === "exact" ? sizes.slice(0, e.sizes.length) : sizes.slice(e.sizes.length);
    return {
      tier,
      got: {
        items: page.map((r) => (grouped ? SearchService.withConversation(r.dto, r.keys, keys.length) : r.dto)),
        next: rows.length > limit && last ? { k: "r", s: Number(last.keys[0]), d: millisOf(last.dto.date), i: last.dto.id } : null,
        cut: own.some((n) => n >= e.k),
        candidates: Number(rows[0]?.keys[2] ?? 0),
        ...(grouped ? { conversations: Number(rows[0]?.keys[keys.length + 2] ?? 0) } : {}),
      },
    };
  }

  /**
   * Is the exact tier, read as the first relevance page reads it at `limit`, cut with no row
   * ({@link fusedArms}' `cutRow`)? Asked only once the exact tier holds nothing, so every answer —
   * a page in any order, the estimate, the summary — stays in the tier the first page answers in.
   */
  private async cutEmpty(
    ctx: ServiceContext, db: unknown, d: Dialect, q: string, where: SQL, limit: number, built: StoreFacts, grouped = false,
  ): Promise<boolean> {
    const e = this.fusedArms(d, where, this.arms(ctx, d, q, "exact", built), "exact", limit, grouped ? { widen: GROUPED_ARM_WIDEN } : {});
    const [row] = await d.exec(db, sql`with ${e.named} select case when ${e.cutRow} then 1 else 0 end as c`);
    return Number(row?.[0] ?? 0) === 1;
  }

  /**
   * The rows of one page of one tier as their DTOs, and the cursor after them — the tier's
   * statement is the source the materializing read joins, so the page is ONE statement on `db`.
   */
  private async pageRows(
    ctx: ServiceContext, db: unknown, d: Dialect, q: string, tier: SearchTier, where: SQL,
    sort: SearchSort, limit: number, cursor: SearchCursor | null, built: StoreFacts, grouped = false,
  ): Promise<TierRows> {
    const arms = this.arms(ctx, d, q, tier, built);
    // The page's arms read newest first off the History index or their own GIN — never a table
    // scan, which the planner picks for a word in a large share of the store (it does not price
    // the per-row vector read), so the page runs in the session that prices the scan out.
    const read = (source: MaterializeSource) => materializePage(db as Db, ctx.accountId, source, dtoOf(ctx));
    const dateOf = (dto: MessageDTO): number | null => millisOf(dto.date);
    if (sort === "relevance") {
      if (cursor !== null && cursor.k !== "r") throw new ServiceError("validation_failed", 400, "cursor belongs to another order");
      const { k, named, all, sizes } = this.fusedArms(d, where, arms, tier, limit, grouped ? { widen: GROUPED_ARM_WIDEN } : {});
      const past = (a: string): SQL | null => (cursor === null ? null
        : sql`(${sql.raw(a)}.score < ${cursor.s} or (${sql.raw(a)}.score = ${cursor.s} and ${afterDateDesc(d, cursor.d, cursor.i, sql.raw(`${a}.id`), sql.raw(`${a}.date`))}))`);
      const fused = sql`
        with ${named},
        fused as (select id, date, ${d.castInt(sql`sum(${sql.raw(String(RRF_SCALE))} / (${sql.raw(String(RRF_K))} + r))`)} as score from (${all}) x group by id, date)`;
      const sizeKeys = sizes.map((_, i) => "n" + String(i));
      const keys = ["score", "fused", ...sizeKeys];
      const after = past("f");
      const rows = await read({
        rows: grouped
          ? sql`${fused}, ${this.groupedRelevance(d, ctx.accountId, sql`fused`, { tiered: false, cols: sizes, after: past("g"), limit })}`
          : sql`${fused}
        select f.id as id, f.score as score, ${d.castInt(sql`(select count(*) from fused)`)} as fused, ${sql.join(sizes, sql`, `)}
        from fused f
        ${after === null ? sql`` : sql`where ${after}`}
        order by f.score desc, f.date desc nulls last, f.id desc
        limit ${limit + 1}`,
        keys: grouped ? [...keys, "matched", "conv", "convs"] : keys,
        order: sql`p.score desc, ${messages.date} desc nulls last, ${messages.id} desc`,
      });
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const sizesOf = (rows[0]?.keys ?? []).slice(2, 2 + sizes.length).map((n) => Number(n));
      const cut = sizesOf.some((n) => n >= k);
      const candidates = Number(rows[0]?.keys[1] ?? 0);
      return {
        items: page.map((r) => (grouped ? SearchService.withConversation(r.dto, r.keys, keys.length) : r.dto)),
        next: rows.length > limit && last ? { k: "r", s: Number(last.keys[0]), d: dateOf(last.dto), i: last.dto.id } : null,
        cut, candidates,
        ...(grouped ? { conversations: Number(rows[0]?.keys[keys.length + 2] ?? 0) } : {}),
      };
    }
    if (cursor !== null && (cursor.k !== "o" || cursor.o !== sort)) {
      throw new ServiceError("validation_failed", 400, "cursor belongs to another order");
    }
    const c = cursor as OrderedCursor | null;
    // Newest first reads within a bound on the server where it lists exactly the rows every match
    // read whole lists: a query with no excluded word ({@link newestPage}). Every other order, and
    // newest first beside an excluded word, reads every match ({@link orderedPage}).
    const pageOf = (from: OrderedCursor | null, n: number) => (sort === "date_desc" && this.bounds(d) && !arms.some((a) => SearchService.capped(a))
      ? this.newestPage(d, where, this.whereSql(d, ctx.accountId, {}), arms, n, from)
      : this.orderedPage(d, where, arms, sort, n, from));
    const orderOf = (key: SQL | null): SQL => (sort === "date_asc" ? sql`${messages.date} asc nulls last, ${messages.id} asc`
      : key === null ? sql`${messages.date} desc nulls last, ${messages.id} desc`
      : sql`p.k asc, ${messages.date} desc nulls last, ${messages.id} desc`);
    if (grouped) return this.groupedOrdered(ctx, read, d, where, arms, sort, limit, c, pageOf, orderOf);
    const { statement, key } = pageOf(c, limit);
    const order = orderOf(key);
    const rows = await read({ rows: statement, keys: ["k"], order });
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => r.dto),
      next: rows.length > limit && last
        ? { k: "o", o: sort, x: key === null ? null : String(last.keys[0] ?? ""), d: dateOf(last.dto), i: last.dto.id }
        : null,
      // A date order walks the whole match set, so its page says nothing about the count.
      cut: true,
      candidates: page.length,
    };
  }

  /**
   * A GROUPED PAGE IN A DATE ORDER: the order's own page read as it always is, {@link GROUPED_READ_FACTOR} pages'
   * worth, then each letter read is shown only where no other member of its conversation that the filters and the
   * words keep comes before it in the order ({@link foldedRows}), so a conversation stands at its first match on
   * whichever page that falls. The cursor is the page's last row, or the last letter READ, shown or not: what lies
   * before it was shown or stands at an earlier member, so the walk is whole and every page reads as it did. A page
   * may hold fewer rows than asked and still carry a cursor.
   */
  private async groupedOrdered(
    ctx: ServiceContext, read: (source: MaterializeSource) => Promise<MaterializedRow[]>, d: Dialect, where: SQL,
    arms: readonly Arm[], sort: Exclude<SearchSort, "relevance">, limit: number, cursor: OrderedCursor | null,
    pageOf: (from: OrderedCursor | null, n: number) => { statement: SQL; key: SQL | null }, orderOf: (key: SQL | null) => SQL,
  ): Promise<TierRows> {
    const hit = sql.join(arms.flatMap((a) => a.branches)
      .map((b) => (b.after === undefined ? sql`(${b.pred})` : sql`(${b.pred} and ${b.after})`)), sql` or `);
    const n = limit * GROUPED_READ_FACTOR;
    const { statement, key } = pageOf(cursor, n);
    const rows = await read({
      rows: this.foldedRows(d, ctx.accountId, statement, n, { where, hit, sort }),
      keys: ["k", "shown", "rn", "n", "matched", "conv"], order: orderOf(key),
    });
    const readCount = Number(rows[0]?.keys[3] ?? 0);
    const shown = rows.filter((r) => truthy(r.keys[1]));
    // More shown than the page: it ends at its last row, every letter before which is shown or stands at an earlier
    // member. Else past the read when the order goes on: at the read's last letter, shown or not.
    const at = shown.length > limit ? shown[limit - 1]
      : readCount > n ? rows.find((r) => Number(r.keys[2]) === n) ?? rows[rows.length - 1] : undefined;
    const items = shown.slice(0, limit).map((r) => SearchService.withConversation(r.dto, r.keys, 4));
    return {
      items,
      next: at === undefined ? null
        : { k: "o", o: sort, x: key === null ? null : String(at.keys[0] ?? ""), d: millisOf(at.dto.date), i: at.dto.id },
      // A date order walks the whole match set, so its page says nothing about the count.
      cut: true,
      candidates: items.length,
      conversations: items.length,
    };
  }

  /**
   * THE FOLD OVER AN ORDERED READ `statement` (`id, date, k`, at most `n` + 1 letters, in the order asked): each letter
   * with its place in the read (`rn`), how many the read holds (`n`), its conversation (`conv`), how many of the read
   * share it (`matched`), and `shown`: no other member of its thread that the filters (`where`) and the words (`hit`)
   * keep comes before it in the order, a letter held at the gate always its own. Kept: the shown letters of the first
   * `n`, and the read's last one there, the cursor's. A later letter of a conversation the read holds earlier is not
   * shown, asking nothing; the first asks at most {@link FOLD_MEMBER_CAP} entries of its thread off the index.
   */
  private foldedRows(d: Dialect, accountId: string, statement: SQL, n: number, o: {
    where: SQL; hit: SQL | null; sort: Exclude<SearchSort, "relevance">;
  }): SQL {
    // `m` a member, `x` the letter read: does `m` come before `x` in the order asked?
    const desc = sql`(m.date > x.mdate or (m.date = x.mdate and m.id > x.id) or (x.mdate is null and (m.date is not null or m.id > x.id)))`;
    const before = o.sort === "date_asc"
      ? sql`(m.date < x.mdate or (m.date = x.mdate and m.id < x.id) or (x.mdate is null and (m.date is not null or m.id < x.id)))`
      : o.sort === "sender" ? sql`(lower(m.from_address) < x.k or (lower(m.from_address) = x.k and ${desc}))`
      : o.sort === "mailbox" ? sql`(lower(mbx.address) < x.k or (lower(mbx.address) = x.k and ${desc}))`
      : desc;
    const order = o.sort === "date_asc" ? sql`p0.date asc nulls last, p0.id asc`
      : o.sort === "sender" || o.sort === "mailbox" ? sql`p0.k asc, p0.date desc nulls last, p0.id desc`
      : sql`p0.date desc nulls last, p0.id desc`;
    const placed = sql`coalesce(fx.desired_folder, mt.native_locator->>'folder', 'INBOX')`;
    const conv = searchConversationKeySql(d, sql`mt.thread_id`, sql`mt.id`, placed);
    // At most FOLD_MEMBER_CAP entries of the thread read off its index, then those before the letter asked; a member
    // held at the gate hides nothing.
    const entries = sql`select tm.id as id from ${this.letters} tm where tm.account_id = ${accountId} and tm.thread_id = x.thread
      limit ${FOLD_MEMBER_CAP}`;
    const earlier = sql`exists (select 1 from (${entries}) e join ${this.letters} m on m.id = e.id
        ${o.sort === "mailbox" ? sql`left join mailboxes mbx on mbx.id = m.mailbox_id ` : sql``}left join ${this.documents} s on s.message_id = m.id
        left join message_bodies b on b.message_id = m.id left join folder_state fs on fs.message_id = m.id
      where m.id <> x.id and ${before} and ${o.where} and not ${heldSql(this.folderExpr)}${o.hit === null ? sql`` : sql` and (${o.hit})`})`;
    // A later letter of a conversation in the same read stands at its first one there (every letter read matches); the
    // first asks the members before the read, on the thread index. Fenced on the server (`offset 0`): flattened,
    // `shown` stood in the select list and in the filter, and its thread check was planned and run twice a letter.
    const rows = sql`select y.* from (
        select x.id as id, x.date as date, x.k as k, x.conv as conv, x.rn as rn, x.n as n, x.matched as matched,
          case when x.rn > ${n} or x.rp > 1 then 0 when x.thread is null or x.held = 1 then 1 when ${earlier} then 0 else 1 end as shown
        from (
          select p0.id as id, p0.date as date, p0.k as k, mt.date as mdate, mt.thread_id as thread, ${conv} as conv,
            case when ${heldSql(placed)} then 1 else 0 end as held,
            ${d.castInt(sql`row_number() over (order by ${order})`)} as rn, ${d.castInt(sql`count(*) over ()`)} as n,
            ${d.castInt(sql`count(*) over (partition by ${conv})`)} as matched,
            row_number() over (partition by ${conv} order by ${order}) as rp
          from (${statement}) p0 join ${this.letters} mt on mt.id = p0.id and mt.account_id = ${accountId}
          left join folder_state fx on fx.message_id = mt.id) x${d.name === "pg" ? sql` offset 0` : sql``}) y
      where y.rn <= ${n} and (y.shown = 1 or y.rn = (case when y.n < ${n} then y.n else ${n} end))`;
    // READ ONCE: the page's join takes this as its inner side and the server's planner, reading a few rows, rescanned
    // it a letter of the account each (30 s on 2,000 letters). A materialized statement is read once and rewound.
    return d.name === "pg" ? sql`with fr as materialized (${rows}) select * from fr` : rows;
  }

  /**
   * NEWEST FIRST ON THE SERVER, within a bound, for a query with no excluded word: the page
   * {@link orderedPage} reads, row for row. The newest {@link NEWEST_WALK} letters after the cursor
   * are walked in order, each asked the filters and every branch once; a walk that holds the page is
   * the page. Short of it, the query's matches are read as one set ({@link matchSet}), every match
   * after the cursor while the set is within its cap; past the cap, each arm's newest matches after
   * the cursor, as the relevance page reads them, every one of an arm's newest since no branch asks
   * an excluded word of its rows. The page is the newest of the three.
   */
  private newestPage(
    d: Dialect, where: SQL, base: SQL, arms: readonly Arm[], limit: number, c: OrderedCursor | null,
  ): { statement: SQL; key: null } {
    const past = c === null ? null : afterDateDesc(d, c.d, c.i, sql`m.id`);
    const at = past === null ? where : sql`${where} and ${past}`;
    const from = past === null ? base : sql`${base} and ${past}`;
    const need = limit + 1;
    if (filteredWheres.has(where)) filteredWheres.add(at);
    if (folderWheres.has(where)) folderWheres.add(at);
    const branches = arms.flatMap((a) => a.branches);
    const docOnly = branches.every((b) => b.raw !== undefined);
    const hit = docOnly
      ? sql`exists (select 1 from message_search s where s.message_id = w.id and (${sql.join(branches.map((b) => b.raw ?? b.pred), sql` or `)}) limit 1 offset 0)`
      : sql`exists (select 1 from messages m left join message_search s on s.message_id = m.id
          left join message_bodies b on b.message_id = m.id where m.id = w.id and (${sql.join(branches.map((b) => b.pred), sql` or `)}) limit 1 offset 0)`;
    // The History index either way. A filter is asked of the letters walked, whatever it keeps.
    const newest = sql`select m.id as id, m.date as date from ${this.letters} m where ${from}
          order by m.date desc nulls last, m.id desc limit ${NEWEST_WALK}`;
    const walked = filteredWheres.has(where)
      ? sql`select n.id as id, n.date as date from (${newest}) n join messages m on m.id = n.id left join folder_state fs on fs.message_id = m.id where ${at}`
      : newest;
    const dir = sql`date desc nulls last, id desc`;
    const short = sql`(select count(*) from ow) < ${need}`;
    const set = this.matchSet(at, branches, { gate: short });
    // Past the set's cap (a word dense in older mail): each arm's newest matches, as the relevance page reads them.
    const arm = (i: number): SQL => sql.raw("oa" + String(i));
    const reads = arms.map((a, i) => sql`, ${arm(i)} as (select * from (${this.armSql(at, { ...a, ranked: false }, need, need)}) a
      where ${short} and ${set.over})`);
    const rows = arms.map((_, i) => sql` union select id, date from ${arm(i)}`);
    return {
      key: null,
      statement: sql`with ow as (select w.id as id, w.date as date from (${walked}) w where ${hit} order by ${dir} limit ${need}), ${set.named}${sql.join(reads, sql``)},
        found as (select id, date from ow union select id, date from ur where not (${short} and ${set.over})${sql.join(rows, sql``)})
        select f.id as id, f.date as date, null as k from (select id, date from found order by ${dir} limit ${need}) f`,
    };
  }

  /**
   * A CHOSEN ORDER over the whole match set — a different query, never an `order by` on the
   * ranked selection (sorting the relevance window by date answers "of the most relevant few,
   * which is newest"). The union of the arms' predicates, walked by `(key, date, id)`.
   */
  private orderedPage(
    d: Dialect, where: SQL, arms: readonly Arm[], sort: Exclude<SearchSort, "relevance">,
    limit: number, c: OrderedCursor | null,
  ): { statement: SQL; key: SQL | null } {
    const ids = this.unionSql(where, arms);
    const key = sort === "mailbox" ? sql`lower(mbx.address)` : sort === "sender" ? sql`lower(m.from_address)` : null;
    const from = sort === "mailbox"
      ? sql`from messages m join (${ids}) u on u.id = m.id left join mailboxes mbx on mbx.id = m.mailbox_id`
      : sql`from messages m join (${ids}) u on u.id = m.id`;
    const order = sort === "date_asc" ? sql`m.date asc nulls last, m.id asc`
      : key === null ? sql`m.date desc nulls last, m.id desc`
      : sql`${key} asc, m.date desc nulls last, m.id desc`;
    // A mailbox address and a sender address are NOT NULL, so the key keyset needs no null arm.
    const after = c === null ? sql``
      : sort === "date_asc" ? sql`where ${afterDateAsc(d, c.d, c.i)}`
      : key === null ? sql`where ${afterDateDesc(d, c.d, c.i, sql`m.id`)}`
      : sql`where (${key} > ${c.x ?? ""} or (${key} = ${c.x ?? ""} and ${afterDateDesc(d, c.d, c.i, sql`m.id`)}))`;
    return {
      key,
      statement: sql`select m.id, m.date, ${key ?? sql`null`} as k ${from} ${after} order by ${order} limit ${limit + 1}`,
    };
  }

  /**
   * THE SECOND RESPONSE — `total` and the facets over the whole match set of the tier the page
   * answered in, and the backfill's progress while it runs. Off the first page's path.
   */
  async summary(ctx: ServiceContext, opts: SearchOptions, pastCap = false): Promise<SearchSummary> {
    const asked = SearchService.wordless(opts);
    if (asked !== null) return this.filterCounts(ctx, opts, asked);
    const q = SearchService.termOf(opts.q);
    if (!q) return { total: 0, facets: emptyFacets(), tier: "exact", exact: true };
    const d = dialect(ctx.db);
    const where = this.whereSql(d, ctx.accountId, opts.filters ?? {});
    const limit = SearchService.pageOf(opts.limit);
    const grouped = opts.group === "conversation";
    const counts = (whole: boolean) => this.session(ctx, d, async (db, built) => {
      let tier: SearchTier = "exact";
      const count = (t: SearchTier) => (whole ? this.wholeFacets(ctx, db, d, where, this.arms(ctx, d, q, t, built), t, limit, pastCap, grouped)
        : this.candidateFacets(ctx, db, d, where, this.arms(ctx, d, q, t, built), t, limit, grouped));
      let counted = await count(tier);
      await ctx.searchSupersede?.turn();
      // The page's tier: a first page cut with no row stayed exact, so its count is this one, 0.
      if (counted.exact && showSimilar(counted.total) && !(await this.cutEmpty(ctx, db, d, q, where, limit, built, grouped))) {
        tier = "similar";
        counted = await count(tier);
        await ctx.searchSupersede?.turn();
      }
      const { total, facets, exact, conversations } = counted;
      const indexed = await this.indexing(ctx, db, built);
      return { total, facets, tier, exact, ...(conversations !== undefined ? { conversations } : {}), ...(indexed ? { indexed } : {}) };
    }, true, this.bounds(d) ? SUMMARY_EXACT_TIMEOUT_MS : undefined);
    try {
      return await counts(true);
    } catch (err) {
      // Out of its time box: the candidates' count and facets, in a session of their own.
      if (!isStatementTimeout(err)) throw err;
      await ctx.searchSupersede?.turn();
      return counts(false);
    }
  }

  /** Whose counts are bounded: the server's store. The desktop's own and the phone's read as they did. */
  private bounds(d: Dialect): boolean {
    return d.name === "pg" && this.opts.localStore !== true;
  }

  /**
   * THE COUNT AND FACETS OVER ONE TIER'S MATCH SET, in one statement and within a bound on the
   * server ({@link matchSet}; the summary's session holds it to {@link SUMMARY_EXACT_TIMEOUT_MS}).
   * Up to {@link SUMMARY_EXACT_CAP} matches they are exact; past it the count is of the matches
   * read, said as "at least", with no facets — the estimate's, over the page's candidates, stand —
   * unless `pastCap` asks the candidates' facets here (an answer with no estimate before it).
   */
  private async wholeFacets(
    ctx: ServiceContext, db: unknown, d: Dialect, where: SQL, arms: readonly Arm[], tier: SearchTier, limit: number, pastCap = false,
    grouped = false,
  ): Promise<{ total: number; facets: Facets | null; exact: boolean; conversations?: number }> {
    if (!this.bounds(d)) return { ...(await this.facets(ctx, db, d, this.unionSql(where, arms), undefined, grouped)), exact: true };
    const { named, over } = this.matchSet(where, arms.flatMap((a) => a.branches), { facets: true, ...(grouped ? { conv: d } : {}) });
    const read = await this.facets(ctx, db, d, sql`select unread, att, date, addr, folder${grouped ? sql`, conv` : sql``} from ur where not ${over}`, {
      named, shaped: true,
      extras: [
        sql`${d.castInt(sql`case when ${over} then 1 else 0 end`)} as x0`, sql`${d.castInt(sql`(select count(*) from ur)`)} as x1`,
        // Past the cap, the conversations among the matches read: a lower bound, as the count is.
        ...(grouped ? [sql`${d.castInt(sql`(select count(distinct conv) from ur)`)} as x2`] : []),
      ],
    }, grouped);
    const atLeast = grouped ? { conversations: read.extras[2] ?? 0 } : {};
    if (read.extras[0] === 0) {
      return { total: read.total, facets: read.facets, exact: true, ...(grouped ? { conversations: read.conversations ?? 0 } : {}) };
    }
    // Past the cap: at least the matches read; their facets are not counted (the estimate's stand).
    if (!pastCap) return { total: read.extras[1] ?? 0, facets: null, exact: false, ...atLeast };
    const cand = await this.candidateFacets(ctx, db, d, where, arms, tier, limit, grouped);
    return {
      total: Math.max(cand.total, read.extras[1] ?? 0), facets: cand.facets, exact: false,
      ...(grouped ? { conversations: Math.max(cand.conversations ?? 0, read.extras[2] ?? 0) } : {}),
    };
  }

  /** The page's candidates' count and facets: never exact. */
  private async candidateFacets(
    ctx: ServiceContext, db: unknown, d: Dialect, where: SQL, arms: readonly Arm[], tier: SearchTier, limit: number, grouped = false,
  ): Promise<{ total: number; facets: Facets; exact: boolean; conversations?: number }> {
    const { named, all, sizes } = this.fusedArms(d, where, arms, tier, limit, grouped ? { widen: GROUPED_ARM_WIDEN } : {});
    const cand = await this.facets(ctx, db, d, sql`select id from (${all}) x group by id`, { named, extras: sizes }, grouped);
    return { total: cand.total, facets: cand.facets, exact: false, ...(cand.conversations !== undefined ? { conversations: cand.conversations } : {}) };
  }

  /**
   * A TIER'S MATCHES AS ONE BOUNDED SET, as named statements: each branch reads at most
   * {@link SUMMARY_EXACT_CAP} + 1 of the account's own documents off its keyed index (`sdN`; under a
   * filter, those the filter keeps of at most {@link FILTERED_SCAN} read, `srN`), and none once the
   * documents before it passed the cap. An excluded word, whose check reads the body, is asked once
   * of each letter the held branches found while every branch is within the cap (`kdN`); past it, those
   * letters outside the excluded words' own index reads (`xeN`) are kept while those hold at most the cap.
   * Their union is at most that many letters (`ud`), each looked up once under `where`, the newest
   * {@link SUMMARY_EXACT_CAP} kept (`ur`: id, date and what the facets count). `over`: the set passed
   * the cap, so `ur` holds the newest of the matches read rather than all of them, and a held branch
   * with no `xeN` adds none. Nothing is read unless `gate` holds.
   */
  private matchSet(where: SQL, branches: readonly Branch[], opts: { gate?: SQL; facets?: boolean; conv?: Dialect } = {}): { named: SQL; over: SQL } {
    // `conv` (with `facets`): each letter's conversation, from its folder as read once.
    const cap = SUMMARY_EXACT_CAP;
    const doc = (i: number): SQL => sql.raw("sd" + String(i));
    const scan = (i: number): SQL => sql.raw("sr" + String(i));
    const kept = (i: number): SQL => sql.raw("kd" + String(i));
    const held = (b: Branch): boolean => b.after !== undefined && b.keyRead !== undefined;
    const asks = [...new Set(branches.filter(held).map((b) => b.after!))];
    // Under a filter a branch's documents are those the filter keeps, of at most FILTERED_SCAN read.
    const filtered = filteredWheres.has(where);
    const scanned = (b: Branch): boolean => filtered && b.raw !== undefined && b.keyRead !== undefined;
    const hit = (j: number): SQL => (scanned(branches[j]!)
      ? sql`((select count(*) from ${doc(j)}) > ${cap} or (select count(*) from ${scan(j)}) >= ${FILTERED_SCAN})`
      : sql`(select count(*) from ${doc(j)}) > ${cap}`);
    const raw = (n: number): SQL => sql`(select count(*) from (${sql.join(branches.slice(0, n).map((_, j) => sql`select id from ${doc(j)}`), sql` union `)}) r) <= ${cap}
      ${sql.join(branches.slice(0, n).map((_, j) => sql` and not ${hit(j)}`), sql``)}`;
    // A branch reads nothing once the documents before it passed the cap: the set is cut already.
    const room = (i: number): SQL | undefined => (i === 0 ? opts.gate : opts.gate === undefined ? raw(i) : sql`${opts.gate} and ${raw(i)}`);
    // Every branch within the cap, together too: only then is the excluded word asked (it reads the body).
    const within = sql`(select v from rw)`;
    const named = [
      ...branches.flatMap((b, i) => (scanned(b) ? [
        sql`${scan(i)} as materialized (${this.docsOf(where, b, FILTERED_SCAN, room(i))})`,
        sql`${doc(i)} as materialized (select m.id as id from ${scan(i)} dd join messages m on m.id = dd.id
          left join folder_state fs on fs.message_id = m.id where ${where} limit ${cap + 1})`,
      ] : [sql`${doc(i)} as materialized (${this.docsOf(where, b, cap + 1, room(i))})`])),
      sql`rw as materialized (select ${raw(branches.length)} as v)`,
      // Each letter the held branches found is asked its exclusion once, whichever of them found it,
      // while every branch is within the cap. Past it, a letter is kept off the excluded words' own
      // index reads (`xeN`, read only then, at most cap + 1 rows) while those hold at most the cap.
      ...asks.flatMap((after, g) => {
        const found = sql`(${sql.join(branches.flatMap((b, i) => (held(b) && b.after === after ? [sql`select id from ${doc(i)}`] : [])), sql` union `)})`;
        const ask = sql`select d.id from ${found} d where ${within} and ${this.keeps(after, sql`d.id`)}`;
        const ex = branches.find((b) => held(b) && b.after === after)?.exclude;
        if (ex === undefined) return [sql`${kept(g)} as materialized (${ask})`];
        const xe = sql.raw("xe" + String(g));
        return [
          sql`${xe} as materialized (select id from (${sql.join([...ex], sql` union all `)}) e${opts.gate === undefined ? sql`` : sql` where ${opts.gate}`} limit ${cap + 1})`,
          sql`${kept(g)} as materialized (${ask}
            union all
            select d.id from ${found} d where not ${within} and (select count(*) from ${xe}) <= ${cap}
              and not exists (select 1 from ${xe} e where e.id = d.id))`,
        ];
      }),
    ];
    const ids = [...branches.flatMap((b, i) => (held(b) ? [] : [sql`select id from ${doc(i)}`])), ...asks.map((_, g) => sql`select id from ${kept(g)}`)];
    const over = sql`(not ${within} or (select count(*) from ud) > ${cap})`;
    // The folder: joined where a filter names it; for the facets of an exact set, looked up per letter.
    const foldered = folderWheres.has(where);
    const folder = foldered ? this.folderExpr
      : sql`coalesce((select fs.desired_folder from folder_state fs where fs.message_id = m.id and not ${over}), m.native_locator->>'folder', 'INBOX')`;
    return {
      over,
      named: sql`${sql.join(named, sql`, `)},
        ud as materialized (select id from (${sql.join(ids, sql` union `)}) u limit ${cap + 1}),
        ur as (${opts.conv === undefined ? sql`` : sql`select u0.*, ${searchConversationKeySql(opts.conv, sql`u0.thread`, sql`u0.id`, sql`u0.folder`)} as conv from (`}select m.id as id, ${opts.facets === true ? SearchService.displayedDate : sql`m.date`} as date${opts.facets === true ? sql`, m.unread as unread, m.has_attachments as att, m.from_address as addr, ${folder} as folder` : sql``}${opts.conv === undefined ? sql`` : sql`, m.thread_id as thread`}
          from ud join messages m on m.id = ud.id${foldered ? sql` left join folder_state fs on fs.message_id = m.id` : sql``} where ${where}
          order by m.date desc nulls last, m.id desc limit ${cap}${opts.conv === undefined ? sql`` : sql`) u0`})`,
    };
  }

  /**
   * At most `n` of a branch's documents: off its keyed index by itself (`keyRead`, `raw`), or for a
   * branch over the older columns, its matches under `where`. `gate` holds or none is read.
   */
  private docsOf(where: SQL, b: Branch, n: number, gate?: SQL): SQL {
    const g = gate === undefined ? sql`` : sql` and ${gate}`;
    return b.raw !== undefined && b.keyRead !== undefined
      ? sql`select s.message_id as id from ${this.candidateDocuments(b)} s where ${b.keyRead} and ${b.raw}${g} limit ${n}`
      : sql`select m.id as id ${this.from} where ${where} and ${b.pred}${g} limit ${n}`;
  }

  /**
   * THE SUMMARY'S FIRST ANSWER, at the page's cost — the count and facets over the tier's fused
   * candidates: the whole match set, exactly, when no arm was cut; otherwise the candidates as a
   * lower bound, said as "at least", and the facets over those candidates. The tier is the page's:
   * exact unless it has no candidate.
   */
  async estimate(ctx: ServiceContext, opts: SearchOptions): Promise<SearchEstimate> {
    const asked = SearchService.wordless(opts);
    if (asked !== null) return this.filterCounts(ctx, opts, asked);
    const q = SearchService.termOf(opts.q);
    if (!q) return { total: 0, facets: emptyFacets(), tier: "exact", exact: true };
    const limit = SearchService.pageOf(opts.limit);
    const d = dialect(ctx.db);
    const where = this.whereSql(d, ctx.accountId, opts.filters ?? {});
    const grouped = opts.group === "conversation";
    const { tier, got, indexed, importing } = await this.session(ctx, d, async (db, built) => {
      const ofTier = async (t: SearchTier) => {
        const arms = this.arms(ctx, d, q, t, built);
        const { k, named, all, sizes } = this.fusedArms(d, where, arms, t, limit, grouped ? { widen: GROUPED_ARM_WIDEN } : {});
        const counted = await this.facets(ctx, db, d, sql`select id from (${all}) x group by id`, { named, extras: sizes }, grouped);
        return { ...counted, arms, cut: counted.extras.some((n) => n >= k) };
      };
      let t: SearchTier = "exact";
      let counted = await ofTier(t);
      await ctx.searchSupersede?.turn();
      if (counted.cut && counted.total === 0) {
        // A cut exact tier is never replaced by guesses, though no row survived: the set is counted
        // as the summary counts it — 0 when nothing matches.
        // No candidate: past the cap their facets are empty.
        const whole = await this.wholeFacets(ctx, db, d, where, counted.arms, "exact", limit, false, grouped);
        counted = { ...whole, facets: whole.facets ?? emptyFacets(), extras: [], arms: counted.arms, cut: !whole.exact };
        await ctx.searchSupersede?.turn();
      } else if (showSimilar(counted.total)) {
        t = "similar";
        counted = await ofTier(t);
        await ctx.searchSupersede?.turn();
      }
      return { tier: t, got: counted, indexed: await this.indexing(ctx, db, built) };
    }, true, this.bounds(d) ? SEARCH_PAGE_TIMEOUT_MS : undefined);
    return {
      total: got.total, facets: got.facets, tier, exact: !got.cut,
      ...(got.conversations !== undefined ? { conversations: got.conversations } : {}),
      ...(indexed ? { indexed } : {}), ...(importing ? { importing } : {}),
    };
  }

  /** This account's search documents while something is still building them, else nothing. */
  private async indexing(ctx: ServiceContext, db: unknown, store: StoreFacts): Promise<{ done: number; total: number } | undefined> {
    if (store.built || !this.opts.indexFills) return undefined;
    const handle = poolKeyOf(ctx.db);
    const memo = progressRead.get(handle) ?? new Map<string, { at: number; p: { done: number; total: number } }>();
    progressRead.set(handle, memo);
    const now = ctx.now().getTime();
    const seen = memo.get(ctx.accountId);
    let p = seen !== undefined && now >= seen.at && now - seen.at < INDEX_PROGRESS_FRESH_MS ? seen.p : null;
    if (p === null) {
      p = await searchIndexProgress(db as never, ctx.accountId);
      if (memo.size >= MARKER_MEMO_MAX) memo.clear();
      memo.set(ctx.accountId, { at: now, p });
    }
    return p.done < p.total ? p : undefined;
  }

  /**
   * ONE ANSWER, by {@link SearchParts}: `page` is the first page with nothing counted on its path,
   * `summary` the exact count and facets, `both` (the default) the two together — the shape
   * `GET /search` has always answered.
   */
  // Asked for both parts (or none named), the facets are always there.
  async search(ctx: ServiceContext, opts: SearchOptions & { parts?: "both" }): Promise<SearchResult & { facets: Facets }>;
  async search(ctx: ServiceContext, opts: SearchOptions): Promise<SearchResult>;
  async search(ctx: ServiceContext, opts: SearchOptions): Promise<SearchResult> {
    const t0 = performance.now();
    // A blank question reads nothing (the warm-up the client sends while it debounces): no slot, and it replaces nothing.
    const reads = SearchService.termOf(opts.q) !== "" || SearchService.wordless(opts) !== null || opts.parts === "senders";
    const parts: SearchParts = opts.parts ?? "both";
    const out = !reads ? await this.answer(ctx, opts, t0) : await this.gated(ctx, {
      accountId: ctx.accountId, question: SearchService.questionOf(opts),
      replaces: !opts.cursor && (parts === "both" || parts === "page"),
      // A second tab's lane or another device's session asks its own questions: they never replace each other.
      scope: ctx.searchScope ?? ctx.sessionId ?? "",
      ...(ctx.searchSignal ? { signal: ctx.searchSignal } : {}),
    }, (c) => this.answer(c, opts, t0), () => SearchService.cutShort(opts, "busy", t0));
    ctx.timing?.add("total", performance.now() - t0);
    ctx.timing?.note({ part: opts.parts ?? "both", tier: out.tier, cut: !out.totalExact, items: out.items.length, size: searchSizeOf(ctx.db, ctx.accountId) });
    return out;
  }

  /**
   * RUN `work` UNDER THE POOL'S SEARCH GATE ({@link searchGateOf}) where the handle is a pool (a read flight, on the
   * server's store); elsewhere (the desktop's own store, the phone, a test's PGlite) as it is. Busy past the gate's
   * wait: `busy()`. The slot is the work's until it settles; its caller is answered at once once the search is
   * replaced or its client leaves (`409 search_superseded`), and the work stops at its next check point.
   */
  private async gated<T>(ctx: ServiceContext, ask: SearchAsk, work: (ctx: ServiceContext) => Promise<T>, busy: () => T): Promise<T> {
    if (!this.bounds(dialect(ctx.db)) || readFlightOf(ctx.db as unknown as object) === undefined) return work(ctx);
    let ticket;
    try {
      ticket = await searchGateOf(poolKeyOf(ctx.db)).enter(ask);
    } catch (err) {
      if (err instanceof SearchBusyError) return busy();
      throw err;
    }
    const own = ticket.supersede;
    const sup = ctx.searchSupersede;
    const both: SearchSupersede = sup === undefined ? own
      : { check: () => { sup.check(); own.check(); }, turn: async () => { await sup.turn(); own.check(); } };
    const running = work({ ...ctx, searchSupersede: both });
    const release = ticket.done.bind(ticket);
    running.then(release, release);
    return Promise.race([running, ticket.stopped]);
  }

  /** The question a first page asks, as the gate compares it: never kept, never logged. */
  private static questionOf(opts: SearchOptions): string {
    const text = JSON.stringify([opts.q, opts.filters ?? {}, opts.sort ?? "relevance", opts.group ?? null]);
    // FNV-1a over the text, so the gate holds a number and no words.
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return `${text.length}:${h.toString(36)}`;
  }

  /**
   * THE CURSOR THAT ASKS A PAGE AGAIN: the page's own, or for page one a cursor flagged `a` (1) that reads from the
   * start ({@link SearchService.page}), in the order and grouping asked. Its other fields read from the start too on a
   * server that knows no `a`: the highest score, the last id.
   */
  private static againCursor(opts: SearchOptions): string {
    if (opts.cursor) return opts.cursor;
    const g = opts.group === "conversation" ? { g: 1 as const } : {};
    const sort = SearchService.wordless(opts) !== null ? "date_desc" : opts.sort ?? "relevance";
    return encodeCursor(sort === "relevance"
      ? { k: "r", t: "exact", s: Number.MAX_SAFE_INTEGER, d: null, i: AGAIN_ID, a: 1, ...g }
      : { k: "o", t: "exact", o: sort, x: null, d: null, i: AGAIN_ID, a: 1, ...g });
  }

  /**
   * AN ANSWER CUT SHORT, by the part's time limit (`time`) or by a busy store (`busy`): a normal answer that says so,
   * never a fault. A page carries no row and the cursor that asks it again ({@link againCursor}): an older client
   * follows an empty page that has a cursor, and says "not finished" after a few, never "nothing matches". A count is
   * a lower bound with no facets (the page's stand); the sender directory is absent (the client reads none).
   */
  private static cutShort(opts: SearchOptions, why: "time" | "busy", t0: number): SearchResult {
    const parts: SearchParts = opts.parts ?? "both";
    const grouping = opts.group === "conversation" ? { grouped: "conversation" as const, conversations: 0 } : {};
    const page = parts === "both" || parts === "page";
    return {
      items: [], facets: parts === "both" ? emptyFacets() : null, total: 0, ...grouping, tier: "exact", totalExact: false,
      nextCursor: page ? SearchService.againCursor(opts) : null, bounded: false, partial: why,
      ms: Math.round(performance.now() - t0),
    };
  }

  private async answer(ctx: ServiceContext, opts: SearchOptions, t0: number): Promise<SearchResult> {
    try {
      return await this.answerParts(ctx, opts, t0);
    } catch (err) {
      // A part past its time limit: its statement ended and its connection is back; the answer says what it knows.
      if (isStatementTimeout(err)) return SearchService.cutShort(opts, "time", t0);
      throw err;
    }
  }

  private async answerParts(ctx: ServiceContext, opts: SearchOptions, t0: number): Promise<SearchResult> {
    ctx.searchSupersede?.check();
    const parts: SearchParts = opts.parts ?? "both";
    const ms = (): number => Math.round(performance.now() - t0);
    // Each part reads the store's coverage in its own session statement; the latest part's stands.
    const cov = (p: Coverage) => (p.importing ? { importing: true as const } : {});
    if (parts === "senders") {
      const senders = await this.senders(ctx);
      return {
        senders, total: senders.reduce((sum, s) => sum + s.count, 0), items: [], facets: null,
        totalExact: true, tier: "exact", nextCursor: null, bounded: false, ms: ms(),
      };
    }
    // Grouped: said so, with the conversations beside `total` (0 where a part counted none).
    const grouping = (n: number | undefined) => (opts.group === "conversation" ? { grouped: "conversation" as const, conversations: n ?? 0 } : {});
    if (parts === "summary") {
      const s = await this.summary(ctx, opts);
      return {
        items: [], facets: s.facets, total: s.total, ...grouping(s.conversations), tier: s.tier, totalExact: s.exact,
        nextCursor: null, bounded: false, ...(s.indexed ? { indexed: s.indexed } : {}), ...cov(s), ms: ms(),
      };
    }
    if (parts === "estimate") {
      const e = await this.estimate(ctx, opts);
      return {
        items: [], facets: e.facets, total: e.total, ...grouping(e.conversations), tier: e.tier, totalExact: e.exact,
        nextCursor: null, bounded: false, ...(e.indexed ? { indexed: e.indexed } : {}), ...cov(e), ms: ms(),
      };
    }
    const page = await this.page(ctx, opts);
    const partial = page.partial ? { partial: page.partial } : {};
    if (parts === "page") {
      return {
        // A page whose typo tier ran out of its time is the exact tier's answer, as exact as ever (`partial` says the rest).
        items: page.items, facets: null, total: page.candidates, ...grouping(page.conversations), tier: page.tier,
        totalExact: !page.cut, nextCursor: page.nextCursor, bounded: page.bounded, ...cov(page), ...partial, ms: ms(),
      };
    }
    // Asked with the page, past the cap the summary's facets are the page's candidates'.
    let s: SearchSummary;
    try {
      s = await this.summary(ctx, opts, true);
    } catch (err) {
      if (!isStatementTimeout(err)) throw err;
      // The page answered and the count ran out of time: the page, its candidates a lower bound, said so.
      return {
        items: page.items, facets: emptyFacets(), total: page.candidates, ...grouping(page.conversations), tier: page.tier, totalExact: false,
        nextCursor: page.nextCursor, bounded: page.bounded, ...cov(page), partial: "time", ms: ms(),
      };
    }
    return {
      items: page.items, facets: s.facets ?? emptyFacets(), total: s.total, ...grouping(s.conversations), tier: page.tier,
      totalExact: s.exact, nextCursor: page.nextCursor, bounded: page.bounded, ...(s.indexed ? { indexed: s.indexed } : {}),
      ...cov(s), ...partial, ms: ms(),
    };
  }

  /**
   * THE WORDS OF A LIST NO SEARCH WALKS (Trash, whose letters are deleted and so outside every arm's scope): `read` is
   * handed `found(id)`, which holds where the letter `id` matches as the exact tier reads a letter (its document, its
   * body and the pre-document columns, the same arms' own predicates ORed), in this search's session. The caller walks
   * its own rows and asks each. Null where the words ask for nothing (blank, or excluded words alone); too long a query
   * is refused as {@link search} refuses it.
   */
  async matchWords<T extends object>(
    ctx: ServiceContext, q: string, read: (db: unknown, found: (id: SQL) => SQL) => Promise<T>,
  ): Promise<T | null> {
    const words = SearchService.termOf(q);
    if (!words) return null;
    const d = dialect(ctx.db);
    return this.session(ctx, d, async (db, store) => {
      const asked = this.arms(ctx, d, words, "exact", store).flatMap((arm) => arm.branches)
        .map((b) => (b.after === undefined ? b.pred : sql`(${b.pred} and ${b.after})`));
      const match = sql.join(asked, sql` or `);
      // On Postgres each part is read by its key and fenced (`offset 0`), so the words are asked of that one row: left
      // to the planner, a common word's index was read whole for every letter walked.
      const found = (id: SQL): SQL => d.name === "pg"
        ? sql`exists (select 1 from (select * from ${this.letters} where id = ${id} and account_id = ${ctx.accountId} offset 0) m
          left join lateral (select * from ${this.documents} where message_id = m.id offset 0) s on true
          left join lateral (select * from message_bodies where message_id = m.id offset 0) b on true
          where ${match})`
        : sql`exists (select 1 from ${this.letters} m left join ${this.documents} s on s.message_id = m.id
          left join message_bodies b on b.message_id = m.id where m.id = ${id} and m.account_id = ${ctx.accountId} and (${match}))`;
      return read(db, found);
    });
  }

  // ── a search with no words: the filters alone, newest first ─────────────────────────────

  /**
   * THE FILTERS OF A SEARCH WITH NO WORDS, or `null` when it has words or no filter. Decided on the
   * RAW query, never on {@link termOf}: excluded words alone (`-word`) ask for nothing and stay empty,
   * where a reading of "no words" would list everything the filters keep.
   */
  private static wordless(opts: SearchOptions): SearchFilters | null {
    const raw = opts.q ?? "";
    if (raw.length > SEARCH_QUERY_MAX_CHARS + 1 || raw.trim() !== "") return null;
    const f = opts.filters ?? {};
    return Object.values(f).some((v) => v !== undefined) ? f : null;
  }

  /**
   * A wordless search's predicates, each written by {@link whereSql}. A person (`sender`, `to`,
   * `party`) is read whole off their own index while they have at most {@link PERSON_FEW} letters,
   * whatever else is asked (each letter read is asked the other filters). The mailbox's walk asks
   * {@link FILTERED_SCAN} letters a page, a recipient among the filters or not: on the server the
   * recipients' key is a column in the row read (mail 0208), on the device's store its side table.
   *
   * A PERSON IS COUNTED OFF THEIR OWN INDEXES ONLY, WITHOUT THE DATES: no index of a person carries
   * them, so beside a range the count read every letter of a dense person (35,086 buffers a page at
   * 300,000 letters); a dense person inside a range is the mailbox's walk inside it, and a dense
   * sender beside a range reads that sender's count (21,793 buffers at 300,000 letters). From by the
   * account and the sender's index; To by the recipients' key, which carries the account: on the
   * server the column's GIN, while its bitmap fits the working memory (`work_mem`), and past that each
   * letter on a lossy page is compared again with the key it holds. Deleted letters are counted too,
   * so a count is never under the person's letters. Either side is From's count and To's, each
   * limited, as one set (the address view's count); past {@link PERSON_FEW} To alone says so without
   * From, whose count reads a letter an entry on the server (an expression index answers no count
   * alone).
   */
  private filterParts(d: Dialect, accountId: string, f: SearchFilters): FilterParts {
    const { dateFrom, dateTo, ...rest } = f;
    const scope = this.whereSql(d, accountId, {});
    const ranges = SearchService.dateRanges(d, { dateFrom, dateTo });
    const base = ranges === null ? scope : sql`${scope} and (${ranges[0]} or ${ranges[1]})`;
    const datePage = d.name === "pg" && ranges !== null && dateFrom !== undefined && dateTo !== undefined
      ? { scope, ranges } : null;
    const any = (x: SearchFilters): boolean => Object.values(x).some((v) => v !== undefined);
    const present = PERSON_FILTERS.filter((k) => rest[k] !== undefined);
    const read = (pred: SQL): SQL => sql`select m.id as id from ${this.letters} m where ${pred} limit ${PERSON_FEW + 1}`;
    const from = (a: string): SQL => read(sql`m.account_id = ${accountId} and lower(m.from_address) = lower(${a})`);
    const to = (a: string): SQL => read(d.search.recipient({ accountId, address: a }));
    const count = (ids: SQL): SQL => sql`(select count(*) from (${ids}) c)`;
    const counts = {
      sender: (a: string): SQL => count(from(a)),
      to: (a: string): SQL => count(to(a)),
      // Past PERSON_FEW To alone, either side is too: From is not read (its entries cost a letter each on the server).
      party: (a: string): SQL => sql`(case when ${count(to(a))} > ${PERSON_FEW} then ${PERSON_FEW + 1}
        else ${count(sql`select id from (${from(a)}) cf union select id from (${to(a)}) ct`)} end)`,
    };
    const persons = present.map((k) => {
      const others: SearchFilters = { ...rest };
      delete others[k];
      return {
        own: this.whereSql(d, accountId, { [k]: rest[k] }),
        rest: any(others) ? this.whereSql(d, accountId, others) : null,
        count: counts[k](rest[k]!),
      };
    });
    const asked = any(rest) ? this.whereSql(d, accountId, rest) : null;
    return { base, datePage, persons, asked, limitGates: d.name !== "pg", seeks: d.name === "pg" };
  }

  /**
   * AT MOST `n` LETTERS THE FILTERS KEEP, newest first after `after`, as `(id, date, pick)`. No person
   * and nothing asked: a keyset page of History. Something asked: the newest {@link FILTERED_SCAN}
   * letters walked, each asked once. A person: ONE statement whose uncorrelated scalar `fw` picks the
   * shape, by each person's count (`n<i>`, asked only when the CASE reaches it, once however often it
   * is named): the first person, in the order sender, to, party, within {@link PERSON_FEW} is read
   * whole and ordered, the other filters asked of their letters (pick `i`); else the mailbox's walk
   * asks every filter of each letter (pick 0). Exactly one branch answers. Plain `with` (the device's
   * store has no `materialized`). `tail` is the walk's last letter; `last(pick)` reads it for the pick
   * a page made, counting nothing; the next page starts after it.
   */
  private filterRows(p: FilterParts, n: number, after: { keyset: SQL; dated: SQL | null } | null): FilterRead {
    const at = after === null ? p.base : sql`${p.base} and ${after.keyset}`;
    const order = sql`m.date desc nulls last, m.id desc`;
    // No index holds this order, so a person's letters are read off their own index and sorted.
    const own = sql`(m.date is null), m.date desc, m.id desc`;
    const named = p.persons.length > 0;
    const pick = named ? sql`(select pick from fw)` : sql`0`;
    // A branch the pick did not name reads nothing: on the server its WHERE holds a one-time filter, and
    // its limits stay constants the planner plans by (a limit it cannot read put a page's join on a
    // walk of the primary key, 300,000 letters). The device's store reads an OR's indexes and an IN's
    // list before it asks a WHERE that names no table (150 ms a branch on 60,000), so there a person's
    // branch is gated by its LIMIT too: no store reads a letter for a limit of 0.
    const gate = (v: number): SQL => (named ? sql` and ${pick} = ${sql.raw(String(v))}` : sql``);
    const upTo = (v: number, k: number): SQL => (p.limitGates ? sql`(case when ${pick} = ${sql.raw(String(v))} then ${k} else 0 end)` : sql`${k}`);
    // The k-th letter of the mailbox's walk under `base`, gated by the pick or not.
    const nth = (base: SQL, k: number, gated: boolean): SQL =>
      sql`select m.id as id, m.date as date from ${this.letters} m where ${base}${gated ? gate(0) : sql``} order by ${order} limit 1 offset ${k}`;
    // Past the walk's bound: is there a letter it did not ask? Counts are exact only where there is none.
    const beyond = p.asked === null ? sql`0` : sql`(case when exists (${nth(p.base, FILTERED_SCAN, true)}) then 1 else 0 end)`;
    if (p.asked === null) {
      const page = (where: SQL, sort: SQL) => sql`select m.id as id, m.date as date, 0 as pick
        from ${this.letters} m where ${where} order by ${sort} limit ${n}`;
      const date = p.datePage;
      // A finite window can seek each of its disjoint ranges. Read the arrival arm under a sort
      // the sender-date index cannot serve, then merge the two pages in the existing cursor order.
      const rows = date === null ? page(at, order) : sql`
        select m.id, m.date, m.pick from (${sql.join(date.ranges.map((range, i) => {
          const where = sql`${date.scope} and ${range}${after === null ? sql`` : sql` and ${after.keyset}`}`;
          return sql`(${page(where, i === 0 ? order : own)})`;
        }), sql` union all `)}) m order by ${order} limit ${n}`;
      return { with: null, pick, tail: null, last: () => null, beyond, rows };
    }
    const tail = nth(at, FILTERED_SCAN - 1, true);
    const last = (v: number): SQL | null => (v > 0 ? null : nth(at, FILTERED_SCAN - 1, false));
    // Each walked letter is asked the filters once, in the row the walk reads. Asked again by its id it
    // cost a second read of the letter, three index pages and its heap page: 82,571 buffers for a page
    // of 20,000 letters walked to keep 40.
    const letters = (cond: SQL): SQL => sql`select m.id as id, m.date as date, (${p.asked}) as hit from ${this.letters} m
        where ${cond}${gate(0)} order by ${order} limit ${FILTERED_SCAN}`;
    // After a dated cursor the walk starts at it: the dated letters by an index condition, then the undated, which
    // lie after every dated one, merged in History's order. Under the keyset alone, a filter, every letter before
    // the cursor is read, row and all, to be thrown away.
    const walked = after === null || after.dated === null || !p.seeks ? letters(at)
      : sql`select u.id as id, u.date as date, u.hit as hit from (select * from (${letters(sql`${at} and ${after.dated}`)}) wd
          union all select * from (${letters(sql`${p.base} and m.date is null`)}) wu) u
        order by u.date desc nulls last, u.id desc limit ${FILTERED_SCAN}`;
    const walk = sql`select w.id as id, w.date as date from (${walked}) w
      where w.hit
      order by w.date desc nulls last, w.id desc limit ${n}`;
    const out = (branches: SQL[]): SQL => sql`select x.id as id, x.date as date, ${pick} as pick from (${sql.join(branches, sql` union all `)}) x
        order by x.date desc nulls last, x.id desc limit ${n}`;
    if (!named) return { with: null, rows: out([sql`select id, date from (${walk}) b`]), pick, tail, last, beyond };
    const count = (i: number): SQL => sql`(select n from ${sql.raw(`n${i}`)})`;
    const whole = p.persons.map((_, i) => sql`when ${count(i)} <= ${PERSON_FEW} then ${sql.raw(String(i + 1))}`);
    const counts = p.persons.map((x, i) => sql`${sql.raw(`n${i}`)} as (select ${x.count} as n)`);
    const fw = sql.join([...counts, sql`fw as (select case ${sql.join(whole, sql` `)} else 0 end as pick)`], sql`, `);
    const reads = p.persons.map((x, i) => sql`select id, date from (select m.id as id, m.date as date from ${this.letters} m
      where ${at} and ${x.own}${x.rest === null ? sql`` : sql` and ${x.rest}`}${gate(i + 1)}
      order by ${own} limit ${upTo(i + 1, n)}) ${sql.raw(`o${i}`)}`);
    // Ordered and cut once more, so no store flattens the union into the page's join.
    return { with: fw, rows: out([...reads, sql`select id, date from (${walk}) b`]), pick, tail, last, beyond };
  }

  /** Only newest first is served without words: any other order is refused, never re-read. */
  private static wordlessOrder(opts: SearchOptions): void {
    const sort = opts.sort ?? "relevance";
    if (sort !== "relevance" && sort !== "date_desc") {
      throw new ServiceError("validation_failed", 400, "a search with no words lists newest first: sort must be relevance or date_desc");
    }
  }

  /**
   * A PAGE OF A WORDLESS SEARCH, newest first, behind an ordered cursor. A page from a walk that
   * met fewer letters than it holds still carries a cursor while letters lie past the walk, so it
   * may hold fewer rows than asked; the next page reads on from the walk's last letter.
   */
  private async filterPage(ctx: ServiceContext, opts: SearchOptions, f: SearchFilters): Promise<SearchPage> {
    SearchService.wordlessOrder(opts);
    const grouped = opts.group === "conversation";
    const asked0 = cursorOfGrouping(opts.cursor ? decodeCursor(opts.cursor) : null, grouped);
    // Page one asked again (`a`) reads from the start.
    const cursor = asked0?.a === 1 ? null : asked0;
    if (cursor !== null && (cursor.k !== "o" || cursor.o !== "date_desc")) {
      throw new ServiceError("validation_failed", 400, "cursor belongs to another order");
    }
    const limit = SearchService.pageOf(opts.limit);
    const d = dialect(ctx.db);
    const p = this.filterParts(d, ctx.accountId, f);
    const r = this.filterRows(p, limit + 1, cursor === null ? null : {
      keyset: afterDateDesc(d, cursor.d, cursor.i, sql`m.id`),
      dated: cursor.d === null ? null : sql`m.date <= ${d.ts(new Date(cursor.d))}`,
    });
    // Grouped: the letters read, folded as a date order's page is ({@link foldedRows}), the filters standing for the words.
    const folded = grouped ? this.foldedRows(d, ctx.accountId, sql`select id, date, null as k, pick from pg`, limit, {
      where: this.whereSql(d, ctx.accountId, f), hit: null, sort: "date_desc",
    }) : null;
    const pageKeys = sql`, 0 as shown, 0 as rn, 0 as n, 0 as matched, null as conv`;
    // An empty page from a walk brings back the walk's last letter, flagged: its cursor, and the pick, in the page's own statement.
    const rows = folded !== null
      ? sql`with ${r.with === null ? sql`` : sql`${r.with}, `}pg as (${r.rows}),
        fp as (${folded})
        select fp.id, fp.date, (select pick from pg limit 1) as pick, 0 as tail, fp.shown, fp.rn, fp.n, fp.matched, fp.conv from fp${r.tail === null ? sql``
          : sql` union all select t.id, t.date, ${r.pick}, 1${pageKeys} from (${r.tail}) t where not exists (select 1 from pg)`}`
      : r.tail === null ? sql`select id, date, pick, 0 as tail from (${r.rows}) pg`
      : sql`with ${r.with === null ? sql`` : sql`${r.with}, `}pg as (${r.rows})
        select id, date, pick, 0 as tail from pg
        union all select t.id, t.date, ${r.pick}, 1 from (${r.tail}) t where not exists (select 1 from pg)`;
    const { items, next, importing } = await this.session(ctx, d, async (db) => {
      const read = await materializePage(db as Db, ctx.accountId, {
        // Ordered by the read's own columns: a store that walked the page's join from History would ask the read once a letter.
        rows, keys: folded === null ? ["pick", "tail"] : ["pick", "tail", "shown", "rn", "n", "matched", "conv"],
        order: sql`p.date desc nulls last, p.id desc`,
      }, dtoOf(ctx));
      const walkEnd = read.find((x) => truthy(x.keys[1]));
      const rows0 = read.filter((x) => x !== walkEnd);
      // Grouped, the page is the shown letters of the first `limit` read, and the read's count decides as its rows did.
      const readCount = folded === null ? rows0.length : Number(rows0[0]?.keys[4] ?? 0);
      const page: SearchItem[] = folded === null ? rows0.slice(0, limit).map((x) => x.dto)
        : rows0.filter((x) => truthy(x.keys[2])).map((x) => SearchService.withConversation(x.dto, x.keys, 5));
      const tail = folded === null ? rows0[limit - 1]?.dto : rows0.find((x) => Number(x.keys[3]) === limit)?.dto;
      if (readCount > limit && tail) return { items: page, next: { d: millisOf(tail.date), i: tail.id } };
      if (walkEnd !== undefined) return { items: page, next: { d: millisOf(walkEnd.dto.date), i: walkEnd.dto.id } };
      // The pick the page made: a person's own letters read whole leave nothing past them; a walk reads on from its last letter.
      const last = readCount === 0 || rows0.length === 0 ? null : r.last(Number(rows0[0]!.keys[0]));
      if (last === null) return { items: page, next: null };
      const [w] = await d.exec(db, last);
      return { items: page, next: w === undefined ? null : { d: millisOf(w[1]), i: String(w[0]) } };
    }, false, this.bounds(d) ? SEARCH_PAGE_TIMEOUT_MS : undefined, "filters");
    const nextCursor = next === null ? null
      : encodeCursor({ k: "o", t: "exact", o: "date_desc", x: null, d: next.d, i: next.i, ...(grouped ? { g: 1 as const } : {}) });
    return {
      items, tier: "exact", nextCursor, bounded: false, candidates: items.length, cut: true,
      ...(grouped ? { conversations: items.length } : {}), ...(importing ? { importing } : {}),
    };
  }

  /**
   * THE COUNT AND FACETS OF A WORDLESS SEARCH: the letters {@link filterRows} reads, at most
   * {@link SUMMARY_EXACT_CAP} + 1, counted in one statement. Exact while within the cap and no
   * letter lay past the walk; otherwise a lower bound, and the facets the letters read.
   */
  private async filterCounts(ctx: ServiceContext, opts: SearchOptions, f: SearchFilters): Promise<SearchEstimate> {
    SearchService.wordlessOrder(opts);
    const d = dialect(ctx.db);
    const p = this.filterParts(d, ctx.accountId, f);
    const r = this.filterRows(p, SUMMARY_EXACT_CAP + 1, null);
    const named = sql`${r.with === null ? sql`` : sql`${r.with}, `}fb as (select ${r.beyond} as v)`;
    const { read, importing } = await this.session(ctx, d, async (db) => ({
      read: await this.facets(ctx, db, d, sql`select id from (${r.rows}) x`, { named, extras: [sql`${d.castInt(sql`(select v from fb)`)} as x0`] },
        opts.group === "conversation"),
    }), true, this.bounds(d) ? SEARCH_PAGE_TIMEOUT_MS : undefined, "filters");
    const exact = read.total <= SUMMARY_EXACT_CAP && read.extras[0] === 0;
    return {
      total: read.total, facets: read.facets, tier: "exact", exact,
      ...(read.conversations !== undefined ? { conversations: read.conversations } : {}), ...(importing ? { importing } : {}),
    };
  }

  /**
   * EVERY MESSAGE IN THE ARCHIVE FROM OR TO ONE ADDRESS — the address view's archive half. `from`:
   * `lower(m.from_address) = lower($1)` — byte-for-byte `whereSql`'s
   * `sender` filter, served by `messages_account_from_addr_idx`; an EQUALITY — a substring match
   * would put a stranger's mail under somebody else's name (the pg twin asserts a substring
   * returns NOTHING). `whereSql` supplies account scope and `deleted_at is null`; the account
   * LEADS the index — a sender address is attacker-choosable. Order: `date desc nulls last, id
   * desc`. An EMPTY address answers empty rather than matching rows whose `from_address` is `''`:
   * the honest answer to "everything from nobody" is nothing.
   */
  async searchByAddress(
    ctx: ServiceContext, opts: AddressSearchOptions,
  ): Promise<AddressSearchResult> {
    return this.gated(ctx, { accountId: ctx.accountId, question: "address", replaces: false, ...(ctx.searchSignal ? { signal: ctx.searchSignal } : {}) },
      (c) => this.byAddress(c, opts), SearchService.busyRefusal);
  }

  private async byAddress(
    ctx: ServiceContext, opts: AddressSearchOptions,
  ): Promise<AddressSearchResult> {
    if (!ADDRESS_DIRECTIONS_SERVED.includes(opts.direction)) {
      throw new ServiceError(
        "search_direction_unsupported", 400,
        `direction ${opts.direction} is not searchable in the archive yet; `
        + `only ${ADDRESS_DIRECTIONS_SERVED.join(", ")} is`,
      );
    }
    // The ceiling {@link SEARCH_QUERY_MAX_CHARS} exists for predicates whose cost is
    // superlinear in the string's length. This one is an equality, where Postgres compares
    // lengths before bytes — the same argument `whereSql`'s `sender` filter is deliberately
    // unbounded on, and for the same reason: a bound here could refuse an address the product
    // itself emitted. See the note above {@link SearchOptions}.
    const address = opts.address;
    if (address === "" || address.trim() === "") {
      return { items: [], total: 0, direction: opts.direction };
    }
    const limit = clampLimit(opts.limit);
    const d = dialect(ctx.db);
    const where = this.whereSql(d, ctx.accountId, {});
    if (opts.direction !== "from") return this.searchByRecipient(ctx, d, where, { ...opts, address }, limit);
    const pred = sql`lower(m.from_address) = lower(${address})`;

    // The count carries the coverage fact in its own statement: no round trip for it.
    const [total, importing, exact] = await this.count(ctx, d, [sql`select m.id as id ${this.from} where ${where} and ${pred}`]);
    // Nothing found and the count is the whole story: the page read would only return none.
    if (exact && total === 0) {
      return { items: [], total, direction: opts.direction, ...(importing ? { importing: true as const } : {}) };
    }
    /* THROUGH THE SEAM, AND THE ROWS COME BACK POSITIONAL.
     *
     * `d.exec` answers `unknown[][]` on both stores — its own contract says positional is the shape
     * both can produce honestly — so this reads `r[0]` and not `.id`. A `db.execute` here would
     * compile and run on the server and throw on the device, which is what the seam exists to stop.
     * `search-address.pg.test.ts` pins the shape and the order this page comes back in. */
    const hitRows = await d.exec(ctx.db, sql`
      select m.id
      ${this.from}
      where ${where} and ${pred}
      order by m.date desc nulls last, m.id desc
      limit ${limit}`);
    const hitIds = hitRows.map((r) => String(r[0]));

    // The batch form, for the reason {@link SearchService.search} gives at its own call site:
    // one statement for the page instead of one per hit on a `max: 1` pool.
    const byId = await materializeMessages(ctx.db, ctx.accountId, hitIds);
    const items: MessageDTO[] = [];
    for (const id of hitIds) {
      const dto = byId.get(id);
      if (dto) items.push(dto);
    }
    return { items, total, direction: opts.direction, ...(exact ? {} : { totalExact: false as const }), ...(importing ? { importing: true as const } : {}) };
  }

  /**
   * `to` and `any` (mail 0154): one bounded arm whose branches are each index-served — the
   * recipient keys, and for `any` the from-branch beside it — merged as a union, never an OR. The
   * own address is in To of nearly every message, so the dense case walks the newest messages
   * under `whereSql` and the sparse case reads the index ({@link boundedRead}); PGlite's planner
   * has no fresh statistics to choose between them. `total` counts the union, each message once.
   * `whereSql` carries the account, and the server's key carries it too.
   */
  private async searchByRecipient(
    ctx: ServiceContext, d: Dialect, where: SQL, opts: AddressSearchOptions, limit: number,
  ): Promise<AddressSearchResult> {
    const branches: Branch[] = [{ pred: d.search.recipient({ accountId: ctx.accountId, address: opts.address }), rank: sql`0` }];
    if (opts.direction === "any") branches.push({ pred: sql`lower(m.from_address) = lower(${opts.address})`, rank: sql`0` });
    const arm: Arm = { name: "recipient", ranked: false, bounded: true, branches };
    const [total, importing, exact] = await this.count(ctx, d, branches.map((b) => this.unionSql(where, [{ ...arm, branches: [b] }])));
    // Nothing found and the count is the whole story: the page read would only return none.
    if (exact && total === 0) {
      return { items: [], total, direction: opts.direction, ...(importing ? { importing: true as const } : {}) };
    }
    const hitRows = await d.exec(ctx.db, sql`
      select a.id from (${this.armSql(where, arm, limit, limit)}) a
      order by a.r
      limit ${limit}`);
    const hitIds = hitRows.map((r) => String(r[0]));
    const byId = await materializeMessages(ctx.db, ctx.accountId, hitIds);
    const items: MessageDTO[] = [];
    for (const id of hitIds) {
      const dto = byId.get(id);
      if (dto) items.push(dto);
    }
    return { items, total, direction: opts.direction, ...(exact ? {} : { totalExact: false as const }), ...(importing ? { importing: true as const } : {}) };
  }

  // ── counts & facets over the union of the tier's arms ─────────────────────────────────

  /**
   * ONE TRANSACTION FOR A SEARCH ANSWER, shaped for its reads: the typo threshold (read only by
   * the typo tier's operator) and the word indexes kept over a table scan, the account's backfill
   * marker and whether its store is still importing — all in ONE statement, so an answer costs
   * begin, this, its reads and commit. A store with no session (the device) reads the marker and
   * the import on its own handle, no round trip away.
   */
  private async session<T extends object>(
    ctx: ServiceContext, d: Dialect, fn: (db: unknown, store: StoreFacts) => Promise<T>, followUp = false, limitMs?: number,
    kind: "words" | "filters" = "words",
  ): Promise<T & Coverage> {
    const covered = (out: T, open: boolean): T & Coverage => (open ? { ...out, importing: true as const } : out);
    /* A SUPERSEDED SEARCH STOPS BEFORE ITS FIRST STATEMENT. A queued transaction is reached by
       microtasks right after the holder's statement, before the engine reads the next request: a
       count or a summary takes one loop turn first; a page only checks, its path unchanged. */
    const sup = ctx.searchSupersede;
    // The server's gate is checked in line: a newer request is flagged as it arrives, and an await here would split
    // the transaction's first write.
    const gate: (() => Promise<void> | undefined) | null = sup === undefined ? null
      : sup.inline ? () => { sup.check(); return undefined; } : followUp ? () => sup.turn() : async () => sup.check();
    // Before the transaction: the probe runs on the handle, and memoized, once per handle.
    const facts = await storeIndexes(ctx.db);
    const { trigram, words, oldColumns } = facts;
    // The account's letters as the catalog's statistics estimate them, where they name it: a set read's walk of History whole.
    const estimated = facts.docs.get(ctx.accountId.toLowerCase());
    const letters = estimated === undefined ? {} : { letters: estimated };
    const setup = d.search.searchSession({
      typoThreshold: FUZZY_THRESHOLD, preferIndexes: true, ...(limitMs !== undefined ? { statementTimeoutMs: limitMs } : {}),
    });
    if (setup === null) {
      if (gate) { const g = gate(); if (g !== undefined) await g; }
      // Only words are found by the backfill: a read of filters alone never asks whether the mark stands.
      const [built, open] = await Promise.all(
        [kind === "filters" ? false : searchIndexBuilt(ctx.db as never, ctx.accountId), storeStillImporting(ctx)]);
      return covered(await fn(ctx.db, { built, trigram, words, oldColumns, docs: true, ...letters }), open);
    }
    const handle = poolKeyOf(ctx.db);
    const known = markerWritten.get(handle) ?? new Set<string>();
    markerWritten.set(handle, known);
    const tx = txOf(ctx);
    if (known.has(ctx.accountId)) {
      // The warm settings carry no parameter, so the import rides them with the account inlined.
      const warm = sql`select ${importOpen(d, ctx.accountId, ctx.now(), { inline: true })} as importing, s.* from (${setup}) s`;
      return tx(async (t) => {
        if (gate) { const g = gate(); if (g !== undefined) await g; }
        const { out, settings } = await afterSettingsRead(t, d, warm, () => fn(t, { built: true, trigram, words, oldColumns, docs: true, ...letters }));
        return covered(out, truthy(settings[0]?.[0]));
      });
    }
    // Scoped by the caller's account like every read below: a marker is one account's fact.
    const marker = passDone("search_index_backfill", ctx.accountId);
    const docs = sql`exists (select 1 from ${messageSearch} where ${messageSearch.accountId} = ${ctx.accountId})`;
    return tx(async (t) => {
      if (gate) { const g = gate(); if (g !== undefined) await g; }
      const [row] = await d.exec(t, sql`select ${marker} as built, ${importOpen(d, ctx.accountId, ctx.now())} as importing, ${docs} as docs, s.* from (${setup}) s`);
      const built = truthy(row?.[0]);
      if (built) {
        if (known.size >= MARKER_MEMO_MAX) known.clear();
        known.add(ctx.accountId);
      }
      return covered(await fn(t, { built, trigram, words, oldColumns, docs: truthy(row?.[2]), ...letters }), truthy(row?.[1]));
    });
  }

  /**
   * Run `fn` in a transaction shaped for a search read — the tier's typo threshold, and for the
   * counts, the word indexes kept over a table scan — or on the plain handle when nothing needs
   * shaping.
   */
  private async inSession<T>(
    ctx: ServiceContext, d: Dialect, opts: { tier: SearchTier; preferIndexes: boolean; statementTimeoutMs?: number },
    fn: (db: unknown) => Promise<T>,
  ): Promise<T> {
    const setup = d.search.searchSession({
      ...(opts.tier === "similar" ? { typoThreshold: FUZZY_THRESHOLD } : {}),
      preferIndexes: opts.preferIndexes,
      ...(opts.statementTimeoutMs === undefined ? {} : { statementTimeoutMs: opts.statementTimeoutMs }),
    });
    if (setup === null) return fn(ctx.db);
    return txOf(ctx)((t) => afterSettings(t, d, setup, () => fn(t)));
  }

  /**
   * How many messages the union of the branches matches — ONE count, each branch on its index — and
   * {@link importOpen}. On the server each branch reads at most {@link ADDRESS_EXACT_CAP} + 1: past
   * it the count is that cap, not exact.
   */
  private async count(ctx: ServiceContext, d: Dialect, branches: readonly SQL[]): Promise<[number, boolean, boolean]> {
    const capped = this.bounds(d);
    const ids = sql.join(branches.map((b, i) => (capped ? sql`(select id from (${b}) ${sql.raw("c" + String(i))} limit ${ADDRESS_EXACT_CAP + 1})` : b)), sql` union `);
    const rows = await this.inSession(ctx, d, { tier: "exact", preferIndexes: true }, (db) =>
      d.exec(db, sql`select ${d.castInt(sql`count(*)`)} as n, ${importOpen(d, ctx.accountId, ctx.now())} as importing from (${ids}) u`));
    const n = Number(rows[0]?.[0] ?? 0);
    const exact = !capped || n <= ADDRESS_EXACT_CAP;
    return [exact ? n : ADDRESS_EXACT_CAP, truthy(rows[0]?.[1]), exact];
  }

  /**
   * `total` and the facets over one tier's match set in ONE statement, the set read once — three
   * statements read it three times, 0.3 s each for a broad word on the desktop's store. POSITIONAL
   * rows `(kind, key, n, order, eight scalars, extras…)`: kind 0 the scalars and the caller's extra
   * columns, 1 a folder, 2 a sender in the SQL's own order. `arms` names statements `ids` reads.
   */
  private async facets(
    ctx: ServiceContext, db: unknown, d: Dialect, ids: SQL,
    arms?: { named: SQL; extras: readonly SQL[]; shaped?: true },
    grouped = false,
  ): Promise<{ total: number; facets: Facets; extras: number[]; conversations?: number }> {
    const now = ctx.now();
    const todayStart = new Date(now); todayStart.setUTCHours(0, 0, 0, 0);
    // The instant is a different literal on each store — an ISO string the server parses, a count
    // of milliseconds the device keeps — so it goes through the seam.
    const today = d.ts(todayStart);
    const d7 = d.ts(new Date(todayStart.getTime() - 7 * 86_400_000));
    const d30 = d.ts(new Date(todayStart.getTime() - 30 * 86_400_000));
    const n = (e: SQL): SQL => d.castInt(e);
    // Grouped, every count is of conversations (`h.conv`), and the conversations are one column more after the extras.
    const extras = grouped ? [...(arms?.extras ?? []), sql`${n(sql`count(distinct h.conv)`)} as cv`] : arms?.extras ?? [];
    const each = grouped ? sql`count(distinct h.conv)` : sql`count(*)`;
    // Typed: a subquery's bare `null` reads as text on the server, and a union refuses the mix.
    const nulls = sql.join(Array.from({ length: 8 + extras.length }, () => n(sql`null`)), sql`, `);
    const scalars = [
      sql`${each} filter (where h.unread)`, sql`${each} filter (where not h.unread)`,
      sql`${each} filter (where h.att)`, sql`${each} filter (where not h.att)`,
      sql`${each} filter (where h.date >= ${today})`,
      sql`${each} filter (where h.date >= ${d7} and h.date < ${today})`,
      sql`${each} filter (where h.date >= ${d30} and h.date < ${d7})`,
      sql`${each} filter (where h.date is null or h.date < ${d30})`,
    ].map((e, i) => sql`${n(e)} as ${sql.raw("c" + String(i))}`);
    const conv = grouped ? sql`, ${searchConversationKeySql(d, sql`m.thread_id`, sql`m.id`, this.folderExpr)} as conv` : sql``;
    const statement = sql`
      with ${arms ? sql`${arms.named}, ` : sql``}${arms?.shaped ? sql`h as (${ids})` : sql`u as (${ids}),
      h as (select m.unread as unread, m.has_attachments as att, ${SearchService.displayedDate} as date, m.from_address as addr, ${this.folderExpr} as folder${conv}
            from u join messages m on m.id = u.id left join folder_state fs on fs.message_id = m.id)`}
      select 0 as k, null as key, ${n(sql`count(*)`)} as n, 0 as o, ${sql.join([...scalars, ...extras], sql`, `)} from h
      union all
      select 1, folder, ${n(each)}, 0, ${nulls} from h group by folder
      union all
      select * from (
        select 2 as k, min(addr) as key, ${n(each)} as n, ${n(sql`row_number() over (order by ${each} desc, lower(addr) asc)`)} as o, ${nulls}
        from h group by lower(addr) order by ${each} desc, lower(addr) asc limit ${SENDER_FACET_LIMIT}) s`;
    const rows = await d.exec(db, statement);
    const num = (v: unknown): number => Number(v ?? 0);
    const head = rows.find((r) => num(r[0]) === 0) ?? [];
    const s = head.slice(4, 12).map(num);
    // No prototype: a folder named `__proto__` is a folder, not the prototype chain.
    const folder: Record<string, number> = Object.create(null);
    for (const r of rows) if (num(r[0]) === 1) folder[String(r[1])] = num(r[2]);
    const sender = rows.filter((r) => num(r[0]) === 2).sort((a, b) => num(a[3]) - num(b[3]))
      .map((r) => ({ address: String(r[1]), count: num(r[2]) }));
    const tail = head.slice(12).map(num);
    return {
      total: num(head[2]),
      facets: {
        folder,
        sender,
        unread: { true: s[0] ?? 0, false: s[1] ?? 0 },
        hasAttachments: { true: s[2] ?? 0, false: s[3] ?? 0 },
        date: { today: s[4] ?? 0, last7: s[5] ?? 0, last30: s[6] ?? 0, older: s[7] ?? 0 },
      },
      extras: grouped ? tail.slice(0, -1) : tail,
      ...(grouped ? { conversations: tail[tail.length - 1] ?? 0 } : {}),
    };
  }

  // ── filter → WHERE (account scope always first) ───────────────────────

  /**
   * The two date bounds are the only filter values CAST rather than compared: a non-instant
   * raises 22007 in Postgres and reached `withErrorEnvelope` as a 500 for a plainly bad request.
   * Refused HERE, not in `routes/search.ts`: `apps/sidecar/src/cloud-read.ts` calls
   * `searchService.search` directly, so a route check guards one door of two. TOTAL, through
   * the same `readInstant` as `MessageService.list`'s `beforeDate` and the schedule door's
   * `sendAt`: `new Date()` rolled February 30 into March 2 and read an offset-less time in the
   * server's zone, so a bound was a window nobody asked for.
   */
  private static instantOr400(value: string, field: string): Date {
    const read = readInstant(value);
    if (!read.ok) throw new ServiceError("validation_failed", 400, instantRefusal(field, read.why));
    return read.at;
  }

  /** The date Search displays: sender date, capped at arrival, or arrival alone. */
  private static readonly displayedDate = sql`case
    when m.date is null or m.date > m.arrived_at then m.arrived_at else m.date end`;

  /** The filters' dates, as {@link whereSql} writes them. */
  private static dateRanges(d: Dialect, f: SearchFilters): readonly [SQL, SQL] | null {
    if (f.dateFrom === undefined && f.dateTo === undefined) return null;
    const lo = f.dateFrom === undefined ? null : d.ts(SearchService.instantOr400(f.dateFrom, "dateFrom"));
    const hi = f.dateTo === undefined ? null : d.ts(SearchService.instantOr400(f.dateTo, "dateTo"));
    const range = (stamp: SQL): SQL => sql.join([
      ...(lo === null ? [] : [sql`${stamp} >= ${lo}`]),
      ...(hi === null ? [] : [sql`${stamp} <= ${hi}`]),
    ], sql` and `);
    const header = sql`m.date`;
    const arrival = d.arrivalKey(header, sql`m.arrived_at`);
    // Both arms can seek an existing index. For a missing or future header the arrival index
    // keys the actual arrival, exactly the value in the stamp.
    return [
      sql`(${range(header)} and (m.arrived_at is null or m.date <= m.arrived_at))`,
      sql`(${range(arrival)} and m.arrived_at is not null and (m.date is null or m.date > m.arrived_at))`,
    ];
  }

  private whereSql(d: Dialect, accountId: string, f: SearchFilters): SQL {
    // `deleted_at is null` unconditionally (mail 0065): search is a living view, and a deleted
    // or fully-expunged message must not come back as a hit over its stored (husked) headers.
    const preds: SQL[] = [sql`m.account_id = ${accountId}`, sql`m.deleted_at is null`];
    const inFolder = (id: SQL): SQL => sql`${SearchService.folderOf(id)} = ${f.folder}`;
    const folder = f.folder === undefined ? undefined : inFolder(sql`m.id`);
    if (f.sender !== undefined) preds.push(sql`lower(m.from_address) = lower(${f.sender})`);
    // The recipients' key and its index (mail 0154's key, stored by mail 0208), and for either side the From index beside it.
    if (f.to !== undefined) preds.push(d.search.recipient({ accountId, address: f.to }));
    if (f.party !== undefined) {
      preds.push(sql`(lower(m.from_address) = lower(${f.party}) or ${d.search.recipient({ accountId, address: f.party })})`);
    }
    // Literals, not bound booleans — see `boolLiteral`.
    if (f.unread !== undefined) preds.push(sql`m.unread = ${boolLiteral(f.unread)}`);
    if (f.hasAttachments !== undefined) preds.push(sql`m.has_attachments = ${boolLiteral(f.hasAttachments)}`);
    if (f.mailboxId !== undefined) preds.push(sql`m.mailbox_id = ${f.mailboxId}`);
    const ranges = SearchService.dateRanges(d, f);
    if (ranges !== null) preds.push(sql`(${ranges[0]} or ${ranges[1]})`);
    // LAST: the folder is the one filter that reads another row (the letter's folder state, by its key). A walk asks
    // its filters in this order, in the row it reads, so a letter another filter refuses is never asked its folder.
    if (folder !== undefined) preds.push(folder);
    const out = sql.join(preds, sql` and `);
    if (preds.length > 2) filteredWheres.add(out);
    // Other filters can give the probe a selective index of its own.
    if (d.name === "pg" && f.dateTo !== undefined && preds.length === 3) upperDateWheres.add(out);
    if (folder !== undefined && f.folder !== undefined) {
      folderWheres.add(out);
      folderParts.set(out, { rest: sql.join(preds.filter((p) => p !== folder), sql` and `), of: inFolder, accountId, name: f.folder });
    }
    return out;
  }
}

export const searchService = new SearchService();
