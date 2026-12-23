import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import {
  accountPass,
  accountSettings,
  auditAction,
  auditLog,
  automaticAnswerWhere,
  contacts,
  fencedAccountWrite,
  folderState,
  knownOrDecidedCorrespondents,
  mailboxFolders,
  mailboxes,
  messageBodies,
  messageInstances,
  messages,
  readHistoricalOwnAddresses,
  readListAddresses,
  readPassProgress,
  upsertPersonContacts,
  writePassProgress,
  type Tx,
} from "@trafficflow/db";
import {
  addressesOf,
  inSentFolderSql,
  makeDrizzleRepo,
  ownWritingOnThreads,
} from "@trafficflow/core/adapters/drizzle-repo";
/* The mail leaf, never the barrel: the local engines bundle this pass. */
import {
  boundedReferenceIds,
  historicLetterOfHead,
  isDeliveryReportShape,
  isListOrBulkMail,
  parseMessageIds,
  type HistoricLetter,
} from "@trafficflow/core/mail";
import {
  HISTORIC_LETTER_MAX_RECIPIENTS,
  OUT_OF_OFFICE,
  SEED_SCAN_LIMIT,
  hasMachineSentHeaders,
  isRobotAddress,
} from "@trafficflow/core/seed-filters";
import type { MailboxAdapter } from "@trafficflow/core/adapters/imap";
import { dialect } from "@trafficflow/db/dialect";

/* WHOM THE ACCOUNT ALREADY KNOWS, READ FROM ITS OWN HISTORY (owner, 21 Dec 2026: "he's already in my
 * ohbox and I have a running thread. solve this at the core"). The gate reads `contacts` as the people
 * the account knows, and a conversation could run, or a letter stand in the Ohbox, with nothing written
 * about its sender: Sent mail stored before the store learned from older Sent mail, past the retro's
 * newest copies, or from before the consent point; a placement the person made, recorded on the letter
 * alone. This walk reads that history in pages and writes the lasting decision the live paths write,
 * a person's contact, account-wide.
 *  - A letter the person wrote (an instance in a Sent folder of any mailbox; no machine-sent letter, no
 *    calendar's answer or receipt by its parts' stored types, no mass mailing, no robot): after its mailbox's consent point its
 *    recipients are known; before it they go through the store's rule for older Sent mail
 *    (`learnHistoricCorrespondents`, which keeps the Sent review's answers; a letter stored by the
 *    review's answer could have been shown in it and is left out without asking).
 *  - A letter of somebody else's in the Ohbox, its provider's `pass`, no identity claim, no unconfirmed
 *    hold, no list or bulk mail: its sender is known when a letter the person wrote (Sent) in its
 *    conversation names them, or when the person placed it there (`decided_at`) and it answers no letter
 *    the account holds. Every admission that lets one letter in for itself alone answers a stored
 *    letter, so such a placement can only be the person's own: read off the letter, never off a record
 *    that ages out.
 * Never a sender with a rule of any kind (enabled or not, on the address or its domain), a removed rule or
 * a contact already, nor an own address, a list's address or a robot. Contacts only: no move, no rule. The
 * walk follows `message_instances` by its unique locator index, resumes where it stopped (the cursor moves
 * past a page before the page is learned from, so one page that fails is passed, not repeated for ever),
 * and starts again a day after it last ended, so placements made since are read too. */

/** Instances one page reads. */
export const KNOWN_SENDER_PAGE = 250;
/** Pages one run reads at most. */
export const KNOWN_SENDER_PAGES = 4;
/** How long a finished walk rests before the next one starts. */
export const KNOWN_SENDER_REWALK_MS = 24 * 60 * 60 * 1000;

const OHBOX = "INBOX";
/** Contacts one write takes. */
const WRITE_CHUNK = 500;
/** Older Sent letters one history question takes, each its own short transaction. */
const HISTORY_CHUNK = 25;
/** Header blocks read between two turns of the loop. */
const HEADS_PER_TURN = 50;

