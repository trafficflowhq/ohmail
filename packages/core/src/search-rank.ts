/**
 * The search ranking rule — one definition, three doors. Dependency-free, on its own source
 * subpath, because two graphs that share nothing else import it: `packages/client-engine`
 * searches an in-memory mirror, `packages/services` runs SQL. They must share the RULE. A hit is
 * EXACT when every query token matched literally (or by prefix on an as-you-type door), SIMILAR
 * when a token only matched through typo tolerance. The exact tier is ranked by {@link
 * compareRanked}; the similar tier appears only when the exact tier is empty ({@link
 * showSimilar}), never interleaved. The floor is zero: a misspelt query has a zero exact tier by
 * construction, and every measured query with an exact hit was made worse by fuzzy guesses.
 */

/** The two tiers an answer can be. An answer is one or the other, never a mixture. */
export const SEARCH_TIERS = ["exact", "similar"] as const;
export type SearchTier = (typeof SEARCH_TIERS)[number];

/**
 * The number of exact hits at or below which the similar tier is offered.
 *
 * Zero, and the reason is in this module's header: a floor above it re-admits the noise on
 * precisely the queries that already had their answer. Raising it is a product decision, not a
 * tuning knob — `search-rank.test.ts` reads this constant, so a change here is a change the
 * ranking table has to be re-argued against.
 */
export const SIMILAR_FLOOR = 0;

/**
 * Should the similar (typo-tolerant) tier be shown at all, given how many exact hits there are?
 *
 * Every door asks this ONE function rather than comparing against the constant itself, so the
 * comparison (`<=`, not `<`) exists once. A door that inlined `count === 0` would be correct
 * today and silently wrong the day the floor moves.
 */
export function showSimilar(exactCount: number): boolean {
  return exactCount <= SIMILAR_FLOOR;
}

/**
 * The minimum length of an INDEXED TERM a typo match may be made against — not the query token's
 * length, which is a separate bound. Short corpus words were the largest noise source: on a
 * sample mailbox `invoce` produced twenty hits, nineteen of them the word `in` scoring over the
 * trigram threshold. Four characters clears every term a person plausibly reaches through a typo
 * (`invoice`, `petra`, `graphite`) and excludes the stop-word-shaped terms that generated the
 * noise.
 */
export const MIN_FUZZY_TERM_LEN = 4;

/** The minimum length of a QUERY TOKEN before typo tolerance is attempted for it at all. */
export const MIN_FUZZY_QUERY_LEN = 4;

/**
 * One ranked row, reduced to the three things the ordering reads.
 *
 * Structural rather than a shared entity type: the client engine ranks `EngineMessage`s and the
 * webapp view ranks merged hits from two different sources. Neither should have to agree on a
 * message type to agree on an order.
 */
export interface RankedRow {
  /** Relevance. Higher first. Comparable only within one tier and one door. */
  score: number;
  /** The message's `Date:` as millis, or `null` when it has none. */
  dateMs: number | null;
  /** Stable identity — the last tie-break, so two identical rows never swap between renders. */
  id: string;
}

/**
 * Relevance, then recency, then identity — in that order. Recency is a tie-break, never a driver:
 * it separates rows the relevance signal cannot tell apart and never promotes a less relevant
 * row; a date-led ranking is what the `date_desc` sort is for. An undated message sorts LAST —
 * `null` compares as "unknown", never as the beginning of time. The `id` tail keeps two
 * fully-tied rows from swapping between renders.
 */
export function compareRanked(a: RankedRow, b: RankedRow): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.dateMs !== b.dateMs) {
    if (a.dateMs === null) return 1;
    if (b.dateMs === null) return -1;
    return b.dateMs - a.dateMs;
  }
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * The SQL door's ordering, as a string — the same key sequence {@link compareRanked} applies.
 * `packages/services` cannot call the comparator (its ranking is an `order by` evaluated by
 * Postgres), so it builds its order clause from this template and the two doors cannot drift
 * silently; `search-census.test.ts` reads this constant out of the emitted SQL. `{rank}` is the
 * tier's relevance expression; `nulls last` is the SQL spelling of "an undated message sorts
 * last".
 */
export const SQL_RANK_ORDER = "{rank} desc, m.date desc nulls last, m.id desc";

/**
 * Punctuation is part of the word. A reader typed `D-U-N-S` and was told there was nothing while
 * a subject read "Your D-U-N-S Number is enclosed": the client index tokenized on
 * letters-and-digits with a two-character floor, so query and subject both lost the same four
 * single letters; the SQL door's `websearch_to_tsquery` treats a punctuated query as ONE LEXEME,
 * and a lexeme match is all-or-nothing. The two doors cannot share an implementation — one
 * tokenizes in JavaScript, the other hands the string to Postgres — so they share the rule, here.
 * `test/search-rank-census.test.ts` holds both to it.
 */

