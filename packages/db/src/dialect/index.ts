/**
 * The two SQL dialects this schema runs on, and the one place that knows the difference. The same
 * engine runs against Postgres on a server and SQLite on a phone; this is the seam where "the
 * current timestamp", "lock this row", "search this text" become two things. The handle is chosen
 * by a BRAND its factory stamps, never by inspecting it: a shape test guesses right until a
 * version bump, and then the wrong arm runs, every statement parses, and a `FOR UPDATE` quietly
 * locks nothing. An unbranded handle is refused. The brand is a globally registered symbol, so
 * two copies of this package agree. Members with no caller yet were named by a census over the
 * engine's sources; each is exercised against a real store.
 */
import { PART_WORD_TAILS_BY_ENDING } from "./part-tails.js";
import { sql, type SQL } from "drizzle-orm";
import { pgDialect } from "./pg.js";
import { sqliteDialect } from "./sqlite.js";

export { pgDialect } from "./pg.js";
export {
  sqliteDialect, assertSqliteCapabilities, SQLITE_MINIMUM, onLocalNotify,
  deliverLocalNotifyAtCommit,
} from "./sqlite.js";

/** The SQL dialects the mail schema is written for. */
export type DialectName = "pg" | "sqlite";

/** Where a factory records which dialect its handle speaks. Registered, so copies agree. */
export const DIALECT_BRAND: unique symbol = Symbol.for("ohmail.db.dialect") as never;

/** Marks a `transaction` this module has already wrapped, so branding twice wraps once. */
const TRANSACTION_WRAPPED: unique symbol = Symbol.for("ohmail.db.dialect.txWrapped") as never;

/** Set on every handle a wrapped `transaction` hands its callback: a transaction, not the pool. */
export const IN_TRANSACTION_BRAND: unique symbol = Symbol.for("ohmail.db.inTransaction") as never;

/**
 * The account whose erasure fence this transaction's FIRST statement took (`erasure-fence.ts`
 * writes and reads it). A savepoint inherits it from its parent here: the share lock is the outer
 * transaction's and is held until that commits.
 */
export const ERASURE_FENCE_BRAND: unique symbol = Symbol.for("ohmail.db.erasureFence") as never;

/**
 * The account a handle is bound to (`bound.ts` mints and reads it). A transaction inherits it from
 * the handle it was opened on, and a savepoint from its transaction, as the fence's mark travels.
 */
export const BINDING_BRAND: unique symbol = Symbol.for("ohmail.db.binding") as never;

/**
 * Set on a server pool's handle where its factory registers its door (`bound.ts`), read through
 * every view of it, and carried to every transaction opened on either: a role and its policies
 * stand behind the statements of such a handle. A device's store never carries it.
 */
export const SERVER_POOL_BRAND: unique symbol = Symbol.for("ohmail.db.serverPool") as never;

/** Set on a transaction opened inside another one: a savepoint, never the outermost handle. */
export const SAVEPOINT_BRAND: unique symbol = Symbol.for("ohmail.db.savepoint") as never;

/** What the wrapper below stamps on every handle it hands out, beside the dialect brand. */
function intoTransaction<T extends object>(tx: T, parent: object): T {
  const from = parent as Record<symbol, unknown>;
  if (from[IN_TRANSACTION_BRAND] === true) {
    Object.defineProperty(tx, SAVEPOINT_BRAND, {
      value: true, enumerable: false, configurable: true, writable: false,
    });
  }
  Object.defineProperty(tx, IN_TRANSACTION_BRAND, {
    value: true, enumerable: false, configurable: true, writable: false,
  });
  const fence = from[ERASURE_FENCE_BRAND];
  if (typeof fence === "string") {
    Object.defineProperty(tx, ERASURE_FENCE_BRAND, {
      value: fence, enumerable: false, configurable: true, writable: false,
    });
  }
  const binding = from[BINDING_BRAND];
  if (binding !== undefined) {
    Object.defineProperty(tx, BINDING_BRAND, {
      value: binding, enumerable: false, configurable: true, writable: false,
    });
  }
  if (from[SERVER_POOL_BRAND] === true) {
    Object.defineProperty(tx, SERVER_POOL_BRAND, {
      value: true, enumerable: false, configurable: true, writable: false,
    });
  }
  return tx;
}

/**
 * Stamp a handle with the dialect it speaks. Called by the factories, by nobody else. The brand
 * is inherited by TRANSACTIONS, which is the point: a driver's transaction object is a fresh
 * object, and a property on the handle does not travel to it — yet almost every statement runs
 * inside one. Passing the dialect as a parameter grows an argument through every intermediate
 * function; stamping at each site means remembering, and forgetting is a refusal deep inside a
 * request. So branding a handle also wraps its `transaction`, recursively, so SAVEPOINTs are
 * branded to any depth. Wrapping is idempotent, and the wrapper is an OWN property, so two
 * handles from one driver do not interfere.
 */
export function brandDialect<T extends object>(db: T, name: DialectName): T {
  Object.defineProperty(db, DIALECT_BRAND, {
    value: name, enumerable: false, configurable: true, writable: false,
  });

  type TxFn = (fn: (tx: object, ...inner: unknown[]) => unknown, ...rest: unknown[]) => unknown;
  const holder = db as { transaction?: TxFn };
  const original = holder.transaction;
  if (typeof original === "function"
    && (original as unknown as Record<symbol, unknown>)[TRANSACTION_WRAPPED] !== true) {
    const wrapped = function (this: unknown, fn: (tx: object, ...i: unknown[]) => unknown, ...rest: unknown[]) {
      // The parent is the handle the call was made on: a bound view inherits this method from
      // its pool handle, and its transaction must carry the view's binding, not the pool's none.
      const parent = typeof this === "object" && this !== null ? this : db;
      return original.call(this, (tx: object, ...inner: unknown[]) =>
        fn(intoTransaction(brandDialect(tx, name), parent), ...inner), ...rest);
    } as TxFn;
    Object.defineProperty(wrapped, TRANSACTION_WRAPPED, { value: true, enumerable: false });
    Object.defineProperty(db, "transaction", {
      value: wrapped, enumerable: false, configurable: true, writable: true,
    });
  }
  return db;
}

/**
 * Refuse a result whose columns cannot be told apart.
 *
 * Two columns of one name collapse into a single object key before anything here can see them, so
 * the row would come back SHORTER than the statement selected, with no error. Refusing names the
 * fix — alias them — instead of returning a row whose shape depends on the statement's spelling.
 */