export interface KnownSenderBackfillDeps {
  accountId: string;
  now?: Date;
  /** Test seams. Defaults {@link KNOWN_SENDER_PAGE}, {@link KNOWN_SENDER_PAGES}. */
  page?: number;
  pages?: number;
  /** Test seam: what one page teaches. Default: the two arms below. */
  learn?: (
    db: Tx,
    accountId: string,
    range: { sent: boolean; mailboxId: string },
    ids: readonly string[],
  ) => Promise<number>;
}

export interface KnownSenderBackfillResult {
  /** Contacts written. */
  learned: number;
  /** Instances read. */
  read: number;
  /** The walk reached its end (this run, or it is resting). */
  done: boolean;
}

/** One folder of one mailbox the walk reads: a Sent folder, or the Ohbox. */
interface Range {
  mailboxId: string;
  folder: string;
  sent: boolean;
}

/** Where the walk stands: a range, and the last instance read in it (none: its start). */
interface Position {
  m: string;
  f: string;
  v: string | null;
  u: number | null;
}

/** THE WALK, one run for ONE account. Idempotent: what it writes leaves its candidates. */
export async function knownSenderBackfill(
  db: Tx,
  deps: KnownSenderBackfillDeps,
): Promise<KnownSenderBackfillResult> {
  const { accountId } = deps;
  const now = deps.now ?? new Date();
  const size = deps.page ?? KNOWN_SENDER_PAGE;
  const pages = deps.pages ?? KNOWN_SENDER_PAGES;
  const key = accountPass("known_sender_backfill", accountId);
  const marks = await readPassProgress(db, key);
  const resting = marks.doneAt !== null && now.getTime() - marks.doneAt.getTime() < KNOWN_SENDER_REWALK_MS;
  if (resting) return { learned: 0, read: 0, done: true };
  const result: KnownSenderBackfillResult = { learned: 0, read: 0, done: false };
  const startedAt = marks.doneAt === null ? (marks.startedAt ?? now) : now;
  const mark = (write: { doneAt: Date | null; startedAt: Date | null; cursor: string | null }) =>
    fencedAccountWrite(db, { accountId }, (tx) => writePassProgress(tx, key, write, { now }));

  const ranges = await rangesOf(db, accountId);
  let at = marks.doneAt === null ? positionOf(marks.cursor) : null;
  let i = 0;
  if (at !== null) {
    const here = at;
    i = ranges.findIndex((r) => r.mailboxId === here.m && r.folder === here.f);
    // The range is gone (a mailbox removed, a folder renamed): the next one in order, from its start.
    if (i < 0) {
      i = ranges.findIndex((r) => order(r, here) > 0);
      if (i < 0) i = ranges.length;
      at = null;
    }
  }
  for (let read = 0; read < pages && i < ranges.length;) {
    const range = ranges[i]!;
    const page = await pageOf(db, accountId, range, at, size);
    const last = page.at(-1);
    if (page.length < size || last === undefined) {
      i += 1;
      at = null;
    } else {
      at = { m: range.mailboxId, f: range.folder, v: String(last.uidvalidity), u: Number(last.uid) };
    }
    if (page.length === 0) continue;
    read += 1;
    result.read += page.length;
    // Past this page first: a page that throws is passed by the next run, and read again by the next walk.
    if (i >= ranges.length) await mark({ doneAt: now, startedAt: null, cursor: null });
    else await mark({ doneAt: null, startedAt, cursor: JSON.stringify(at ?? startOf(ranges[i]!)) });
    result.learned += await (deps.learn ?? learnFrom)(
      db,
      accountId,
      range,
      page.map((p) => p.messageId),
    );
  }

  if (i >= ranges.length) {
    await mark({ doneAt: now, startedAt: null, cursor: null });
    result.done = true;
    return result;
  }
  await mark({ doneAt: null, startedAt, cursor: JSON.stringify(at ?? startOf(ranges[i]!)) });
  return result;
}

const startOf = (r: Range): Position => ({ m: r.mailboxId, f: r.folder, v: null, u: null });

