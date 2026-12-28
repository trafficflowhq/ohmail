import type { EmailAddress } from "@ohmail/wire";
import { and, desc, eq, inArray, isNull, lt, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  accounts, attachments, messageBodies, messages, messageSearch, type Tx,
  accountPass, onPass, passProgress, proposed, readPassProgress, writePassProgress,
} from "@trafficflow/db";
import { dialect, pgOnly, SEARCH_NAMES_MARK, type SearchDocumentParts } from "@trafficflow/db/dialect";
import { htmlWords } from "./html-text.js";

/**
 * THE SEARCH DOCUMENT (mail 0125) — what a message is found by, built from the STORE or the parsed
 * message and never from a mailbox connection. One writer ({@link upsertMessageSearch}) for every
 * path that stores body text; the backfill ({@link searchIndexBackfillPass}) fills rows ingested
 * before the table existed, newest first. Unmetered: the storage cap withholds a body's bytes,
 * never its findability. Never read by a model or the knowledge base (a census holds it).
 */

/** The body text a document indexes, in characters — the head of a long body is its words. */
export const SEARCH_BODY_MAX_CHARS = 65_536;
/** The substring corpus's header text ceiling, in characters: the subject and the people. */
export const SEARCH_TERMS_MAX_CHARS = 2_048;
/** The file names' own ceiling after the mark, so a long recipient list never cuts them. */
export const SEARCH_NAMES_MAX_CHARS = 2_048;
/**
 * Each header part's ceiling in `head_tsv`, in characters. The display names and file names are
 * sender-written and unbounded, and a tsvector refuses over 1 MiB (`54000`), which failed the
 * ingest transaction this document is written in. Real names and file names fit many times over.
 */
export const SEARCH_HEAD_PART_MAX_CHARS = 16_384;
/** Rows one backfill round builds, in one transaction. */
export const SEARCH_INDEX_BATCH = 500;
/** The refill's window on a store with one connection (the desktop's), which each round holds. */
export const SEARCH_REFILL_LOCAL_BATCH = 100;
/** Rounds one backfill run takes before it yields the cycle back. */
export const SEARCH_INDEX_ROUNDS_PER_CYCLE = 4;
/** Rows one INSERT statement carries — under every store's bound-parameter ceiling. */
const INSERT_CHUNK = 100;
/**
 * The stored html a round reads per message, in characters: `message_bodies_html_cap`'s own
 * ceiling, so only a row written before the cap is cut. The text is read to the document's own
 * {@link SEARCH_BODY_MAX_CHARS}, which is all of it the document keeps.
 */
export const SEARCH_HTML_READ_MAX_CHARS = 262_144;
/** Accounts one cycle tail's backfill section visits, at most. */
export const SEARCH_INDEX_ACCOUNTS_PER_TAIL = 16;
/**
 * The file names' document shape (each file name, whole and in parts, a word of the text vector and
 * of no head, and the substring corpus's names behind its mark): a version instant no clock reaches.
 * A document dated earlier was written by an older writer, whenever it ran, and the backfill owes a
 * letter with a file name its document in this shape.
 */
export const SEARCH_FILE_NAMES_SHAPE_AT = new Date(Date.UTC(3000, 0, 2));
/**
 * The present document shape's stamp: the file names' shape, and the words inside the addresses,
 * host names and dotted names of the subject, the body and the display names beside each whole run
 * ({@link compoundWords}). Written as `built_at` on every document this writer writes. The backfill
 * brings an older document to it only where its caller switches the refill on (`refillParts`);
 * switched off, an account's marker is current in the file names' shape, as it was before this shape.
 * A later shape takes a later instant.
 */
export const SEARCH_DOCUMENT_SHAPE_AT = new Date(Date.UTC(3000, 0, 3));
/** Each statement of a refill round, at most, in milliseconds: a round over poisoned rows gives up and moves on. */
export const SEARCH_REFILL_STATEMENT_TIMEOUT_MS = 10_000;

/** Where a document's body words came from. `headers_only`: the stored body had no words. */
export type { SearchSource } from "@trafficflow/db";
import type { SearchSource } from "@trafficflow/db";

export interface MessageSearchInput {
  readonly accountId: string;
  readonly subject: string;
  readonly from: EmailAddress | null;
  readonly to: readonly EmailAddress[];
  readonly cc: readonly EmailAddress[];
  readonly attachmentNames: readonly string[];
  readonly bodyText: string;
  readonly source: SearchSource;
}

/**
 * The body words for a document: the stored text when it has any, else the stored html's words
 * (a row stored before ingest kept them), else none. A rendering that throws is `headers_only`.
 */
export function searchBodyOf(
  text: string | null | undefined, html: string | null | undefined,
): { bodyText: string; source: SearchSource } {
  if (typeof text === "string" && text.trim() !== "") return { bodyText: text, source: "text" };
  if (typeof html === "string" && html.trim() !== "") {
    try {
      const derived = htmlWords(html);
      if (derived.trim() !== "") return { bodyText: derived, source: "html" };
    } catch {
      // A body nobody can render still has a subject and senders to be found by.
    }
  }
  return { bodyText: "", source: "headers_only" };
}