export function assertDistinct(names: readonly string[]): void {
  const seen = new Set<string>();
  const duplicated = names.filter((n) => (seen.has(n) ? true : (seen.add(n), false)));
  if (duplicated.length > 0) {
    throw new Error(
      `this statement selects more than one column named ${[...new Set(duplicated)].map((n) => `'${n}'`).join(", ")}. ` +
      "Rows are returned positionally and duplicate names collapse before they can be ordered — " +
      "give each column a distinct alias.",
    );
  }
}

/**
 * Refuse a comparison of fewer than two values.
 *
 * The device store spells {@link Dialect.greatest} as `max`, and `max` with one argument there is
 * the AGGREGATE rather than the row-wise comparison — so a single-argument call runs, returns one
 * row where the caller expected many, and reports nothing. The server cannot produce that
 * mistake, which is exactly why it has to be refused in the shared contract rather than on the
 * arm that suffers it.
 */
/**
 * Refuse a JSON key this seam cannot address on both stores.
 *
 * The server takes the key as a value; this store takes a quoted PATH, and a key holding `"` or a
 * backslash cannot be quoted into one — the path would parse as something else, or not at all, and
 * the read would answer NULL for a key that is there. No header name or metadata key in this
 * schema holds either character, so refusing is the honest answer rather than an escape scheme
 * nobody can check.
 */