/** The account's Sent folders and Ohboxes, mailboxes not erased, in one stable order. */
async function rangesOf(db: Tx, accountId: string): Promise<Range[]> {
  const sent = await db
    .select({ mailboxId: mailboxFolders.mailboxId, folder: mailboxFolders.folder })
    .from(mailboxFolders)
    .innerJoin(mailboxes, eq(mailboxes.id, mailboxFolders.mailboxId))
    .where(
      and(
        eq(mailboxes.accountId, accountId),
        isNull(mailboxes.erasedAt),
        inSentFolderSql(mailboxFolders.folder, mailboxes.sentFolder),
      ),
    );
  const boxes = await db
    .select({ id: mailboxes.id })
    .from(mailboxes)
    .where(and(eq(mailboxes.accountId, accountId), isNull(mailboxes.erasedAt)));
  const out: Range[] = [
    ...sent.map((s) => ({ mailboxId: s.mailboxId, folder: s.folder, sent: true })),
    ...boxes.map((b) => ({ mailboxId: b.id, folder: OHBOX, sent: false })),
  ];
  return out.sort((a, b) => order(a, { m: b.mailboxId, f: b.folder }));
}

function order(a: Pick<Range, "mailboxId" | "folder">, b: Pick<Position, "m" | "f">): number {
  if (a.mailboxId !== b.m) return a.mailboxId < b.m ? -1 : 1;
  return a.folder === b.f ? 0 : a.folder < b.f ? -1 : 1;
}

/** A stored cursor, or null for one this build cannot read (the walk then starts at the top). */
function positionOf(cursor: string | null): Position | null {
  if (cursor === null) return null;
  try {
    const p = JSON.parse(cursor) as Partial<Position>;
    if (typeof p.m !== "string" || typeof p.f !== "string") return null;
    const v = typeof p.v === "string" && /^\d+$/.test(p.v) ? p.v : null;
    const u = typeof p.u === "number" && Number.isInteger(p.u) ? p.u : null;
    return { m: p.m, f: p.f, v: v !== null && u !== null ? v : null, u: v !== null && u !== null ? u : null };
  } catch {
    return null;
  }
}

/**
 * The instances after one locator, as ONE row comparison. The epoch is bound as its decimal text and
 * cast in the statement, the form the device column's own writer binds: the phone's binding takes no
 * bigint, and a raw one would fail the walk's second page there.
 */
export function instancesAfter(uidvalidity: string, uid: number): SQL {
  return sql`(${messageInstances.uidvalidity}, ${messageInstances.uid}) > (cast(${uidvalidity} as bigint), ${uid})`;
}

/**
 * One page of a range's instances after `at`, by the locator index's own order. The cursor is ONE row
 * comparison, an index condition on every store (an `or` of the two columns is a filter on Postgres,
 * which would read the range from its start on every page).
 */
async function pageOf(db: Tx, accountId: string, range: Range, at: Position | null, size: number) {
  const after = at === null || at.v === null || at.u === null ? undefined : instancesAfter(at.v, at.u);
  return db
    .select({
      messageId: messageInstances.messageId,
      uidvalidity: messageInstances.uidvalidity,
      uid: messageInstances.uid,
    })
    .from(messageInstances)
    .where(
      and(
        eq(messageInstances.mailboxId, range.mailboxId),
        eq(messageInstances.folder, range.folder),
        eq(messageInstances.accountId, accountId),
        after,
      ),
    )
    .orderBy(asc(messageInstances.uidvalidity), asc(messageInstances.uid))
    .limit(size);
}