/**
 * An address as words: the display name (and the parts of a host or dotted name in it), the address,
 * and its local and domain parts. A name with an `@` in it is an address, whose parts the address has.
 */
function personWords(a: EmailAddress | null): string {
  if (a === null) return "";
  const address = a.address ?? "";
  const name = a.name ?? "";
  const named = name.includes("@") ? "" : compoundWords(name);
  return [name, ...(named === "" ? [] : [named]), address, address.replace(/[@.+_-]+/g, " ")].join(" ").trim();
}

/** The parts {@link compoundWords} writes for one part of a document, in characters. */
export const SEARCH_COMPOUND_MAX_CHARS = 4_096;
/** …and in distinct words: each is one more entry of the word index. */
export const SEARCH_COMPOUND_MAX_WORDS = 128;
/** A host name's label is at most 63 characters: a longer part is a key or a hash, no word. */
const COMPOUND_PART_MAX_CHARS = 63;
/** A part with a digit past this length is a tracking id or a hash (`a8f3k2l9q0w1e`), no word. */
const COMPOUND_DIGITS_MAX_CHARS = 12;

/** Cuts the edge characters listed in `chars` off both ends in one pass, no regex backtracking. */
function trimEdges(value: string, chars: string): string {
  let left = 0;
  let right = value.length;
  while (left < right && chars.includes(value.charAt(left))) left += 1;
  while (left < right && chars.includes(value.charAt(right - 1))) right -= 1;
  return value.slice(left, right);
}

/** A part of a run that is a word: two characters at least, and no key, hash or tracking id. */
function compoundPart(p: string): boolean {
  const n = [...trimEdges(p, "_-")].length;
  return n >= 2 && n <= COMPOUND_PART_MAX_CHARS && !(n > COMPOUND_DIGITS_MAX_CHARS && /\p{N}/u.test(p));
}

/**
 * THE WORDS INSIDE ONE TOKEN. Postgres's parser keeps an address, a host name and a dotted name whole
 * (`ola.nordmann@post.example`, `parcels.lindqvist.example`, `erika.mustermann`), so a word inside one
 * was found by nothing. Each such run once, as its parts between `.`, `@` and `+` (`ola nordmann post
 * example`); a hyphen or an underscore is left to the parser, which splits there itself. A run holds a
 * letter and a `.` or `@`; one right after a single `/` is a link's path and is left whole; a part under
 * two characters, longer than a host's label, or long with a digit in it is no word. `except`
 * (lower-cased) is text whose runs have their own words already: the file names. Bounded at
 * {@link SEARCH_COMPOUND_MAX_CHARS} characters and {@link SEARCH_COMPOUND_MAX_WORDS} distinct words,
 * the work with it.
 */
export function compoundWords(text: string, except = ""): string {
  const runs = /[\p{L}\p{M}\p{N}_+.@-]+/gu;
  const edges = "_+.@-";
  const seen = new Set((except.match(runs) ?? []).map((run) => trimEdges(run, edges)));
  const words = new Set<string>();
  const out: string[] = [];
  let size = 0;
  for (const m of text.matchAll(runs)) {
    const run = trimEdges(m[0], edges);
    if (!/[.@]/u.test(run) || !/\p{L}/u.test(run)) continue;
    const before = text.slice(Math.max(0, m.index - 2), m.index);
    if (before.endsWith("/") && before !== "//") continue;
    const key = run.toLowerCase();
    if (seen.has(key)) continue;
    const parts = run.split(/[.@+]+/u).filter(compoundPart);
    if (parts.length === 0) continue;
    const fresh = new Set(parts.map((p) => p.toLowerCase()).filter((p) => !words.has(p)));
    const written = parts.join(" ");
    if (size + written.length + 1 > SEARCH_COMPOUND_MAX_CHARS || words.size + fresh.size > SEARCH_COMPOUND_MAX_WORDS) {
      // A run over the budget is skipped whole; a later, smaller run may still fit.
      if (words.size >= SEARCH_COMPOUND_MAX_WORDS || size + 3 > SEARCH_COMPOUND_MAX_CHARS) break;
      continue;
    }
    seen.add(key);
    for (const p of fresh) words.add(p);
    out.push(written);
    size += written.length + 1;
  }
  return out.join(" ");
}

/**
 * The parts of the file names as words: Postgres reads `harbour-ledger-7731.pdf` as one token. Each
 * name's runs between marks that are not letters or digits, and inside a run its camel humps and its
 * letter or digit runs of two characters or more (`harbour ledger 7731 pdf`). Only the names inside
 * the head part's `max` characters are split, and the words written stop there too: the work is
 * bounded however many names a letter carries, even the same name over and over.
 */