export function assertJsonKey(key: string): string {
  if (/["\\]/.test(key)) {
    throw new Error(
      `a JSON key addressed through this seam may not hold a quote or a backslash and this one ` +
      `holds ${JSON.stringify(key.replace(/[^"\\]/g, ""))}: the device store addresses a key by ` +
      "quoted path, where either character means something else.",
    );
  }
  return key;
}

export function assertComparable(count: number): void {
  if (count < 2) {
    throw new Error(
      `a largest-of comparison needs at least two values and was given ${count}. On the device ` +
      "store this member is spelled `max`, where one argument is the AGGREGATE — it would " +
      "collapse the result set instead of comparing within a row, and answer without failing.",
    );
  }
}

/**
 * Give a handle the dialect of the handle it came from. A driver's transaction object is not the
 * connection it was opened on — it is a fresh object, and the brand does not travel to it.
 * Anything that opens a transaction and builds a repository around the transaction handle is
 * holding something unbranded, and the refusal in `dialectOf` fires on its first locking
 * statement rather than where the mistake was made. Passing both handles says where the answer
 * came from — the part a bare `brandDialect(tx, "pg")` at the call site would be guessing.
 */
export function carryDialect<T extends object>(from: unknown, to: T): T {
  return brandDialect(to, dialectOf(from));
}

/**
 * Which dialect this handle speaks — or a refusal.
 *
 * The refusal is the point. A handle that reaches a service without a brand came from a factory
 * that has not been taught about the second dialect, and answering "pg" for it would make every
 * unbranded path silently Postgres-only on a device that has no Postgres.
 */
export function dialectOf(db: unknown): DialectName {
  const name = (db as Record<symbol, unknown> | null)?.[DIALECT_BRAND];
  if (name === "pg" || name === "sqlite") return name;
  throw new Error(
    "this database handle carries no dialect brand, so no statement can be composed for it. " +
      "Every factory that opens a handle must call brandDialect(db, …); a handle that reaches " +
      "here unbranded came from one that does not yet know there are two dialects.",
  );
}

/**
 * HOW STRONG A ROW LOCK IS — the four strengths the server distinguishes.
 *
 * Absent means `"update"`, which is the exclusive one and the one most callers want. The others
 * are here because SITES ALREADY USE THEM and a port may not quietly promote one: a shared lock
 * lets other readers through and a key-share lock only blocks changes to the key, so rewriting
 * either as `"update"` would serialize traffic the site deliberately does not serialize. That is a
 * change to what the statement DOES on the server, made while porting it to a second store — which
 * is exactly the substitution a seam exists to prevent.
 */
export type LockMode = "update" | "share" | "key share" | "no key update";

/** A row-locking request, in the terms both dialects can be asked in. */
export interface LockOptions {
  /** Restrict the lock to these tables, the way `FOR UPDATE OF <table>` does. */
  readonly of?: unknown;
  /** Skip rows another transaction already holds instead of waiting for them. */
  readonly skipLocked?: boolean;
  /** How strong. Absent is `"update"` — see {@link LockMode}. */
  readonly mode?: LockMode;
}

/** The two text-search arms, each as the predicate that selects and the expression that ranks. */
export interface SearchArm {
  readonly pred: SQL;
  readonly rank: SQL;
  /** Optional rank over the filtered, newest candidates (m.rowid, m.id and m.date). */
  readonly filteredRank?: SQL;
  /** Optional newest matches under the filters, with rank computed only inside the cut. */
  readonly newest?: (where: SQL, cut: number, folder?: string) => SQL;
}
/**
 * The typo arm: `guesses`, where the store has one, is `pred` with the typed word as a run-time value,
 * which the same index serves but the planner does not price over the column's statistics.
 */
export interface FuzzyArm extends SearchArm { readonly guesses?: SQL }

/**
 * The parts a message's search document is built from (mail 0125), each already bounded by the
 * caller: subject and the people (sender and recipients, names and addresses), weighted in that
 * order by the store that has weights, and the text: the body, then the file names, whole and in
 * parts, which are words of the text alone.
 */
export interface SearchDocumentParts {
  readonly subject: string;
  readonly people: string;
  readonly body: string;
}

/**
 * The mail corpus's two WORD arms, each on its own index: `head` (subject, people) ranked by
 * relevance, `text` (the body, the file names) ranked by RECENCY — a broad word must not rank
 * every body it occurs in, and newest-first is the order a reader scans a body match in.
 */
export interface MailWordArms {
  readonly head: SearchArm;
  readonly text: SearchArm;
  /** `text` reads the whole letter: each operand in any part, joined as typed ({@link straddlesParts}). */
  readonly across?: boolean;
  /**
   * No excluded operand anywhere in the letter. Not in `head` or `text`: the caller holds every arm
   * and the typo tier to it, on rows an arm has already cut where the store can.
   */
  readonly excluded?: SQL;
  /** Each excluded operand's letters as single-vector terms over `s`: `excluded` holds exactly where none does. */
  readonly excludedTerms?: readonly SQL[];
  /**
   * With an exclusion, one per `or` group: `pred`, every operand of the group in the text and no
   * excluded one anywhere, read off the text index alone (an exclusion there is the index's own);
   * `letter`, the group's operands each in any part. `whole`: one operand, so `pred` and `head` held
   * to `excluded` are every match of the group, and `letter` is not read.
   */
  readonly alone?: ReadonlyArray<{ readonly pred: SQL; readonly letter: SQL; readonly whole: boolean }>;
}

/**
 * Postgres's `english` stopwords (`tsearch_data/english.stop`), which its parser drops from a query
 * and a part-word arm alike. `and`, `or` and `not` are among them, so FTS5's operator words go too.
 * The device's index keeps every word, so a query that kept one asked for a word the server never asks for.
 */
export const ENGLISH_STOPWORDS: ReadonlySet<string> = new Set(`
  i me my myself we our ours ourselves you your yours yourself yourselves he him his
  himself she her hers herself it its itself they them their theirs themselves what which who
  whom this that these those am is are was were be been being have has had
  having do does did doing a an the and but if or because as until while
  of at by for with about against between into through during before after above below to
  from up down in out on off over under again further then once here there when
  where why how all any both each few more most other some such no nor not
  only own same so than too very s t can will just don should now
`.trim().split(/\s+/));

/** Between words, as `websearch_to_tsquery` reads them: `! & | ( ) < :` separate ANDed words. */
const QUERY_SEPARATOR = /[\s!&|()<:]/u;
/** A join the server's parser keeps inside one token (`sign-in`, `3.14`, `and/or`, an address). */
const WORD_JOIN = /^[-./@]$/;

/** The letter-and-digit runs of `text` as NFC, so a decomposed umlaut cannot split a word: the normalized text, and the run matches in it. */
function nfcRuns(text: string) {
  const nfc = text.normalize("NFC");
  return { text: nfc, matches: [...nfc.matchAll(/[\p{L}\p{N}]+/gu)] };
}

/** One typed operand's letter-and-digit runs, a stopword at either end dropped unless joined; null if none stay. */
export function operandRuns(text: string): string[] | null {
  const { text: nfc, matches } = nfcRuns(text);
  const runs = matches.map((m) => ({ w: m[0], at: m.index, end: m.index + m[0].length }));
  const bound = (i: number): boolean =>
    (i > 0 && WORD_JOIN.test(nfc.slice(runs[i - 1]!.end, runs[i]!.at)))
    || (i < runs.length - 1 && WORD_JOIN.test(nfc.slice(runs[i]!.end, runs[i + 1]!.at)));
  const drop = (i: number): boolean => ENGLISH_STOPWORDS.has(runs[i]!.w.toLowerCase()) && !bound(i);
  let lo = 0;
  let hi = runs.length - 1;
  while (lo <= hi && drop(lo)) lo++;
  while (hi >= lo && drop(hi)) hi--;
  return lo > hi ? null : runs.slice(lo, hi + 1).map((r) => r.w);
}

/** One operand as typed: a word, a punctuated word or a quoted span. */
export interface QueryOperand { readonly text: string; readonly quoted: boolean }
/** A query's operands: `or`-separated groups of ANDed operands, and the excluded ones. */
export interface QueryOperands {
  readonly any: ReadonlyArray<ReadonlyArray<QueryOperand>>;
  readonly none: ReadonlyArray<QueryOperand>;
}

/**
 * THE QUERY'S OPERANDS, as `websearch_to_tsquery` reads the typed text: a quoted span or a run of
 * non-separators is one operand, `-` before one excludes it (`--` does not), a bare `or` between
 * operands starts another group, and an operand of stopwords alone is dropped. Both stores read a
 * query's structure from here.
 */
export function queryOperandsOf(q: string): QueryOperands {
  const any: QueryOperand[][] = [[]];
  const none: QueryOperand[] = [];
  for (const { text, quoted, negated } of queryTokens(q)) {
    if (!quoted && !negated && /^or$/i.test(text)) {
      if (any[any.length - 1]!.length > 0) any.push([]);
      continue;
    }
    if (operandRuns(text) === null) continue;
    (negated ? none : any[any.length - 1]!).push({ text, quoted });
  }
  if (any[any.length - 1]!.length === 0) any.pop();
  return { any, none };
}

/**
 * The typed words of each side of a bare `or` (stopwords kept, excluded operands left out), or null
 * without one: what the part, substring and file-name arms read side by side.
 */
export function orSidesOf(q: string): string[] | null {
  const sides: string[][] = [[]];
  let split = false;
  for (const { text, quoted, negated } of queryTokens(q)) {
    if (negated) continue;
    if (!quoted && /^or$/i.test(text)) {
      split = true;
      if (sides[sides.length - 1]!.length > 0) sides.push([]);
      continue;
    }
    sides[sides.length - 1]!.push(quoted ? `"${text}"` : text);
  }
  return split ? sides.filter((s) => s.length > 0).map((s) => s.join(" ")) : null;
}

/** Every typed token, `or` and stopwords included: a quoted span or a run of non-separators. */
function queryTokens(q: string): Array<QueryOperand & { readonly negated: boolean; readonly start: number }> {
  const out: Array<QueryOperand & { readonly negated: boolean; readonly start: number }> = [];
  let dashes = 0;
  for (let i = 0; i < q.length;) {
    const c = q[i]!;
    if (QUERY_SEPARATOR.test(c)) { i++; continue; }
    if (c === "-") { dashes++; i++; continue; }
    let text: string;
    let start: number;
    const quoted = c === '"';
    if (quoted) {
      const close = q.indexOf('"', i + 1);
      text = q.slice(i + 1, close < 0 ? q.length : close);
      start = i + 1;
      i = close < 0 ? q.length : close + 1;
    } else {
      let j = i;
      while (j < q.length && q[j] !== '"' && !QUERY_SEPARATOR.test(q[j]!)) j++;
      text = q.slice(i, j);
      start = i;
      i = j;
    }
    out.push({ text, quoted, negated: dashes % 2 === 1, start });
    dashes = 0;
  }
  return out;
}

/**
 * Can the operands sit in different parts of one letter: two ANDed, or one excluded? Past
 * {@link PART_MAX_WORDS} operands asked no: each costs one index read per part, so the query is read
 * per part. An excluded operand never counts: the stores ask all of them of a letter at once.
 */
export function straddlesParts(ops: QueryOperands): boolean {
  const asked = ops.any.reduce((n, g) => n + g.length, 0);
  return asked <= PART_MAX_WORDS && (ops.none.length > 0 || ops.any.some((g) => g.length > 1));
}

/**
 * The mail arms for rows that have NO search document yet — the pre-0125 columns, each branch its
 * own index-served predicate. The caller ANDs every branch with "no document" and reads them only
 * while the account's backfill is unfinished. `null` on a store whose word index covers every row.
 */
export interface UnindexedMailArms {
  /** Per part, whatever the query: a predicate across the two tables is served by neither GIN. */
  readonly words: MailWordArms;
  /** {@link Dialect.search.partWords} over the pre-0125 columns; `null` when the query has no part. */
  readonly part: MailWordArms | null;
  readonly substring: readonly SearchArm[];
  readonly fuzzy: readonly SearchArm[];
  /** No excluded operand in the subject or the body: what every branch over these columns is held to. */
  readonly excluded?: SQL;
}

/**
 * The mark between the substring corpus's header text and its file names (`message_search.terms`):
 * U+001F, which the writer takes out of every part first, and writes only for a letter with a file
 * name. The server reads each side apart, each through its own trigram index.
 */
export const SEARCH_NAMES_MARK = "\u001f";

/** `q` inside a text, as a LIKE pattern that takes a backslash, `%` and `_` as typed (each escaped with a backslash). */
export function containsPattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, "\\$&")}%`;
}

/** From this many characters a query word is also read as the START of a longer word. */
export const PART_PREFIX_MIN_CHARS = 4;
/** More words than this and the part-word arm stays shut: each word costs one prefix read. */
export const PART_MAX_WORDS = 8;
/** The same over the sides of a bare `or`, in all ({@link partSidesOf}): every read of the arm plans each side's prefixes. */
export const PART_OR_MAX_WORDS = 4;

/**
 * The endings a stemmer strips past a part's fourth letter, for THIS part: `elevatio` + `n` is
 * `elevation`, whose stem `elev` a prefix read of `elevatio` cannot reach. Keyed by the part's
 * last two letters (`part-tails.ts`, derived under both stores' stemmers), so a part carries about
 * 11 tails where the flat list carried 290; a part whose ending no word has carries none. The
 * server's arm reads the part plus each tail as whole words its stemmer reduces; the device reads
 * a part's start in tables that do not stem (mail 0175) and needs none.
 */
export function partWordTails(part: string): readonly string[] {
  return PART_WORD_TAILS_BY_ENDING[part.toLowerCase().slice(-2)] ?? [];
}

/** A typed path, filename, domain, or address prefix. A period on a single word is sentence punctuation. */
export function compoundPrefixOf(text: string): { text: string; first: string } | null {
  if (!/^\/?[\p{L}\p{N}][\p{L}\p{N}./@+_-]*$/u.test(text)) return null;
  const first = /^\/?([\p{L}\p{N}]+)/u.exec(text)?.[1];
  if (first === undefined || first.length < 2) return null;
  const shape = text.endsWith(".") ? text.slice(0, -1) : text;
  if (!/[./@+]/u.test(shape)) return null;
  // The existing lexical arm owns decimals and other digit-only compounds.
  if (!/\p{L}/u.test(shape)) return null;
  return { text: text.toLowerCase(), first: first.toLowerCase() };
}

/** Bounded, unquoted positive operands that keep the typed separators. */
export function compoundOperandsOf(ops: QueryOperands, reads = compoundPrefixOf): boolean {
  const terms = ops.any.flat();
  return terms.length <= PART_MAX_WORDS && terms.some((o) => !o.quoted && reads(o.text) !== null);
}

/**
 * The words of a query as the part-word arm reads them — letter and digit runs, as typed — or
 * `null` when the arm has nothing to add: no word reaches {@link PART_PREFIX_MIN_CHARS}, or there
 * are more than {@link PART_MAX_WORDS}. Both stores' `partWords` take their words from here.
 */
export function partWordsOf(q: string): string[] | null {
  const words = nfcRuns(q).matches.map((m) => m[0]);
  if (words.length === 0 || words.length > PART_MAX_WORDS) return null;
  return words.some((w) => [...w].length >= PART_PREFIX_MIN_CHARS) ? words : null;
}

/**
 * The sides of a bare `or` the part-word arm reads as one (each with {@link partWordsOf}), or null
 * when none has a part or, with several, their words are more than {@link PART_OR_MAX_WORDS} in all.
 */
export function partSidesOf(qs: readonly string[]): string[] | null {
  const open = qs.filter((q) => partWordsOf(q) !== null);
  const n = open.reduce((k, q) => k + partWordsOf(q)!.length, 0);
  return open.length === 0 || (open.length > 1 && n > PART_OR_MAX_WORDS) ? null : open;
}

/** Part-word arms of several sides as one, any side matching: over the whole letter once a side straddles. */
export function anyPartArms(arms: readonly MailWordArms[]): MailWordArms {
  if (arms.length === 1) return arms[0]!;
  const or = (ps: SQL[]): SQL => sql`(${sql.join(ps, sql` or `)})`;
  const rank = arms[0]!.text.rank;
  if (arms.some((a) => a.across === true)) {
    const letter = or(arms.map((a) => (a.across === true ? a.text.pred : sql`(${a.head.pred} or ${a.text.pred})`)));
    return { head: { pred: letter, rank }, text: { pred: letter, rank }, across: true };
  }
  return { head: { pred: or(arms.map((a) => a.head.pred)), rank: arms[0]!.head.rank }, text: { pred: or(arms.map((a) => a.text.pred)), rank } };
}

/** Does the part-word arm keep word `i`: not a stopword, unless the last and long (`over` starts `overview`)? */
export function partWordKept(words: readonly string[], i: number): boolean {
  return !ENGLISH_STOPWORDS.has(words[i]!.toLowerCase()) || (i === words.length - 1 && [...words[i]!].length >= PART_PREFIX_MIN_CHARS);
}

/**
 * The part-word arm's kept words ({@link partWordsOf} indices) of each typed token that keeps one,
 * when the query straddles the letter's parts and two tokens do; else null, and the arm reads the
 * query per part. A token's words stay in one part: `anna@club.ch` is never `anna` in the sender
 * and `club` in the text.
 */
export function partOperandsOf(q: string): number[][] | null {
  const words = partWordsOf(q);
  if (words === null) return null;
  const ops = queryOperandsOf(q);
  // One positive group needs no straddle: the kept-word pass below still sees the stopwords, and out.length > 1 decides whether a split survives.
  if (ops.any.length !== 1 && !straddlesParts(ops)) return null;
  const out: number[][] = [];
  let at = 0;
  for (const { text } of queryTokens(q)) {
    const n = nfcRuns(text).matches.length;
    const kept = Array.from({ length: n }, (_, j) => at + j).filter((i) => partWordKept(words, i));
    if (kept.length > 0) out.push(kept);
    at += n;
  }
  return at === words.length && out.length > 1 ? out : null;
}

/**
 * pg_trgm's distinct trigrams of an ASCII query, as `show_trgm` lists them: lower-cased, each run
 * of letters and digits a word padded `"  w "`. `null` outside printable ASCII, where pg_trgm's
 * word characters and its hashed multibyte trigrams are the locale's to decide, not this copy's.
 */
export function typoTrigramsOf(q: string): string[] | null {
  if (!/^[\x20-\x7e]*$/.test(q)) return null;
  const out = new Set<string>();
  for (const w of q.toLowerCase().split(/[^a-z0-9]+/)) {
    if (w === "") continue;
    const padded = `  ${w} `;
    for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  }
  return [...out];
}

/**
 * How many `ss` of one text {@link eszettForms} reads both ways; past it the rest stay `ss`, and a
 * typed ß outside the limit is kept as the literal text too, so a pasted spelling still reads.
 */
export const ESZETT_FOLD_MAX = 3;

/**
 * THE ß/ss FOLD, the one function every store's search reads a typed text through: the text with
 * every ß (and ẞ) as `ss`, then every combination of its first {@link ESZETT_FOLD_MAX} `ss` as `ß`,
 * so `Strassenbahn` and `Straßenbahn` ask for the same forms. A text with neither is `[text]`
 * alone, so a query without them reads exactly as before. The first form is always the folded one.
 */
export function eszettForms(text: string): string[] {
  // An excluded word (`-strasse`) stays literal, so each form's exclusion never admits the other;
  // the positive gaps around it fold, so both spellings still read. The tokenizer owns quote
  // boundaries and dash parity.
  let folded = "";
  const at: number[] = [];
  const feed = (slice: string): void => {
    const converted = slice.replace(/[ßẞ]/g, "ss");
    for (const m of converted.matchAll(/ss/gi)) {
      if (at.length >= ESZETT_FOLD_MAX) break;
      at.push(folded.length + m.index);
    }
    folded += converted;
  };
  let cursor = 0;
  if (text.includes("-")) {
    for (const t of queryTokens(text).filter((t) => t.negated)) {
      feed(text.slice(cursor, t.start));
      folded += t.text;
      cursor = t.start + t.text.length;
    }
  }
  feed(text.slice(cursor));
  if (at.length === 0) return [text];
  const forms: string[] = [];
  for (let mask = 0; mask < 1 << at.length; mask++) {
    let out = "";
    let from = 0;
    at.forEach((i, bit) => {
      out += folded.slice(from, i) + ((mask >> bit) & 1 ? "ß" : folded.slice(i, i + 2));
      from = i + 2;
    });
    forms.push(out + folded.slice(from));
  }
  // The limit spends its sites on earlier ss, so a pasted ß spelling can lose its own fold:
  // the typed text is kept as a literal alongside, once, so the exact query still reads.
  if (text.includes("ß") && !forms.includes(text)) forms.push(text);
  return forms;
}

/**
 * One JSON array's elements as a joinable relation — see {@link Dialect.jsonArrayElements}.
 *
 * Four fragments rather than one because the element is a different KIND of thing on each store,
 * and a caller deriving the last two from `value` would be correct on one of them.
 */
export interface JsonElements {
  /** The relation to join, aliased. */
  readonly from: SQL;
  /** One element, in whatever the store's own terms are. */
  readonly value: SQL;
  /** TRUE when the element is a JSON string. */
  readonly isString: SQL;
  /** The element as SQL text — unquoted, so it compares against ordinary strings. */
  readonly text: SQL;
}

/**
 * The whitespace `String.prototype.trim` strips that both stores can also strip, as a BOUND value.
 *
 * Bound rather than written into the SQL: the server reads backslash escapes in a string literal
 * and this store does not, so one literal spelling cannot mean the same set in both. The set is
 * the server's `[[:space:]]` in the C locale, which is the class the away-responder predicate was
 * written against — Unicode whitespace is outside it on purpose and is a named residual there.
 */
export const SQL_TRIM_BLANK = " \t\n\r\f\v";

/**
 * Which body of text a search is over — named, because neither store can be told in columns. The
 * server searches a generated `tsvector` column on the row; this store cannot have one, so the
 * same text lives in a separate full-text table joined by `rowid`. A caller passing COLUMNS could
 * describe the first arrangement and not the second, so it would be passing the server's shape
 * through a dialect-free parameter. A name instead; the seam owns the mapping. `mail` is the
 * message corpus (subject, sender, stored body, joined as `m` and `b`); `kb` is the knowledge
 * base's own entries.
 */
export type SearchCorpus = "mail" | "kb";

/**
 * Every construct the engine uses that the two dialects spell differently.
 *
 * Each member is a question with two correct answers, not a Postgres feature with a SQLite
 * apology. Where SQLite's answer is "nothing to do" — the row locks — that is stated here with
 * the reason, because a no-op whose justification lives somewhere else is a bug waiting for a
 * reader who does not know why it is safe.
 */
/**
 * HOW MUCH WRITE-AHEAD LOG MAY STAND BEHIND THE LAST FOLD — the one bound both stores take
 * ({@link Dialect.foldLog}), asked where a DRAIN ENDS and never inside one: a fold re-logs every
 * page touched after it as a full page image, 11.4 MB a fold on a warm import, so one per cycle
 * cost a third of the throughput. It bounds the REPLAY a launch owes after a kill, NOT the loss
 * window — the log is opened `O_DSYNC`. Between folds that bound is the store's own five-minute
 * checkpointer: a kill a whole interval deep reopened to its first row in 751 ms.
 */
export const INGEST_FOLD_WAL_BYTES = 64 * 1024 * 1024;

/** Where the log stood at the last fold {@link Dialect.foldLog} took. Opaque to callers. */
export interface LogMark {
  /** …against {@link INGEST_FOLD_WAL_BYTES}. */
  folded: string | null;
}

/** The bound, carried rather than read, so both stores take the one the caller states. */
export interface LogBounds {
  foldBytes: number;
}

/** What one {@link Dialect.foldLog} call did, and where the log stands after it. */
export interface LogFold {
  /** Whether this call folded the log in — a checkpoint. */
  folded: boolean;
  /** Growth since the last fold, in bytes, or `null` where the store cannot say. */
  grewBytes: number | null;
  /** The mark to pass back next time; carried whole. */
  mark: LogMark;
}

export interface Dialect {
  readonly name: DialectName;

  /** The current instant, as the schema's timestamp columns store it. */
  now(): SQL;

  /** A JavaScript instant plus the microseconds a database clock can store beyond it. */
  ts(at: Date, micros?: number): SQL;
  /** The part of a timestamp lost when reading it as a Date, from 0 to 999. */
  subMillis(at: SQL | unknown): SQL<number>;

  /**
   * The SAME literal where the value may be absent — a compare-and-set on a nullable stamp.
   *
   * A member and not a caller's ternary, because the caller that wrote one wrote `${at}` instead:
   * a bare `Date` interpolated into a raw fragment carries NO column encoder, so the server binds
   * it as TEXT and the device store binds it as SQL NULL or refuses it outright. Measured on the
   * phone's release guard — `IS NOT DISTINCT FROM` then matched no row on every poll and the
   * person's stop was never recorded.
   */
  tsOrNull(at: Date | null): SQL;

  castInt(value: SQL | unknown): SQL;
  castText(value: SQL | unknown): SQL;
  castUuid(value: SQL | unknown): SQL;
  castJsonb(value: SQL | unknown): SQL;

  /**
   * Take the rows this query returns for the rest of the transaction, at {@link LockMode} strength.
   *
   * On SQLite this is the identity for EVERY mode, and that is not a weakening: the engine store is
   * reached through ONE serialized connection, so there is no second writer for a lock to exclude.
   * A second connection to the same file does not contend, it fails — `database is locked` — so
   * the serialization is the guarantee, and row locking would be a second mechanism for something
   * already true. The mode is meaningless there for the same reason: the strengths differ only in
   * WHICH other writers they admit, and there are none.
   */
  forUpdate<Q>(q: Q, opts?: LockOptions): Q;

  /** As {@link forUpdate}, and pass over rows another transaction is holding. */
  skipLocked<Q>(q: Q, opts?: Omit<LockOptions, "skipLocked">): Q;

  /**
   * Hold a named lock for the rest of the transaction, keyed by a class and a string.
   *
   * A no-op on SQLite for {@link forUpdate}'s reason: the lock exists to order writers, and
   * there is exactly one.
   */
  advisoryLock(tx: unknown, lockClass: number | bigint, key: string): Promise<void>;

  /**
   * Announce that a channel has something new, delivered when the transaction commits.
   *
   * The two deliveries are genuinely different and callers must not assume the server's. Postgres
   * queues the notification and hands it to listeners on OTHER connections at commit. SQLite has
   * no such thing, so the payload goes to an in-process emitter and reaches only this program —
   * which is the whole audience on a device, where the reader and the writer are one process.
   */
  notify(tx: unknown, channel: string, payload: string): Promise<void>;

  /** Case-insensitive containment, in each dialect's own spelling. */
  ilike(column: SQL | unknown, pattern: string): SQL;

  /**
   * TRUE when the column holds at least one character that is not whitespace. The rule router
   * ranks a rule by which of its terms are present, and "present" must mean the same in SQL as in
   * the evaluator: a term of `' '` is BARE. The server says that with a regex character class;
   * this store has no regex operator at all — a query using one fails with a syntax error, not a
   * wrong answer. The class is `SUBJECT_TERM_TRIM` in `rules.ts` spelled in SQL, and the pg test
   * checks the two agree over every one of its six characters.
   */
  hasNonBlank(column: SQL | unknown): SQL;

  /**
   * THE DOMAIN OF AN ADDRESS — everything after the FIRST `@`, lower-cased.
   *
   * Here because the two stores spell it with different functions and the answer has to be the
   * SAME SET on both: a domain rule decides which of somebody's mail moves, and a phone that read
   * the question differently from the server would file a different set of messages.
   *
   * The FIRST `@` is the whole point and is not incidental. `split_part(addr, '@', 2)` disagrees on
   * an address containing two, and `like '%@corp.com'` — the spelling that needs no function at
   * all — matches `a@b@corp.com`, which belongs to `b@corp.com`, as well as having no index. Both
   * implementations below are the same statement about the same first separator.
   */
  domainOf(address: SQL | unknown): SQL;

  /** A duration, as the timestamp columns can be offset by it. */
  interval(ms: number): SQL;

  /**
   * A timestamp truncated to whole milliseconds — a member and NOT a deletion, which is why it
   * exists. The server stores microseconds and the sort key must round-trip through a JavaScript
   * `Date`, which carries milliseconds; otherwise a keyset cursor cannot name the row it stopped
   * at — the value handed out is short by the microseconds and the resuming comparison never
   * matches. The device store keeps epoch milliseconds already, so there the answer is the value
   * itself. Dropping the call would be correct on one store and silently wrong on the other —
   * exactly the shape this seam refuses.
   */
  truncMs(at: SQL | unknown): SQL;

  /**
   * A row-locking clause as TEXT, for the one statement no builder can reach. {@link forUpdate}
   * is the member to use and takes a QUERY, which is what makes it safe: it attaches only to
   * something the builder is composing and can name the table. This one emits the clause itself —
   * the sharper tool — because a subselect written as raw SQL has no builder to attach to; the
   * site that needs it carries a measured note (embedding a locked builder there rendered
   * something else and turned twelve of fifteen send cases red against real Postgres). On the
   * device store the clause is EMPTY: one serialized writer, nothing to exclude, nothing to skip.
   */
  lockClause(opts?: LockOptions): SQL;

  /**
   * A JSON array's elements as ROWS, joined into a statement's FROM. `from` is the source
   * expression, `value` names one element inside it — two fragments, because the stores put the
   * element in different places: the server's function yields the element as the aliased
   * relation's single column; this store's yields a table whose element is a NAMED column.
   * `isString` and `text` are NOT derivable from `value`: the server's element is a JSON value
   * (`jsonb_typeof`, `#>> '{}'`); this store's is already an SQL value, where `json_type` over it
   * is a malformed-JSON error and the text is the value itself. NO ORDINALITY: the stores spell
   * position differently enough that a statement needing element ORDER must not use this.
   */
  jsonArrayElements(source: SQL | unknown, alias: string): JsonElements;

  /**
   * The value at one top-level KEY of a JSON document, as this store's JSON type.
   *
   * The server takes the key itself; this store takes a path, so the key is quoted into one here
   * rather than at the caller — a key holding `.` or `[` is an ordinary key and a silently
   * different path. A key that cannot be quoted is refused rather than composed.
   *
   * Feeds {@link jsonIsArray} and {@link jsonArrayElements}; a MISSING key yields SQL NULL on both,
   * which every predicate over it then reads as false.
   */
  jsonGet(document: SQL | unknown, key: string): SQL;

  /**
   * The TEXT at one top-level key of a JSON document — a string value as an SQL string, NULL when
   * the key is missing — for comparing a stored field with an SQL value. {@link jsonGet} is the
   * JSON twin; the key is guarded the same way.
   */
  jsonText(document: SQL | unknown, key: string): SQL;

  /** Is this JSON value an array? Asked of {@link jsonGet}'s answer, never of an SQL value. */
  jsonIsArray(value: SQL | unknown): SQL;

  /**
   * `patch`'s top-level keys written over `document`'s, the rest of `document` surviving. The
   * server's `||` is this by construction. This store has no such operator — `||` there is string
   * CONCATENATION, so the server's spelling would produce two JSON documents stuck end to end —
   * and its `json_patch` is RFC 7396, which merges nested objects and DELETES a key whose patch
   * value is null. Neither is what callers mean, so the arm is spelled out. Key ORDER differs;
   * the value is read back through a JSON parse on both, so nothing depends on it. A NULL
   * `document` reads as `{}`.
   */
  jsonMergeShallow(document: SQL | unknown, patch: SQL | unknown): SQL;

  /**
   * A JSON object built from named expressions — the patch side of {@link jsonMergeShallow}.
   *
   * The two stores spell the constructor differently and nothing else about it differs: a text
   * value becomes a JSON string on both. It exists so a caller setting ONE key of a document does
   * not have to name the store's single-key setter, which only one of them has.
   */
  jsonObject(entries: Readonly<Record<string, SQL | unknown>>): SQL;

  /**
   * The largest of two or more values, in each store's own name for it.
   *
   * TWO ARGUMENTS AT LEAST, and the refusal is not tidiness. The device store spells this `max`,
   * and `max` with ONE argument there is the AGGREGATE — it collapses a result set to a single
   * row instead of comparing values in one. That is not an error anybody would see: the statement
   * runs and answers a different question. The server has no such collision (`greatest` and `max`
   * are different names), so a one-argument call is a defect that only appears on a device, in a
   * query that returns the wrong number of rows.
   */
  greatest(...values: readonly (SQL | unknown)[]): SQL;

  /**
   * Where `needle` first occurs in `hay` — 1-based, and 0 when it does not occur.
   *
   * Both stores answer that, and neither spells it the way the other does: the server's is SQL
   * syntax with a KEYWORD separator, the device's an ordinary two-argument function whose
   * arguments are in the opposite order to the server's. This member takes them in one order and
   * hands each store its own.
   */
  strpos(hay: SQL | unknown, needle: SQL | unknown): SQL;

  /**
   * `length` characters of `x` from `from`, 1-based; to the end when `length` is omitted.
   *
   * The server's is syntax with `FROM`/`FOR` keywords, the device's a plain function. Same
   * meaning, same 1-based index, on both.
   */
  substr(x: SQL | unknown, from: SQL | unknown, length?: SQL | unknown): SQL;

  /** Does this JSON object hold any of these keys at its top level? Synchronous on both stores. */
  jsonHasAny(column: SQL | unknown, keys: readonly string[]): SQL;

  /**
   * Run a statement for its effect and hand back the rows, if any — each row as an ARRAY of its
   * column values, in the order the statement selected them.
   *
   * One shape on both stores, and it is the narrower of the two on purpose. The server's driver
   * returns named objects and the device's returns positional arrays; a helper that passed each
   * through would compile everywhere and read correctly on exactly one, which is the failure this
   * seam exists to prevent. Positional is the shape both can produce honestly.
   */
  exec(db: unknown, statement: SQL): Promise<unknown[][]>;

  /** Disable PostgreSQL JIT for the current transaction's Screener reads. */
  disableLocalJit(db: unknown): Promise<void>;

  /** Read a bounded slice of the server's subject index for thread repair. SQLite groups by subject directly. */
  threadJoinSeeds(db: unknown, opts: {
    table: SQL;
    accountId: string | undefined;
    cursor: { accountId: string; subject: string; threadId?: string } | null;
    seedLimit: number;
    threadLimit: number;
  }): Promise<unknown[][] | null>;

  /**
   * FOLD THE WRITE-AHEAD LOG IN once it has grown past `foldBytes`, and say what that did.
   *
   * PGlite runs Postgres standalone with no checkpointer, so nothing folds the log unless asked.
   * The growth is read from the INSERT pointer: the write pointer sits still while the ingest's
   * commits do not wait for the flush, so a gate on it would never fire. SQLite has a
   * checkpointer of its own, so that arm arms it once in pages and answers the identity after.
   */
  foldLog(db: unknown, bounds: LogBounds, mark: LogMark): Promise<LogFold>;

  /**
   * An instant column's calendar month in UTC as a GROUPING key — the History rail's bucket. Only
   * equality is promised; the caller names the month from the bucket's own instants.
   */
  monthBucket(instant: SQL): SQL;

  /**
   * Count and choose the newest message in each reader-local month under the account policy.
   * The caller supplies the dated key and account filter for the messages alias `m`.
   * Returns count, instant, id and month, or null when the policy is inactive.
   */
  lockedMonths(db: unknown, instant: SQL, where: SQL, zone: string): Promise<unknown[][] | null>;

  /**
   * THE ARRIVAL KEY — the one order every store read of messages takes, and `sortAtOf(date,
   * arrivedAt) ?? date ?? epoch` in SQL: the header while it lies at most 48 h before a known
   * arrival (never after it), else the arrival; an undated row with no arrival at the epoch, as the client's `tsOf` reads
   * it. Spelled with LITERALS and no member: a bound parameter never matches an index expression,
   * and this text is byte-equal to both journals' arrival index (a test holds the three equal).
   */
  arrivalKey(date: SQL, arrivedAt: SQL): SQL;

  /**
   * Strictly below `(at, atId)` under `key desc, id desc` — or at-or-below when `inclusive` — as
   * the store's btree can take it as a range: a row comparison on the server, a range plus a tie
   * on the device store, which has no row-comparison range.
   */
  keysetBelow(key: SQL, id: SQL, at: Date, atId: string, inclusive?: boolean): SQL;

  readonly search: {
    /** Word-based search over one {@link SearchCorpus}'s indexed text. */
    lexical(q: string, corpus: SearchCorpus): SearchArm;
    /**
     * Typo-tolerant search over one corpus, and what it degrades to when trigrams are absent.
     * `trigram` is the caller's own probe of the deployment, not a guess made here: the same
     * dialect runs on a database with the extension and one without. The degrade ranks
     * differently per corpus, recorded rather than smoothed over: the mail arm falls back to
     * RECENCY (no relevance signal offline), the knowledge base to a constant, because its query
     * already breaks ties on `updated_at`. Making them agree would change what one of the two
     * returns — a product decision, not a port's.
     */
    fuzzy(q: string, corpus: SearchCorpus, opts: { trigram: boolean; threshold: number }): FuzzyArm;
    /**
     * A NECESSARY CONDITION for the mail arm's `q <% terms`, cheap enough to ask before it, or
     * `null` where there is none: the operator holds only where at least `threshold` of the query's
     * distinct trigrams ({@link typoTrigramsOf}) occur in the document, and an ASCII document
     * answers that by substring and word-edge tests on `lowered` (its `lower(terms)`). A document
     * outside ASCII always passes. Never a match by itself; the operator still decides.
     */
    typoPrefilter(q: string, opts: { threshold: number; terms: SQL; lowered: SQL }): SQL | null;
    /** See {@link MailWordArms}. A quoted span is a phrase on both stores' query parsers. */
    words(q: string): MailWordArms;
    /**
     * THE PART-WORD ARMS, over the same indexed text as {@link words}: each word of
     * {@link partWordsOf} matches as itself and, from {@link PART_PREFIX_MIN_CHARS} characters,
     * as the start of a longer word, ANDed across words. A part therefore finds at least what the
     * whole word finds. `null` when the query has no such word. Several queries (the sides of a bare
     * `or`) are one arm, any side matching ({@link partSidesOf}).
     */
    partWords(q: string | readonly string[]): MailWordArms | null;
    /**
     * The query's characters inside the mail corpus's header text (subject, people) — `axa` inside
     * `myAXA`; on the device the file names too. Ranked by word similarity where trigrams exist, else recency.
     * Several queries (the sides of a bare `or`): any of them, as {@link names} reads them too.
     */
    substring(q: string | readonly string[], opts: { trigram: boolean }): SearchArm;
    /**
     * The query's characters inside the letter's file names, where the store reads them apart from
     * the header text (the server: `terms` after {@link SEARCH_NAMES_MARK}), by recency: a branch of
     * the arm that reads a body word's start (the part-word arm when it opens, else the text arm), so
     * a letter its file names find is one row there. `null` where the substring arm reads the names
     * itself (the device).
     */
    names(q: string | readonly string[]): SearchArm | null;
    /** See {@link UnindexedMailArms}. */
    unindexed(q: string, opts: { trigram: boolean; threshold: number }): UnindexedMailArms | null;
    /**
     * The document `s` is `accountId`'s, spelled as the account-keyed word index's own expression
     * (`message_search_words_idx`), or `null` on a store without that index.
     */
    wordKey(accountId: string): SQL | null;
    /**
     * The letter {@link words}' straddling `text` reads, as terms to be OR-ed, each one read of the
     * word index: every split of each `or` group's operands between head and text. `null` past
     * three operands in a group, for a quoted or an excluded operand, or on a store without vectors.
     */
    letterTerms(q: string): SQL[] | null;
    /**
     * Exact To or Cc address within the account, folded by `lower()`. Pass the message table
     * expression when the query uses a name other than the default alias `m`. Postgres reads
     * the account-keyed GIN index and SQLite reads the trigger-kept recipient table.
     */
    recipient(args: { accountId: string; address: string | SQL; message?: SQL }): SQL;
    /**
     * The statement that shapes the rest of the caller's TRANSACTION for a search read, or `null`
     * where there is nothing to shape: `typoThreshold` makes the index-served typo operator mean
     * that similarity; `preferIndexes` keeps a word read on its GIN where the planner would scan
     * the table — it does not price reading a compressed vector per row, so for a word in most
     * messages it picks a scan several times slower than the index. `statementTimeoutMs` bounds
     * each later statement of the transaction.
     */
    searchSession(opts: { typoThreshold?: number; preferIndexes?: boolean; statementTimeoutMs?: number }): SQL | null;
    /**
     * The body's INSERT and its search document's upsert as ONE statement — a data-modifying CTE
     * whose answer is how many body rows the first half wrote — or `null` on a store that has no
     * such statement (the caller then runs the two in turn).
     */
    withDocument(bodyInsert: SQL, documentUpsert: SQL): SQL | null;
    /**
     * The values `message_search.head_tsv` / `text_tsv` are written with, or `null` on a store
     * that has no such columns (its word index is over the rows themselves).
     */
    document(parts: SearchDocumentParts): { readonly head: SQL; readonly text: SQL } | null;
  };
}