/** The page's letters, read once, and what each of the two arms learns from them. */
async function learnFrom(db: Tx, accountId: string, range: Range, ids: readonly string[]): Promise<number> {
  const rows = await db
    .select({
      id: messages.id,
      from: messages.fromAddress,
      to: messages.toAddresses,
      cc: messages.ccAddresses,
      header: messages.messageIdHeader,
      subject: messages.subject,
      auth: messages.authVerdict,
      senderCheck: messages.senderCheck,
      unconfirmed: messages.unconfirmedHold,
      threadId: messages.threadId,
      arrivedAt: messages.arrivedAt,
      date: messages.date,
      createdAt: messages.createdAt,
      headers: messageBodies.headers,
      desired: folderState.desiredFolder,
      decidedAt: folderState.decidedAt,
      automatic: range.sent
        ? sql<number>`case when ${automaticAnswerWhere(dialect(db), { id: sql`${messages.id}`, accountId: sql`${messages.accountId}` })} then 1 else 0 end`.as(
            "ks_automatic",
          )
        : sql<number>`0`.as("ks_automatic"),
    })
    .from(messages)
    .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
    .leftJoin(folderState, eq(folderState.messageId, messages.id))
    .where(
      and(eq(messages.accountId, accountId), inArray(messages.id, [...ids]), isNull(messages.deletedAt)),
    );
  const own = await readHistoricalOwnAddresses(db, accountId);
  return range.sent
    ? learnFromSent(db, accountId, range.mailboxId, rows, own)
    : learnFromOhbox(db, accountId, rows, own);
}

type LetterRow = {
  id: string;
  from: string;
  to: unknown;
  cc: unknown;
  header: string | null;
  subject: string;
  auth: string | null;
  senderCheck: string | null;
  unconfirmed: boolean | null;
  threadId: string | null;
  arrivedAt: Date | null;
  date: Date | null;
  createdAt: Date;
  headers: unknown;
  desired: string | null;
  decidedAt: Date | null;
  /** A calendar's answer or a report in the person's Sent folder: nobody wrote it. */
  automatic: number;
};

/** Letters the person wrote: recipients after the consent point are known, older ones go through the history rule. */
async function learnFromSent(
  db: Tx,
  accountId: string,
  mailboxId: string,
  rows: readonly LetterRow[],
  own: ReadonlySet<string>,
): Promise<number> {
  const since = await makeDrizzleRepo(db as never).correspondenceSince(accountId, mailboxId);
  const [settings] = await db
    .select({ answered: accountSettings.seedConfirmedAt })
    .from(accountSettings)
    .where(eq(accountSettings.accountId, accountId))
    .limit(1);
  const answered = settings?.answered ?? null;
  const fresh = new Set<string>();
  const historic: HistoricLetter[] = [];
  for (const r of rows) {
    const headers = headersOf(r.headers);
    if (Number(r.automatic) === 1 || hasMachineSentHeaders(headers) || OUT_OF_OFFICE.test(r.subject))
      continue;
    const all = [...new Set([...addressesOf(r.to), ...addressesOf(r.cc)])].filter(
      (a) => a.includes("@") && !own.has(a),
    );
    if (all.length === 0 || all.length > HISTORIC_LETTER_MAX_RECIPIENTS) continue;
    const recipients = all.filter((a) => !isRobotAddress(a));
    if (recipients.length === 0) continue;
    const at = r.arrivedAt ?? r.date ?? r.createdAt;
    if (since !== null && at.getTime() > since.getTime()) {
      for (const a of recipients) fresh.add(a);
      continue;
    }
    // Stored by the review's answer: the review could have shown its people, and keeps its answer.
    if (answered !== null && r.createdAt.getTime() <= answered.getTime()) continue;
    historic.push({ author: r.from.trim().toLowerCase(), recipients, observedInSent: true });
  }
  return (
    (await learnPeople(db, accountId, [...fresh])) + (await learnHistoric(db, accountId, mailboxId, historic))
  );
}

/** Older letters of the person's through the store's rule for them, each address asked once, until `until`. */
async function learnHistoric(
  db: Tx,
  accountId: string,
  mailboxId: string,
  historic: readonly HistoricLetter[],
  until = Infinity,
): Promise<number> {
  // A list's address is nobody's acceptance, in older mail as in new (one read for the page).
  const lists = await readListAddresses(db, accountId, [...new Set(historic.flatMap((h) => h.recipients))]);
  const asked = new Set(lists.keys());
  const older: HistoricLetter[] = [];
  for (const h of historic) {
    const recipients = h.recipients.filter((a) => !asked.has(a));
    for (const a of recipients) asked.add(a);
    if (recipients.length > 0) older.push({ ...h, recipients });
  }
  let learned = 0;
  for (let at = 0; at < older.length; at += HISTORY_CHUNK) {
    // What was read is learned, its newest part however late it is.
    if (at > 0 && Date.now() >= until) break;
    const part = older.slice(at, at + HISTORY_CHUNK);
    learned += await fencedAccountWrite(db, { accountId }, (tx) =>
      makeDrizzleRepo(tx as never).learnHistoricCorrespondents(accountId, mailboxId, part),
    );
  }
  return learned;
}