function fileNameWords(names: readonly string[], max: number): string[] {
  // Keyed lower-cased: `pdf` and `PDF` are one word to the index, written once.
  const words = new Map<string, string>();
  let size = 0;
  let at = 0;
  for (const name of names) {
    if (at >= max) break;
    const inside = name.slice(0, max - at);
    at += name.length + 1;
    for (const run of inside.split(/[^\p{L}\p{M}\p{N}]+/u)) {
      if (run === "") continue;
      const pieces = run.replace(/(\p{Ll}\p{M}*)(?=\p{Lu})/gu, "$1 ").replace(/(\p{Lu}\p{M}*)(?=\p{Lu}\p{M}*\p{Ll})/gu, "$1 ")
        .replace(/([\p{L}\p{M}])(?=\p{N})|(\p{N})(?=\p{L})/gu, "$1$2 ").split(" ");
      for (const w of [run, ...(pieces.length > 1 ? pieces.filter((p) => [...p].length > 1) : [])]) {
        const key = w.toLowerCase();
        if (words.has(key)) continue;
        if (size + w.length + 1 > max) return [...words.values()];
        words.set(key, w);
        size += w.length + 1;
      }
    }
  }
  return [...words.values()];
}

/**
 * The document's parts and substring corpus, each bounded. Pure; the writer's only input, on every
 * store. The head is the subject and the people. The text is the body, then each file name whole,
 * then the names' parts ({@link fileNameWords}): a word a file name holds is a word of the text alone,
 * found by the arms that find a body word and ranked by recency as one. The subject and the body are
 * each followed by the words inside their addresses, host names and dotted names
 * ({@link compoundWords}), which keep the whole run beside them. The corpus is the header text, then
 * {@link SEARCH_NAMES_MARK} and the names whole; a letter with no file name writes no mark.
 */
export function searchDocumentOf(input: MessageSearchInput): { parts: SearchDocumentParts; terms: string } {
  const people = [input.from, ...input.to, ...input.cc].map(personWords).filter((w) => w !== "").join(" ");
  const names = input.attachmentNames.filter((n) => n.trim() !== "");
  const whole = names.join(" ").slice(0, SEARCH_HEAD_PART_MAX_CHARS);
  const files = fileNameWords(names, SEARCH_HEAD_PART_MAX_CHARS).join(" ");
  const withWords = (t: string): string => {
    const inner = compoundWords(t);
    return inner === "" ? t : `${t}\n${inner}`;
  };
  const body = withWords(input.bodyText.slice(0, SEARCH_BODY_MAX_CHARS));
  const parts: SearchDocumentParts = {
    subject: withWords(input.subject.slice(0, SEARCH_HEAD_PART_MAX_CHARS)),
    people: people.slice(0, SEARCH_HEAD_PART_MAX_CHARS),
    body: whole === "" ? body : `${body}\n${whole}\n${files}`,
  };
  const addresses = [input.from, ...input.to, ...input.cc]
    .map((a) => (a === null ? "" : `${a.name ?? ""} ${a.address ?? ""}`.trim()));
  // The mark out of every part first: it says where the names begin.
  const unmarked = (t: string): string => t.split(SEARCH_NAMES_MARK).join(" ");
  const head = [input.subject, ...addresses].map(unmarked)
    .filter((t) => t.trim() !== "")
    .join(" ")
    .replace(/\s+/g, " ")
    .toLowerCase();
  const named = names.map(unmarked).join(" ").replace(/\s+/g, " ").trim().toLowerCase();
  const terms = head.slice(0, SEARCH_TERMS_MAX_CHARS) + (named === "" ? "" : SEARCH_NAMES_MARK + named.slice(0, SEARCH_NAMES_MAX_CHARS));
  return { parts, terms };
}

const NO_PARTS: SearchDocumentParts = { subject: "", people: "", body: "" };

/** An instant no earlier than `shape`: the present shape is what this writer dates its documents with. */
function shapeFloor(at: Date, shape: Date = SEARCH_DOCUMENT_SHAPE_AT): Date {
  return at < shape ? shape : at;
}

/** Does this store's document have a shape to be current in? A store without vectors keeps the substring corpus alone. */
function shaped(db: unknown): boolean {
  return dialect(db).search.document(NO_PARTS) !== null;
}

/** One document's row values on the store the handle belongs to. */
function rowOf(db: unknown, messageId: string, input: MessageSearchInput, builtAt: Date): Record<string, unknown> {
  const { parts, terms } = searchDocumentOf(input);
  const vectors = dialect(db).search.document(parts);
  return {
    messageId, accountId: input.accountId, terms, source: input.source, builtAt,
    ...(vectors === null ? {} : { headTsv: vectors.head, textTsv: vectors.text }),
  };
}

/** The upsert of these documents, as one statement the caller runs or composes. */
export function messageSearchUpsert(
  db: Tx, rows: ReadonlyArray<{ messageId: string; input: MessageSearchInput }>, now: Date = new Date(),
): SQLWrapper & PromiseLike<unknown> {
  // A store with no vector columns answers `null` for the document, and so writes none back.
  const vectors = dialect(db).search.document(NO_PARTS) === null ? {} : {
    headTsv: sql`excluded.head_tsv`, textTsv: sql`excluded.text_tsv`,
  };
  const values = rows.map((r) => rowOf(db, r.messageId, r.input, shapeFloor(now)));
  return db.insert(messageSearch).values(values as never).onConflictDoUpdate({
    target: messageSearch.messageId,
    set: { terms: sql`excluded.terms`, source: sql`excluded.source`, builtAt: sql`excluded.built_at`, ...vectors } as never,
  });
}

/**
 * Write the documents for these messages — an upsert, so a restore that replaced a body
 * replaces its words. Runs in the caller's transaction; chunked under every store's
 * parameter ceiling.
 */