/** The dialect helper for a handle, chosen by its brand. */
export function dialect(db: unknown): Dialect {
  return dialectOf(db) === "sqlite" ? sqliteDialect() : pgDialect();
}

/**
 * A JavaScript boolean as the literal both stores read — never a bound parameter. `node:sqlite`
 * refuses a boolean by position and a host that accepts one coerces it by its own rule, so a
 * raw fragment comparing against a boolean column writes `TRUE`/`FALSE` (the device store has
 * read them as 1/0 since 3.23). Not a {@link Dialect} member: the spelling is the same on both.
 */
export function boolLiteral(value: boolean): SQL {
  return value ? sql`TRUE` : sql`FALSE`;
}

/** A fragment naming a column or expression, whatever the caller had in hand. */
export function frag(value: SQL | unknown): SQL {
  return sql`${value}`;
}

/**
 * Declare that a statement is reached only on Postgres — the identity function at runtime. Where
 * the two stores cannot share a statement, the engine BRANCHES, and the Postgres arm keeps the
 * server's construct: `xmax` forced this — a fact about one store's row visibility, so no
 * interface member can carry it. A marker rather than an exemption: a per-token exemption list is
 * an allowance nobody re-reads, and deleting the arm deletes the feature. The census pins the
 * count of such arms per file; every pinned arm carries a device-store twin test proving the
 * OTHER arm answers the same question. Wrap the TEMPLATE, not the call — the census skips a
 * template that is this function's direct argument, nothing else.
 */
export function pgOnly<T>(statement: T): T {
  return statement;
}