/** How long {@link learnSentPeople} may take; what it did not reach is learned as Sent is imported. */
const SENT_PEOPLE_MS = 10_000;

/**
 * WHOM THE PERSON WROTE TO, BEFORE THE FIRST LETTER IS JUDGED: the header lines and the parts' types
 * of the newest Sent letters, read off the mail server once when this install starts to organize a
 * mailbox (the person's agree, or a mailbox added to an account that organizes). The Inbox is imported
 * beside Sent, newest first, so without this a known person's letter was judged, and moved out of the
 * Inbox, before the letter written to them was read. An automatic answer teaches nobody, as at the import.
 * Never throws: what is not read here is learned by the import and the walk, and
 * `releaseKnownAtGate` brings back what was held meanwhile.
 */
export async function learnSentPeople(
  db: Tx,
  o: {
    accountId: string;
    mailboxId: string;
    adapter: Pick<MailboxAdapter, "recentSentHeads">;
    log?: (event: string, detail: Record<string, unknown>) => void;
  },
): Promise<number> {
  if (typeof o.adapter.recentSentHeads !== "function") return 0;
  const until = Date.now() + SENT_PEOPLE_MS;
  try {
    const heads = await o.adapter.recentSentHeads(SEED_SCAN_LIMIT, SENT_PEOPLE_MS * 0.6);
    const letters: HistoricLetter[] = [];
    // The newest first, so a slow device that runs out of time has read the people that matter most.
    for (const [i, head] of heads.entries()) {
      if (i > 0 && i % HEADS_PER_TURN === 0 && Date.now() >= until) break;
      const letter = await historicLetterOfHead(head);
      if (letter !== null) letters.push(letter);
      // A turn for whoever shares this thread: the desktop's window reads from it meanwhile.
      if (i % HEADS_PER_TURN === HEADS_PER_TURN - 1) await new Promise<void>((r) => setTimeout(r, 0));
    }
    const learned = await learnHistoric(db, o.accountId, o.mailboxId, letters, until);
    o.log?.("sent_people_learned", {
      mailboxId: o.mailboxId,
      accountId: o.accountId,
      examined: heads.length,
      learned,
    });
    return learned;
  } catch (err) {
    o.log?.("sent_people_read_failed", {
      mailboxId: o.mailboxId,
      accountId: o.accountId,
      err,
      reason: "the people the account wrote to are learned as their Sent letters are imported instead",
    });
    return 0;
  }
}

/** Letters in the Ohbox: a sender written to in its conversation, or one the person placed there. */
async function learnFromOhbox(
  db: Tx,
  accountId: string,
  rows: readonly LetterRow[],
  own: ReadonlySet<string>,
): Promise<number> {
  const candidates = rows.filter((r) => {
    const from = r.from.trim().toLowerCase();
    const headers = headersOf(r.headers);
    return (
      r.desired === OHBOX &&
      r.auth === "pass" &&
      r.senderCheck !== "impersonation" &&
      r.unconfirmed !== true &&
      from.includes("@") &&
      !own.has(from) &&
      !isRobotAddress(from) &&
      !isListOrBulkMail(headers) &&
      !isDeliveryReportShape(r.from, (headers["content-type"] ?? []).join(" "))
    );
  });
  if (candidates.length === 0) return 0;
  const people = new Set<string>();
  // Written to in its conversation (a letter the person wrote, in Sent, names them), whenever.
  const threaded = candidates.filter((r) => r.threadId !== null);
  const wrote = await ownWritingOnThreads(
    db,
    accountId,
    threaded.map((r) => r.threadId!),
  );
  for (const r of threaded) {
    const from = r.from.trim().toLowerCase();
    if (wrote.get(r.threadId!)?.has(from)) people.add(from);
  }
  // Placed by the person: a decision on a letter that answers nothing the account holds.
  const placed = candidates.filter((r) => r.decidedAt !== null && !people.has(r.from.trim().toLowerCase()));
  const answering = await answersStoredLetters(db, accountId, placed);
  for (const r of placed) if (!answering.has(r.id)) people.add(r.from.trim().toLowerCase());
  return learnPeople(db, accountId, [...people]);
}