export async function upsertMessageSearchRows(
  db: Tx, rows: ReadonlyArray<{ messageId: string; input: MessageSearchInput }>, now: Date = new Date(),
): Promise<void> {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    await messageSearchUpsert(db, rows.slice(i, i + INSERT_CHUNK), now);
  }
}

/** The one-row form: every writer of `message_bodies.text` calls this in its own transaction. */
export async function upsertMessageSearch(db: Tx, messageId: string, input: MessageSearchInput): Promise<void> {
  await upsertMessageSearchRows(db, [{ messageId, input }]);
}

/**
 * Build the inputs from what the STORE holds for these messages — headers from `messages`,
 * file names from `attachments`, body words from `message_bodies` (text, else html). Rows the
 * account does not own are absent. The backfill's read and the restore writers' re-index.
 */
export async function searchInputsFromStore(
  db: Tx, accountId: string, messageIds: readonly string[],
): Promise<Array<{ messageId: string; input: MessageSearchInput }>> {
  if (messageIds.length === 0) return [];
  const ids = [...messageIds];
  const rows = await db.select({
    ...HEADER,
    text: sql<string | null>`substr(${messageBodies.text}, 1, ${SEARCH_BODY_MAX_CHARS})`,
    html: sql<string | null>`substr(${messageBodies.html}, 1, ${SEARCH_HTML_READ_MAX_CHARS})`,
  }).from(messages)
    .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
    .where(and(eq(messages.accountId, accountId), inArray(messages.id, ids)));
  // In the order asked: the read has none of its own, and the pass writes its documents in this one.
  const asked = new Map(ids.map((id, i) => [id, i]));
  rows.sort((a, b) => asked.get(a.id)! - asked.get(b.id)!);
  const namesOf = await fileNamesOf(db, accountId, ids);
  return rows.map((r) => ({ messageId: r.id, input: inputOf(accountId, r, namesOf.get(r.id) ?? [], searchBodyOf(r.text, r.html)) }));
}

/** What a document is built from in the store besides the body: a letter's headers. */
const HEADER = {
  id: messages.id, subject: messages.subject, fromAddress: messages.fromAddress,
  fromName: messages.fromName, to: messages.toAddresses, cc: messages.ccAddresses,
};

/** A stored letter's document input: its headers, its file names and its body words. */
function inputOf(
  accountId: string, r: { subject: string | null; fromAddress: string | null; fromName: string | null; to: unknown; cc: unknown },
  attachmentNames: readonly string[], body: { bodyText: string; source: SearchSource },
): MessageSearchInput {
  return {
    accountId,
    subject: r.subject ?? "",
    from: r.fromAddress ? { name: r.fromName ?? null, address: r.fromAddress } : null,
    to: addressList(r.to),
    cc: addressList(r.cc),
    attachmentNames,
    bodyText: body.bodyText,
    source: body.source,
  };
}

/** The stored file names of these messages, by message. */
async function fileNamesOf(db: Tx, accountId: string, ids: string[]): Promise<Map<string, string[]>> {
  const files = await db.select({ messageId: attachments.messageId, filename: attachments.filename })
    .from(attachments)
    .where(and(eq(attachments.accountId, accountId), inArray(attachments.messageId, ids)));
  const namesOf = new Map<string, string[]>();
  for (const f of files) {
    if (!f.filename) continue;
    const list = namesOf.get(f.messageId) ?? [];
    list.push(f.filename);
    namesOf.set(f.messageId, list);
  }
  return namesOf;
}

/** A text lexeme holding a run {@link compoundWords} splits: a `.` or `@`, and a character no number has. */
const RUN_MARK = "[.@]";
const NOT_A_NUMBER = "[^0-9.,:/@_+-]";

/**
 * The text vector's lexemes that hold such a run, by letter: what the parser kept whole, read off the
 * stored document instead of the body, so a withheld body gains the words too.
 */
async function runLexemesOf(db: Tx, accountId: string, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await dialect(db).exec(db, pgOnly(sql`select s.message_id, string_agg(u.lexeme, ' ')
    from message_search s cross join lateral unnest(s.text_tsv) u
    where s.account_id = ${accountId} and s.message_id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})
      and u.lexeme ~ ${RUN_MARK} and u.lexeme ~ ${NOT_A_NUMBER}
    group by s.message_id`));
  return new Map(rows.map((r) => [String(r[0]), String(r[1])]));
}

/**
 * Does the stored document hold a run the present shape splits: in its text, in its subject (the head's
 * `A`), or in a display name (a `B` lexeme with no `@`: each address is split already)? Read on the
 * document's row, `message_search` in the statement.
 */
const RUN_OWED = pgOnly(sql`(exists (select 1 from unnest("message_search"."text_tsv") u
    where u.lexeme ~ ${RUN_MARK} and u.lexeme ~ ${NOT_A_NUMBER})
  or exists (select 1 from unnest("message_search"."head_tsv") u
    where u.lexeme ~ ${RUN_MARK} and u.lexeme ~ ${NOT_A_NUMBER} and ('A' = any(u.weights) or u.lexeme !~ '@')))`);