/**
 * A hyphenated or dotted run of letters and digits: `d-u-n-s`, `2026-09-08`, `dnb.example`.
 *
 * Two separators and no more. `-` and `.` are the characters that appear INSIDE things people
 * search for by name — reference numbers, dates, hostnames, part codes — and widening the set to
 * every punctuation mark would start gluing `and/or` and `see:this` into single terms, which is
 * a different rule with a different cost.
 */
const COMPOUND = /(?<![\p{L}\p{N}])[\p{L}\p{N}]+(?:[-.][\p{L}\p{N}]+)+/gu;

/** The floor both doors already applied to a term, restated so this module can honour it. */
const MIN_TERM_LEN = 2;

/**
 * The extra form a compound is worth: the compound VERBATIM (`d-u-n-s`). Its parts are not
 * returned — the caller's ordinary word pass produces them under its own length floor. Never its
 * JOINED form (`duns`): neither store has that lexeme, and the mirror is a first paint that must
 * answer a subset of the store's answer (SEARCH-JOINED-FORM-DEVICE-ONLY). Deduped, lower-cased,
 * ordered by first appearance, so a highlighting caller gets the form findable in the original.
 */
export function compoundForms(text: string): string[] {
  const found = text.toLowerCase().match(COMPOUND);
  if (found === null) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const compound of found) {
    if (compound.length < MIN_TERM_LEN || seen.has(compound)) continue;
    seen.add(compound);
    out.push(compound);
  }
  return out;
}

/**
 * Does this query hold a character no word-splitter keeps? The SQL door's substring arm opens for
 * any query of a trigram's width (`axa` inside `myAXA`, served by the trigram indexes) and for a
 * punctuated one below it: there the lexical arm can be confidently wrong, since `pha/Bet` is one
 * lexeme. Whitespace is not punctuation: a two-word query is two lexemes.
 */
export function holdsPunctuation(q: string): boolean {
  return /[^\p{L}\p{N}\s]/u.test(q);
}

/** The substring arm's width floor — a trigram's, below which its index cannot select. */
export const SUBSTRING_MIN_CHARS = 3;

/** Between operands, as `websearch_to_tsquery` reads them (the stores' `queryOperandsOf`). */
const QUERY_SEPARATOR = /[\s!&|()<:]/u;
/** A separator that is a mark: one touching an excluded operand goes with it. */
const QUERY_MARK = /[!&|()<:]/u;

/**
 * The typed query read as the stores read it (`queryOperandsOf`): a quoted span or a run of
 * non-separators is one operand, excluded after an odd run of dashes, separators allowed between.
 * `asked` is the query less each excluded operand with its dashes and the marks touching it, and
 * less both halves of a parenthesis pair one of which goes or which holds excluded operands alone;
 * whitespace collapsed. With nothing excluded it is the query byte for byte. `excluded` holds each
 * excluded operand, without quotes.
 */