/**
 * THE LETTERS AMONG `rows` THAT ANSWER A LETTER THE ACCOUNT HOLDS: their In-Reply-To or References name a
 * stored letter of this account, deleted or not. The reply arm, the retro's release and the thread arm
 * only ever let a letter in for itself alone on such a citation.
 */
async function answersStoredLetters(
  db: Tx,
  accountId: string,
  rows: readonly LetterRow[],
): Promise<Set<string>> {
  const out = new Set<string>();
  const refsOf = new Map<string, string[]>();
  for (const r of rows) {
    const headers = headersOf(r.headers);
    const refs = boundedReferenceIds(
      r.header,
      parseMessageIds(headers["in-reply-to"]),
      parseMessageIds(headers["references"]),
    );
    if (refs.length > 0) refsOf.set(r.id, refs);
  }
  const all = [...new Set([...refsOf.values()].flat())];
  const held = new Set<string>();
  for (let at = 0; at < all.length; at += WRITE_CHUNK) {
    const found = await db
      .selectDistinct({ header: messages.messageIdHeader })
      .from(messages)
      .where(
        and(
          eq(messages.accountId, accountId),
          inArray(messages.messageIdHeader, all.slice(at, at + WRITE_CHUNK)),
        ),
      );
    for (const f of found) if (f.header) held.add(f.header);
  }
  const unresolved: string[] = [];
  for (const [id, refs] of refsOf) {
    if (refs.some((ref) => held.has(ref))) out.add(id);
    else unresolved.push(id);
  }
  /* A reply whose letters are no longer held (the mailbox they were in was erased) may still have been let
     in for itself alone: its admission record says so while it lasts. */
  for (const id of await admittedAlone(db, accountId, unresolved)) out.add(id);
  return out;
}

/** Letters among `ids` an admission record says were let in for themselves alone. */
async function admittedAlone(db: Tx, accountId: string, ids: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (ids.length === 0) return out;
  const letter = sql<string>`(${auditLog.payload} ->> 'messageId')`;
  const rows = await db
    .select({ payload: auditLog.payload })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.accountId, accountId),
        inArray(auditLog.action, [
          auditAction("screener.correspondent_admitted"),
          auditAction("screener.bounce_admitted"),
        ]),
        inArray(letter, [...ids]),
      ),
    );
  for (const r of rows) {
    const p = (typeof r.payload === "string" ? safeJson(r.payload) : r.payload) as {
      messageId?: unknown;
      named?: unknown;
    } | null;
    if (typeof p?.messageId === "string" && p.named !== true) out.add(p.messageId);
  }
  return out;
}

/** The people not settled yet (no rule, no removal, no contact, no list's address), as a person's contacts. */
async function learnPeople(db: Tx, accountId: string, addresses: readonly string[]): Promise<number> {
  if (addresses.length === 0) return 0;
  const settled = await knownOrDecidedCorrespondents(db, accountId, addresses);
  const lists = await readListAddresses(db, accountId, addresses);
  const open = addresses.filter((a) => !settled.has(a) && !lists.has(a)).sort();
  let learned = 0;
  for (let at = 0; at < open.length; at += WRITE_CHUNK) {
    const part = open.slice(at, at + WRITE_CHUNK);
    learned += await fencedAccountWrite(db, { accountId }, (tx) =>
      upsertPersonContacts(tx.insert(contacts), accountId, part),
    );
  }
  return learned;
}

/** A stored header map — JSON on the server, JSON text on the device store. */
function headersOf(value: unknown): Record<string, string[]> {
  const v = typeof value === "string" ? safeJson(value) : value;
  return v !== null && typeof v === "object" ? (v as Record<string, string[]>) : {};
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}