/**
 * THE REFILL: an older writer's documents in the present shape, from the letter's stored headers, its
 * file names and the stored text vector alone: the head built again (the subject and its runs' words,
 * the people), the substring corpus the writer writes now, the words of the text's runs read off its own
 * lexemes ({@link runLexemesOf}) and appended, and for a document older than the file names' shape the
 * names whole and in parts. No body is read, so a withheld body's document keeps the words it was built
 * with. Stamped with the present shape in the same statement, which only an older document matches, so a
 * round run twice appends once. One statement per {@link INSERT_CHUNK}.
 */
async function refillDocuments(db: Tx, accountId: string, rows: ReadonlyArray<{ id: string; builtAt: Date | null }>): Promise<void> {
  if (rows.length === 0) return;
  const d = dialect(db);
  const ids = rows.map((r) => r.id);
  const namesOf = await fileNamesOf(db, accountId, ids);
  const heads = await db.select(HEADER).from(messages).where(and(eq(messages.accountId, accountId), inArray(messages.id, ids)));
  const runs = await runLexemesOf(db, accountId, ids);
  const builtAt = new Map(rows.map((r) => [r.id, r.builtAt]));
  const shape = d.ts(SEARCH_DOCUMENT_SHAPE_AT);
  for (let i = 0; i < heads.length; i += INSERT_CHUNK) {
    const chunk = heads.slice(i, i + INSERT_CHUNK);
    const head: SQL[] = [];
    const text: SQL[] = [];
    const terms: SQL[] = [];
    for (const h of chunk) {
      const names = namesOf.get(h.id) ?? [];
      // The writer's own document with no body: its head, its corpus, and as its text the names, whole and in parts.
      const doc = searchDocumentOf(inputOf(accountId, h, names, { bodyText: "", source: "headers_only" }));
      const vectors = d.search.document(doc.parts)!;
      head.push(sql`when ${h.id} then ${vectors.head}`);
      terms.push(sql`when ${h.id} then ${doc.terms}`);
      const at = builtAt.get(h.id);
      const named = names.length > 0 && (at == null || new Date(at).getTime() < SEARCH_FILE_NAMES_SHAPE_AT.getTime());
      const added = [named ? doc.parts.body : "", compoundWords(runs.get(h.id) ?? "", names.join(" ").toLowerCase())]
        .filter((t) => t.trim() !== "").join("\n");
      if (added !== "") text.push(sql`when ${h.id} then text_tsv || ${d.search.document({ ...NO_PARTS, body: added })!.text}`);
    }
    await d.exec(db, sql`update message_search set built_at = ${shape},
      head_tsv = case message_id ${sql.join(head, sql` `)} end,
      ${text.length === 0 ? sql`` : sql`text_tsv = case message_id ${sql.join(text, sql` `)} else text_tsv end,`}
      terms = case message_id ${sql.join(terms, sql` `)} end
      where account_id = ${accountId} and built_at < ${shape} and message_id in (${sql.join(chunk.map((h) => sql`${h.id}`), sql`, `)})`);
  }
}

/** A stored recipient list, read defensively: jsonb written by older code may hold anything. */
function addressList(v: unknown): EmailAddress[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((a) => (a && typeof a === "object" && typeof (a as EmailAddress).address === "string")
    ? [{ name: typeof (a as EmailAddress).name === "string" ? (a as EmailAddress).name : null, address: (a as EmailAddress).address }]
    : []);
}

/** Re-index one stored message from what the store now holds — the restore writers' call. */
export async function reindexMessageSearch(db: Tx, accountId: string, messageId: string): Promise<void> {
  const rows = await searchInputsFromStore(db, accountId, [messageId]);
  await upsertMessageSearchRows(db, rows);
}

/**
 * One stored letter's input with body words the store does not hold: a letter back from the server
 * whose body stays withheld, indexed as ingest indexes a withheld body. `null` for no such letter.
 */
export async function storedSearchInputWith(
  db: Tx, accountId: string, messageId: string, body: { bodyText: string; source: SearchSource },
): Promise<MessageSearchInput | null> {
  const [row] = await db.select(HEADER).from(messages)
    .where(and(eq(messages.accountId, accountId), eq(messages.id, messageId))).limit(1);
  if (!row) return null;
  return inputOf(accountId, row, (await fileNamesOf(db, accountId, [messageId])).get(messageId) ?? [], body);
}

/** Living messages with and without a document — the backfill's progress, derived, never stored. */
export async function searchIndexProgress(db: Tx, accountId: string): Promise<{ done: number; total: number }> {
  const d = dialect(db);
  const rows = await d.exec(db, sql`
    select ${d.castInt(sql`count(*)`)} as total, ${d.castInt(sql`count(s.message_id)`)} as done
    from messages m left join message_search s on s.message_id = m.id and s.account_id = ${accountId}
    where m.account_id = ${accountId} and m.deleted_at is null`);
  return { total: Number(rows[0]?.[0] ?? 0), done: Number(rows[0]?.[1] ?? 0) };
}

/**
 * The shape an account's marker is current in: the present one where the store has vectors and its
 * caller refills the parts, else the file names' shape, so a store whose refill is off never owes
 * every account for a shape it is not brought to.
 */