function readExclusions(q: string): { asked: string; excluded: string[] } {
  const ops: Array<{ from: number; start: number; end: number; out: boolean }> = [];
  // An operand's own characters: a quoted one's parentheses are words, not marks.
  const own = new Uint8Array(q.length);
  let dashes = 0;
  let from = 0;
  for (let i = 0; i < q.length;) {
    const c = q[i]!;
    if (QUERY_SEPARATOR.test(c)) { i++; continue; }
    if (c === "-") { if (dashes === 0) from = i; dashes++; i++; continue; }
    const start = i;
    if (c === '"') {
      const close = q.indexOf('"', i + 1);
      i = close < 0 ? q.length : close + 1;
    } else {
      while (i < q.length && q[i] !== '"' && !QUERY_SEPARATOR.test(q[i]!)) i++;
    }
    own.fill(1, start, i);
    ops.push({ from: dashes % 2 === 1 ? from : start, start, end: i, out: dashes % 2 === 1 });
    dashes = 0;
  }
  const excluded = ops.filter((o) => o.out).map((o) => q.slice(o.start, o.end).replace(/"/g, ""));
  if (excluded.length === 0) return { asked: q, excluded };
  const cut = new Uint8Array(q.length);
  const mark = (i: number): boolean => i >= 0 && i < q.length && own[i] === 0 && QUERY_MARK.test(q[i]!);
  for (const o of ops) {
    if (!o.out) continue;
    cut.fill(1, o.from, o.end);
    for (let i = o.from - 1; mark(i); i--) cut[i] = 1;
    for (let i = o.end; mark(i); i++) cut[i] = 1;
  }
  // A bare `or` the cut left with no word asked on one side goes too: one `or` between two words asked.
  const kept = ops.filter((o) => !o.out && cut[o.start] === 0);
  const isOr = (o: { start: number; end: number }): boolean => q[o.start] !== '"' && /^or$/i.test(q.slice(o.start, o.end));
  for (let i = 0; i < kept.length;) {
    if (!isOr(kept[i]!)) { i++; continue; }
    let j = i;
    while (j < kept.length && isOr(kept[j]!)) j++;
    const between = i > 0 && j < kept.length;
    for (let k = between ? i + 1 : i; k < j; k++) cut.fill(1, kept[k]!.start, kept[k]!.end);
    i = j;
  }
  const removed = (x: { start: number; out: boolean }): boolean => x.out || cut[x.start] === 1;
  // The whole query is the outermost group: nothing but removed operands asks for nothing at all.
  if (ops.every(removed)) return { asked: "", excluded };
  // Then a parenthesis pair one of whose ends went, or which held nothing but removed operands.
  const open: number[] = [];
  for (let i = 0; i < q.length; i++) {
    if (own[i] === 1) continue;
    if (q[i] === "(") open.push(i);
    if (q[i] !== ")" || open.length === 0) continue;
    const o = open.pop()!;
    const held = ops.filter((x) => x.start > o && x.end <= i);
    // An emptied group goes whole, stray separators included; a group with a cut edge loses just its ends.
    if (held.length > 0 && held.every(removed)) cut.fill(1, o, i + 1);
    else if (cut[o] === 1 || cut[i] === 1) cut[o] = cut[i] = 1;
  }
  // A separator run at the edge of the cuts, past the last word asked, or before the first, goes too.
  const alive = kept.filter((x) => !removed(x));
  const gap = (i: number): boolean => {
    if (cut[i] !== 0 || own[i] !== 0) return false;
    const c = q[i]!;
    if (/^[\s&|]$/u.test(c)) return true;
    // A mark alone between two whitespaces is a separator, not part of a search ("ab : -old");
    // one touching a word belongs to it.
    return (
      c !== "(" && c !== ")" && QUERY_MARK.test(c) && /\s/u.test(q[i - 1] ?? "") && /\s/u.test(q[i + 1] ?? "")
    );
  };
  for (let i = 0; i < q.length; i++) {
    if (!gap(i)) continue;
    let j = i;
    while (j < q.length && gap(j)) j++;
    const left = i > 0 && cut[i - 1] === 1;
    const right = j < q.length && cut[j] === 1;
    const outer =
      (left || right) && (j <= alive[0]!.start || i >= alive[alive.length - 1]!.end);
    if ((left && right) || outer) cut.fill(1, i, j);
    i = j - 1;
  }
  let asked = "";
  for (let i = 0; i < q.length; i++) asked += cut[i] === 1 ? " " : q[i];
  return { asked: asked.replace(/\s+/g, " ").trim(), excluded };
}

/**
 * THE WORDS ASKED: the query less its excluded operands (`-word`, `-"a phrase"`, `-(word)`). An excluded word
 * only leaves letters out of what these find, so the stores read them as they read a plain query.
 */
export function positiveText(q: string): string {
  return readExclusions(q).asked;
}

/** Each excluded operand as typed, a quoted one without its quotes. */
export function excludedOperands(q: string): string[] {
  return readExclusions(q).excluded;
}

/** A quoted phrase among the words asked: the reader asking for exactly these words, never parts of them. */
export function exactAsked(q: string): boolean {
  return positiveText(q).includes('"');
}

/**
 * Is the query also looked for INSIDE words — the stores' substring arm, over subjects, senders,
 * recipients and attachment names, never the message text? Shut when exactness is asked; open from
 * a trigram's width of the words asked, and below it for a punctuated query (`pha/Bet` inside
 * `Alpha/Beta`). ONE function: the service opens its arm with it, and the web and the phone say
 * that arm's reach.
 */
export function substringOpen(q: string): boolean {
  const p = positiveText(q);
  if (p.includes('"')) return false;
  return [...p].length >= SUBSTRING_MIN_CHARS || holdsPunctuation(p);
}

/**
 * Postgres's `english` stopwords, which the server's documents never hold whole: the same list as
 * `ENGLISH_STOPWORDS` in `@trafficflow/db/dialect` (this module imports nothing; the device parity
 * test holds the two equal).
 */
export const SEARCH_STOPWORDS: ReadonlySet<string> = new Set(`
  i me my myself we our ours ourselves you your yours yourself yourselves he him his
  himself she her hers herself it its itself they them their theirs themselves what which who
  whom this that these those am is are was were be been being have has had
  having do does did doing a an the and but if or because as until while
  of at by for with about against between into through during before after above below to
  from up down in out on off over under again further then once here there when
  where why how all any both each few more most other some such no nor not
  only own same so than too very s t can will just don should now
`.trim().split(/\s+/));