function markerShape(db: unknown, refillParts: boolean | undefined): Date {
  return shaped(db) && refillParts === true ? SEARCH_DOCUMENT_SHAPE_AT : SEARCH_FILE_NAMES_SHAPE_AT;
}

/** The marker is absent, or older than the shape it is current in: documents are owed or owed again. */
function markerOwed(db: unknown, shape: Date): SQL {
  return shaped(db)
    ? or(isNull(passProgress.doneAt), lt(passProgress.doneAt, shape))!
    : isNull(passProgress.doneAt);
}

/** The pass whose done mark is the marker: one row of `pass_progress` per account (mail 0203). */
const BACKFILL = "search_index_backfill" as const;

/** Does this account hold at least one living letter? The question both store backfills' lists ask. */
export async function accountHasLivingMail(db: Tx, accountId: string): Promise<boolean> {
  const [letter] = await db.select({ id: messages.id }).from(messages)
    .where(and(eq(messages.accountId, accountId), isNull(messages.deletedAt))).limit(1);
  return letter !== undefined;
}

/**
 * The same answer for every account one tail turn asks: the html-words and the search lists ask
 * identically, and the worker hands both the same lookup, so an empty account is asked once per
 * turn. A failed read is never remembered, so the next ask tries again; a new turn builds a new
 * lookup, so a yield or an end never carries an old answer over.
 */
export function livingMailTurn(forAccount: (accountId: string) => Tx): (accountId: string) => Promise<boolean> {
  const answers = new Map<string, boolean>();
  return async (accountId) => {
    const remembered = answers.get(accountId);
    if (remembered !== undefined) return remembered;
    const has = await accountHasLivingMail(forAccount(accountId), accountId);
    answers.set(accountId, has);
    return has;
  };
}

/**
 * The accounts the backfill still owes: living mail and no marker, or a marker older than the
 * shape it is current in ({@link markerShape}). The tail walks this list, not its snapshot of enabled
 * mailboxes, so an account whose only mailbox is disabled, or whose account is parked, is still indexed
 * from the store. An account being erased is owed nothing: its letters are on their way out, and a new
 * document would only bring their words back. `shard` is the caller's predicate over `accounts.id`;
 * `hasLivingMail` is a caller's shared lookup for the living-mail question ({@link livingMailTurn}).
 */
export async function searchIndexOwedAccounts(
  db: Tx,
  opts: {
    limit: number; shard?: SQL; forAccount?: (accountId: string) => Tx; refillParts?: boolean;
    hasLivingMail?: (accountId: string) => Promise<boolean>;
  },
): Promise<string[]> {
  if (opts.limit === 0) return [];
  const query = db.select({ id: accounts.id }).from(accounts)
    .leftJoin(passProgress, onPass(BACKFILL, accounts.id))
    .where(and(
      isNull(accounts.erasedAt),
      markerOwed(db, markerShape(db, opts.refillParts)),
      opts.forAccount === undefined ? sql`exists (select 1 from ${messages} where ${messages.accountId} = ${accounts.id} and ${messages.deletedAt} is null)` : undefined,
      opts.shard,
    ))
    .orderBy(accounts.id);
  if (opts.forAccount === undefined) return (await query.limit(opts.limit)).map((row) => row.id);

  const accountDb = opts.forAccount;
  const livingMail = opts.hasLivingMail ?? ((id: string) => accountHasLivingMail(accountDb(id), id));
  const owed: string[] = [];
  for (const { id } of await query) {
    if (await livingMail(id)) owed.push(id);
    if (owed.length === opts.limit) break;
  }
  return owed;
}

/** Has this account's backfill finished? `false` for no mark or a failed read. */
export async function searchIndexBuilt(db: Tx, accountId: string): Promise<boolean> {
  try {
    return (await readPassProgress(db, accountPass(BACKFILL, accountId))).doneAt !== null;
  } catch {
    return false;
  }
}

/** Is this marker current in `shape`? */
function currentIn(db: unknown, at: Date | string | null | undefined, shape: Date): boolean {
  return at != null && (!shaped(db) || new Date(at).getTime() >= shape.getTime());
}

export interface SearchIndexBackfillResult {
  /** False when the marker was already written in the shape it is current in — nothing was read. */
  readonly ran: boolean;
  /** Documents built or brought to the present shape. */
  readonly written: number;
  readonly rounds: number;
  /** The completion marker was written by this run. */
  readonly marked: boolean;
  /** Letters a refill round gave up on at its statement timeout and walked past, left as they were. */
  readonly skipped?: number;
}

/**
 * THE STORE-ONLY BACKFILL — `search_index_backfill` in the worker's pass registry. No mailbox, no
 * adapter: every word it writes is already in the store. Two walks, newest first, one transaction per
 * round, at most `rounds` rounds a run between them:
 *
 * 1. Until the marker is current in the file names' shape: a letter with no document is built from the
 *    store; one with a file name and a document older than that shape is brought to the present one
 *    ({@link refillDocuments}). What is left owed is the resume point. The marker is written in the
 *    file names' shape once the account's living messages all have a document.
 * 2. Only with `refillParts`, on a store with vectors: every living letter once, `refillBatch` (else
 *    `batch`) at a time from the resume point kept in the marker's row; of each window, the documents
 *    older than the present shape that hold a run to split ({@link RUN_OWED}) are refilled. A round past
 *    its statement timeout is walked past and its letters left as they were. The marker is written in
 *    the present shape when the walk ends.
 */
export async function searchIndexBackfillPass(args: {
  db: Tx; accountId: string; now?: () => Date;
  batch?: number; rounds?: number; refillParts?: boolean; refillBatch?: number; statementTimeoutMs?: number;
}): Promise<SearchIndexBackfillResult> {
  const { db, accountId } = args;
  const batch = args.batch ?? SEARCH_INDEX_BATCH;
  const maxRounds = args.rounds ?? SEARCH_INDEX_ROUNDS_PER_CYCLE;
  const now = args.now ?? (() => new Date());
  const target = markerShape(db, args.refillParts);
  // A failed read throws to the tail runner: the next statement would fail on the same database anyway.
  let marks: { doneAt: Date | string | null; cursor: string | null } = await readPassProgress(db, accountPass(BACKFILL, accountId));
  if (currentIn(db, marks.doneAt, target)) return { ran: false, written: 0, rounds: 0, marked: false };
  let written = 0;
  let rounds = 0;
  let marked = false;
  if (!currentIn(db, marks.doneAt, SEARCH_FILE_NAMES_SHAPE_AT)) {
    const first = await documentRounds(db, accountId, batch, maxRounds, now);
    written += first.written;
    rounds += first.rounds;
    if (!first.drained) return { ran: true, written, rounds, marked };
    const p = await searchIndexProgress(db, accountId);
    if (!(p.total > 0 && p.done >= p.total)) return { ran: true, written, rounds, marked };
    marked = await stampSearchIndexBuilt(db, accountId, now(), SEARCH_FILE_NAMES_SHAPE_AT);
    if (target === SEARCH_FILE_NAMES_SHAPE_AT || !marked) return { ran: true, written, rounds, marked };
    marked = false;
    marks = { ...marks, cursor: null };
  }
  const walk = await partRounds(db, accountId, positionOf(marks.cursor), {
    batch: args.refillBatch ?? batch, rounds: maxRounds - rounds, now, timeoutMs: args.statementTimeoutMs ?? SEARCH_REFILL_STATEMENT_TIMEOUT_MS,
  });
  written += walk.written;
  rounds += walk.rounds;
  if (walk.drained) marked = await stampSearchIndexBuilt(db, accountId, now(), SEARCH_DOCUMENT_SHAPE_AT);
  return { ran: true, written, rounds, marked, ...(walk.skipped > 0 ? { skipped: walk.skipped } : {}) };
}

/** Walk 1: the letters with no document, and those with a file name and a document older than its shape. */
async function documentRounds(
  db: Tx, accountId: string, batch: number, maxRounds: number, now: () => Date,
): Promise<{ written: number; rounds: number; drained: boolean }> {
  // A document older than the file names' shape is owed here only where that shape changed it: a file name.
  const older = shaped(db) ? and(lt(messageSearch.builtAt, SEARCH_FILE_NAMES_SHAPE_AT), sql`exists (select 1 from ${attachments}
    where ${attachments.accountId} = ${accountId} and ${attachments.messageId} = ${messages.id} and ${attachments.filename} is not null)`) : undefined;
  let written = 0;
  let rounds = 0;
  let after: { date: Date | null; id: string } | null = null;
  while (rounds < maxRounds) {
    rounds += 1;
    const page = await db.transaction(async (tx) => {
      const ids = await tx.select({ id: messages.id, date: messages.date, doc: messageSearch.messageId, builtAt: messageSearch.builtAt }).from(messages)
        .leftJoin(messageSearch, eq(messageSearch.messageId, messages.id))
        .where(and(
          eq(messages.accountId, accountId), isNull(messages.deletedAt),
          older === undefined ? isNull(messageSearch.messageId) : or(isNull(messageSearch.messageId), older),
          ...(after === null ? [] : [olderThan(after)]),
        ))
        .orderBy(sql`${messages.date} desc nulls last`, desc(messages.id))
        .limit(batch);
      const t = tx as unknown as Tx;
      const inputs = await searchInputsFromStore(t, accountId, ids.filter((r) => r.doc === null).map((r) => r.id));
      await upsertMessageSearchRows(t, inputs, now());
      await refillDocuments(t, accountId, ids.filter((r) => r.doc !== null).map((r) => ({ id: r.id, builtAt: r.builtAt })));
      return ids;
    });
    written += page.length;
    const last = page[page.length - 1];
    if (page.length < batch || !last) return { written, rounds, drained: true };
    after = { date: last.date, id: last.id };
  }
  return { written, rounds, drained: false };
}

/**
 * Walk 2: the next `batch` living letters from `from`, whatever they hold, so each round reads a fixed
 * window and every letter is read once; of them, the documents that hold a run to split are refilled
 * and a letter with no document is built. The window's last letter is the resume point, written in the
 * round's own transaction.
 */
async function partRounds(
  db: Tx, accountId: string, from: { date: Date | null; id: string } | null,
  opts: { batch: number; rounds: number; now: () => Date; timeoutMs: number },
): Promise<{ written: number; rounds: number; drained: boolean; skipped: number }> {
  const { batch, now } = opts;
  const ms = Math.floor(opts.timeoutMs);
  if (!Number.isInteger(ms) || ms <= 0) throw new Error(`statement timeout ${String(opts.timeoutMs)} is not a positive integer`);
  const d = dialect(db);
  const owed = sql<boolean>`(${messageSearch.builtAt} < ${d.ts(SEARCH_DOCUMENT_SHAPE_AT)} and ${RUN_OWED})`;
  const windowOf = (after: { date: Date | null; id: string } | null) => and(
    eq(messages.accountId, accountId), isNull(messages.deletedAt), ...(after === null ? [] : [olderThan(after)]),
  );
  const order = [sql`${messages.date} desc nulls last`, desc(messages.id)] as const;
  let written = 0;
  let rounds = 0;
  let skipped = 0;
  let after = from;
  while (rounds < opts.rounds) {
    rounds += 1;
    let page: { read: number; written: number; last: { date: Date | null; id: string } | undefined };
    try {
      page = await db.transaction(async (tx) => {
        const t = tx as unknown as Tx;
        await d.exec(t, pgOnly(sql`select set_config('statement_timeout', ${sql.raw(`'${String(ms)}'`)}, true)`));
        const rows = await tx.select({ id: messages.id, date: messages.date, doc: messageSearch.messageId, builtAt: messageSearch.builtAt, owed })
          .from(messages).leftJoin(messageSearch, eq(messageSearch.messageId, messages.id))
          .where(windowOf(after)).orderBy(...order).limit(batch);
        const missing = rows.filter((r) => r.doc === null).map((r) => r.id);
        await upsertMessageSearchRows(t, await searchInputsFromStore(t, accountId, missing), now());
        const stale = rows.filter((r) => r.doc !== null && r.owed === true);
        await refillDocuments(t, accountId, stale.map((r) => ({ id: r.id, builtAt: r.builtAt })));
        const last = rows[rows.length - 1];
        if (last) await keepCursor(t, accountId, last, now());
        return { read: rows.length, written: missing.length + stale.length, last };
      });
    } catch (err) {
      if (!isStatementTimeout(err)) throw err;
      // Past the window without reading its documents: its letters keep the words they have.
      const ids = await db.select({ id: messages.id, date: messages.date }).from(messages).where(windowOf(after)).orderBy(...order).limit(batch);
      const last = ids[ids.length - 1];
      if (last) await keepCursor(db, accountId, last, now());
      skipped += ids.length;
      page = { read: ids.length, written: 0, last };
    }
    written += page.written;
    if (page.read < batch || page.last === undefined) return { written, rounds, drained: true, skipped };
    after = { date: page.last.date, id: page.last.id };
  }
  return { written, rounds, drained: false, skipped };
}

/** A statement the server stopped at its `statement_timeout` (57014). */
function isStatementTimeout(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return e?.code === "57014" || e?.cause?.code === "57014";
}

/** Walk 2's resume point in the marker's row: the last letter read, as `<date in ms>|<id>` (no date: `|<id>`). */
async function keepCursor(db: Tx, accountId: string, pos: { date: Date | null; id: string }, at: Date): Promise<void> {
  const cursor = `${pos.date === null ? "" : new Date(pos.date).getTime()}|${pos.id}`;
  await writePassProgress(db, accountPass(BACKFILL, accountId), { cursor }, { now: at });
}

/** The position a stored resume point names; `null` (from the top) for none or one this walk did not write. */
function positionOf(cursor: string | null): { date: Date | null; id: string } | null {
  const m = cursor === null ? null : /^(\d*)\|([0-9a-f-]{36})$/i.exec(cursor);
  return m ? { date: m[1] === "" ? null : new Date(Number(m[1])), id: m[2]! } : null;
}

/** Strictly after `(date, id)` under `date desc nulls last, id desc` — the History keyset. */
function olderThan(pos: { date: Date | null; id: string }): SQL {
  return pos.date === null
    ? and(isNull(messages.date), lt(messages.id, pos.id))!
    : or(lt(messages.date, pos.date), and(eq(messages.date, pos.date), lt(messages.id, pos.id)), isNull(messages.date))!;
}

/**
 * Write the completion marker in `shape` once, and again over one older than it; the walk's resume
 * point goes with it. An account with no mark gains one, but only while it still has living mail — an
 * erased account's empty store must not grow a row back.
 */
async function stampSearchIndexBuilt(db: Tx, accountId: string, at: Date, shape: Date): Promise<boolean> {
  const d = dialect(db);
  await writePassProgress(db, accountPass(BACKFILL, accountId), { doneAt: shapeFloor(at, shape), cursor: null }, {
    onlyIf: sql`exists (select 1 from messages where account_id = ${accountId} and deleted_at is null)`,
    onExisting: {
      doneAt: sql`case when ${passProgress.doneAt} < ${d.ts(shape)}
        then ${proposed("doneAt")} else coalesce(${passProgress.doneAt}, ${proposed("doneAt")}) end`,
      cursor: null,
    },
    now: at,
  });
  try {
    return currentIn(db, (await readPassProgress(db, accountPass(BACKFILL, accountId))).doneAt, shape);
  } catch {
    return false;
  }
}
