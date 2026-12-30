import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  accountSettings, automaticAnswerWhere, autoReplyByUsWhere, folderState, hasAdvisoryHoldReason, heldSortKey, mailboxFolders, mailboxes, messageBodies,
  messageInstances, messages, notFailedAuthSql, readListAddresses, readOwnAddresses, ruleMatchKeySql,
  rules as rulesTbl, threads, type AccountRelations, type Tx,
} from "@trafficflow/db";
import { dialect, pgOnly } from "@trafficflow/db/dialect";
import { MAX_STORED_ADDRESS_CHARS } from "./stored-values.js";
import {
  autoReplySuppression, DEFAULT_OHBOX_POLICY, evaluateRules, isDeliveryReportShape, isListOrBulkMail, type Rule,
} from "./rules.js";
import { ruleMatchKey } from "./rule-order.js";
import { billingFilingPolicy, customMailDomain } from "./sender-check.js";
import type { NormalizedMessage } from "./types.js";
import { baseSubject, boundedReferenceIds, MAX_THREAD_CANDIDATES, parseMessageIds } from "./threading.js";
import { CONSENTING_DESTINATIONS, SENT_SHAPED_PATHS } from "./types.js";

/**
 * HAS THIS ACCOUNT WRITTEN TO THEM — the one predicate. A correspondent is never first contact:
 * the Screener holds nobody this account wrote to, and nothing files them as spam on the model's
 * word. Evidence is a copy in the mailbox's own Sent folder — the server's answer, never the
 * `From` header a stranger writes — addressed to them (`wrote`), or named by their mail's
 * In-Reply-To/References (`replied`). A copy's id travels with every reply, forward and list
 * archive, so only a copy whose To or Cc names them makes them somebody this account wrote to
 * (`named`); an answer from another address is a correspondent for that message alone. An
 * automatic reply is not writing, nor is a calendar's answer or a receipt ({@link writtenByHandSql}).
 * The `wrote` arm counts only writing AFTER the consent point: older Sent mail is the Sent review's question. An answer from somebody a letter the person wrote
 * names counts whenever that letter was written (owner, 21 Dec 2026: a running conversation is never
 * screened); an answer from an address it does not name, only for a copy after the consent point.
 */
export interface CorrespondentEvidence {
  /** When this account wrote — the Sent copy's own arrival, else its date. */
  sentAt: Date;
  via: "wrote" | "replied";
  /**
   * The copy names them in To or Cc: the person wrote TO them, which teaches a contact. Always
   * true for `wrote`; false for an answer from an address the cited copy does not name, which is
   * admitted for the message that cites and never taught.
   */
  named: boolean;
}

/** A named reading outranks an unnamed one (only it teaches), then the newer writing wins. */
function outranks(ev: CorrespondentEvidence, held: CorrespondentEvidence | undefined): boolean {
  return !held || (ev.named && !held.named) || (ev.named === held.named && ev.sentAt > held.sentAt);
}

/**
 * A held row whose identity fact is no company claim, nor a hold for want of confirmation (mail
 * 0176): the gate's term, and the retro's. Unchecked (NULL, older than the column) passes: the act
 * checks its page first, the Screener reads the name.
 */
export function notAClaimSql(m: typeof messages): SQL {
  return sql`((${m.senderCheck} is null or ${m.senderCheck} <> 'impersonation') and ${m.unconfirmedHold} is not true)`;
}

/** Sent copies one `wrote` read may examine. The newest win, and they are what the answer needs. */
export const CORRESPONDENT_SCAN_ROWS = 1000;

/** Held senders whose representative's reference headers one `"held"` read may examine. */
export const CORRESPONDENT_HELD_ROWS = 500;
/** Ids per reply-arm statement: a page of senders binds this many at most, under every store's limit. */
const REPLY_ARM_IDS_PER_STATEMENT = 1_000;

/**
 * The evidence for each of `senders` (lower-cased keys), absent for a stranger. `references` are
 * the message ids each sender's own mail names, as `threadKeyOf` parses them; a cited copy answers
 * only for a sender its To or Cc names. `arms: "reply"` asks only the indexed reply arm — the
 * ingest's form, where the `wrote` arm is already carried by `contacts`, taught when the Sent copy
 * is ingested.
 */
export async function correspondentsAmong(db: Tx, args: {
  accountId: string;
  senders: readonly string[];
  /** Each sender's referenced ids, or `"held"`: read them off the mail the gate holds from them. */
  references?: ReadonlyMap<string, readonly string[]> | "held";
  arms?: "reply" | "all";
  relations?: AccountRelations;
}): Promise<Map<string, CorrespondentEvidence>> {
  const out = new Map<string, CorrespondentEvidence>();
  const senders = [...new Set(args.senders.map((s) => s.trim().toLowerCase()).filter(Boolean))];
  if (senders.length === 0) return out;
  const references = args.references === "held"
    ? await heldReferences(db, args.accountId, senders, args.relations)
    : args.references;

  const refsBySender = new Map<string, string[]>();
  for (const s of senders) {
    const refs = references?.get(s) ?? [];
    if (refs.length > 0) refsBySender.set(s, refs.slice(0, MAX_THREAD_CANDIDATES));
  }
  const allRefs = [...new Set([...refsBySender.values()].flat())];
  const replyOnly = (args.arms ?? "all") === "reply";
  if (replyOnly && allRefs.length === 0) return out;

  const keep = (sender: string, ev: CorrespondentEvidence): void => {
    if (outranks(ev, out.get(sender))) out.set(sender, ev);
  };

  if (allRefs.length > 0) {
    // Any letter the person wrote, whenever: an answer to it, from somebody it names, is no first contact.
    const copies = await ownLettersByHeader(db, args.accountId, allRefs);
    for (const [s, refs] of refsBySender) {
      for (const ref of refs) {
        // Named when the cited copy's To or Cc names this sender, exactly.
        const copy = copies.get(ref);
        if (!copy) continue;
        const named = copy.recipients.has(s);
        /* An answer from an address the copy does not name counts only for a copy written after the
           consent point: an older id sits in list archives and forwards years on, and the Sent review
           is that history's question. */
        if (!named && copy.historic) continue;
        keep(s, { sentAt: copy.sentAt, via: "replied", named });
      }
    }
  }
  if (replyOnly) return out;

  const scope = await ownWritingScope(db, args.accountId);
  if (scope === null) return out;

  // Seek one recipient key at a time before opening Sent copies. Older,
  // oversized addresses have no key and still need the original JSON check.
  const d = dialect(db);
  let candidates: SQL | undefined;
  if (d.name === "pg" && args.relations?.through === "views" && senders.every(s => s.length <= MAX_STORED_ADDRESS_CHARS)) {
    const wanted = d.jsonArrayElements(d.castJsonb(sql`${JSON.stringify(senders)}`), "wanted");
    candidates = pgOnly(sql`${messages.id} in (
      select copies.id from ${wanted.from} cross join lateral (
        select id from ${sql.raw(args.relations.messages)} m where m.account_id = ${args.accountId}
          and ${d.search.recipient({ accountId: args.accountId, address: wanted.text })}
        offset 0
      ) copies
    )`);
  }
  const asked = new Set(senders);
  for (const r of await sentCopiesAddressedTo(db, scope, senders, CORRESPONDENT_SCAN_ROWS, candidates)) {
    const at = sentAtOf(r);
    for (const a of [...addressesOf(r.to), ...addressesOf(r.cc)]) {
      if (asked.has(a)) keep(a, { sentAt: at, via: "wrote", named: true });
    }
  }
  return out;
}

/** Whether a post-consent Sent copy is addressed to this sender. */
export async function hasWrittenTo(db: Tx, accountId: string, address: string): Promise<boolean> {
  const scope = await ownWritingScope(db, accountId);
  return scope !== null && (await sentCopiesAddressedTo(db, scope, [address], 1)).length > 0;
}

function sentCopiesAddressedTo(
  db: Tx, { ownWriting, arrival }: OwnWritingScope, senders: readonly string[], limit: number, candidates?: SQL,
) {
  const d = dialect(db);
  const to = d.jsonArrayElements(messages.toAddresses, "co_to");
  const cc = d.jsonArrayElements(messages.ccAddresses, "co_cc");
  const wanted = sql`(${sql.join(senders.map((s) => sql`${s}`), sql`, `)})`;
  return db.select({
    to: messages.toAddresses, cc: messages.ccAddresses, arrivedAt: messages.arrivedAt,
    date: messages.date, createdAt: messages.createdAt,
  }).from(messages)
    .innerJoin(messageInstances, eq(messageInstances.messageId, messages.id))
    .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
    .leftJoin(accountSettings, eq(accountSettings.accountId, messages.accountId))
    .where(and(...ownWriting, candidates, sql`(
      exists (select 1 from ${to.from} where lower(${to.value}->>'address') in ${wanted})
      or exists (select 1 from ${cc.from} where lower(${cc.value}->>'address') in ${wanted})
    )`))
    .orderBy(desc(arrival))
    .limit(limit);
}

/**
 * WHICH OF THESE MESSAGES ANSWER THE ACCOUNT'S OWN WRITING, and the copies each cites — its own
 * In-Reply-To/References, bounded as the reply arm reads them, naming its post-consent Sent copies.
 * An answer from an address the cited copy does not name is a correspondent for the message that
 * cites and for no other, so the retro releases exactly these. Account-scoped; the ids are rows the
 * caller read.
 */
export async function messagesCitingOwnWriting(
  db: Tx, accountId: string, messageIds: readonly string[],
): Promise<Map<string, OwnSentCopy[]>> {
  const out = new Map<string, OwnSentCopy[]>();
  if (messageIds.length === 0) return out;
  const d = dialect(db);
  const refsById = new Map<string, string[]>();
  for (let at = 0; at < messageIds.length; at += REPLY_ARM_IDS_PER_STATEMENT) {
    const rows = await db.select({
      id: messages.id,
      // Aliased: the device store returns rows positionally and refuses two same-named columns.
      inReplyTo: sql<unknown>`${d.jsonGet(messageBodies.headers, "in-reply-to")}`.as("mc_in_reply_to"),
      references: sql<unknown>`${d.jsonGet(messageBodies.headers, "references")}`.as("mc_references"),
    }).from(messages)
      .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
      .where(and(eq(messages.accountId, accountId), inArray(messages.id, messageIds.slice(at, at + REPLY_ARM_IDS_PER_STATEMENT))));
    for (const r of rows) {
      const ids = boundedReferenceIds(null, parseMessageIds(headerLines(r.inReplyTo)), parseMessageIds(headerLines(r.references)));
      if (ids.length > 0) refsById.set(r.id, ids);
    }
  }
  const copies = await ownSentCopies(db, accountId, [...new Set([...refsById.values()].flat())]);
  for (const [id, ids] of refsById) {
    const cited = ids.flatMap((ref) => copies.get(ref) ?? []);
    if (cited.length > 0) out.set(id, cited);
  }
  return out;
}

/** Held messages per sender one {@link sendersAnsweringOwnWriting} read examines, the newest first. */
export const ANSWERING_HELD_PER_SENDER = 20;

/**
 * THE EVIDENCE FOR EACH OF THESE SENDERS WITH ANY HELD MESSAGE ANSWERING THE ACCOUNT'S OWN WRITING,
 * not only the newest one the Screener shows: an answer held before its copy synced, then buried
 * under a newer mail citing nothing, keeps the act off the sender and is the retro's to release. A
 * row that FAILED authentication is no answer, nor one that carries a company claim unless `claims`
 * asks: a path whose answer only keeps a letter where the person decides (the impersonation filing)
 * counts a claim that cites the account's own mail. One read per page, each sender's newest held
 * messages to a bound of their own, so one address's flood buries no other.
 */
export async function sendersAnsweringOwnWriting(
  db: Tx, accountId: string, senders: readonly string[], opts: { claims?: boolean; relations?: AccountRelations } = {},
): Promise<Map<string, CorrespondentEvidence>> {
  const out = new Map<string, CorrespondentEvidence>();
  const wanted = [...new Set(senders.map((s) => s.trim().toLowerCase()).filter(Boolean))];
  if (wanted.length === 0) return out;
  const d = dialect(db);
  const sender = sql`lower(${messages.fromAddress})`;
  const ranked = db.select({
    id: messages.id, from: messages.fromAddress,
    rank: sql<number>`row_number() over (
      partition by ${sender} order by ${heldSortKey(d, { date: sql`${messages.date}`, arrivedAt: sql`${messages.createdAt}` })} desc, ${messages.id} desc
    )`.as("an_rank"),
  }).from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(and(
      eq(messages.accountId, accountId),
      eq(folderState.desiredFolder, "ohmail/Screener"),
      isNull(messages.deletedAt),
      notFailedAuthSql(messages),
      opts.claims === true ? undefined : notAClaimSql(messages),
      heldSenderWhere(accountId, wanted, opts.relations),
    ))
    .as("an_held");
  const rows = await db.select({ id: ranked.id, from: ranked.from }).from(ranked)
    .where(lte(ranked.rank, ANSWERING_HELD_PER_SENDER));
  const citing = await messagesCitingOwnWriting(db, accountId, rows.map((r) => r.id));
  for (const r of rows) {
    const address = r.from.trim().toLowerCase();
    for (const copy of citing.get(r.id) ?? []) {
      const ev: CorrespondentEvidence = { sentAt: copy.sentAt, via: "replied", named: copy.recipients.has(address) };
      if (outranks(ev, out.get(address))) out.set(address, ev);
    }
  }
  return out;
}

/**
 * WHO OF THESE ADDRESSES IS KNOWN THROUGH AN AUTOMATIC ANSWER ALONE. Until such answers stopped
 * teaching, a No to a stranger's invitation made the stranger a contact like any letter did, and the
 * contact does not say why it was made. The store still does: a letter in a Sent folder names them,
 * every such letter is an automatic one ({@link writtenByHandSql}), and no letter of theirs was placed
 * in the Ohbox by hand. An address no Sent letter names is not answered: it is known some other way.
 */
export async function knownByAnswerAlone(db: Tx, accountId: string, addresses: readonly string[]): Promise<Set<string>> {
  const asked = new Set(addresses.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const inSent = asked.size === 0 ? null : await inOwnSentSql(db, accountId);
  if (inSent === null) return new Set();
  const d = dialect(db);
  const wanted = sql`(${sql.join([...asked].map((a) => sql`${a}`), sql`, `)})`;
  const names = (column: typeof messages.toAddresses | typeof messages.ccAddresses, alias: string): SQL => {
    const e = d.jsonArrayElements(column, alias);
    return sql`exists (select 1 from ${e.from} where lower(${e.value}->>'address') in ${wanted})`;
  };
  const sentTo = async (byHand: boolean): Promise<Set<string>> => {
    const hand = writtenByHandSql(d);
    // One CASE, as in {@link ownWritingScope}: a letter's headers are read only once it names one of them.
    const rows = await db.select({ to: messages.toAddresses, cc: messages.ccAddresses }).from(messages).where(and(
      eq(messages.accountId, accountId), inSent,
      sql`(case when ${names(messages.toAddresses, "ka_to")} or ${names(messages.ccAddresses, "ka_cc")}
        then ${byHand ? hand : sql`not ${hand}`} else false end)`,
    ));
    return new Set(rows.flatMap((r) => [...addressesOf(r.to), ...addressesOf(r.cc)]).filter((a) => asked.has(a)));
  };
  const out = await sentTo(false);
  if (out.size === 0) return out;
  for (const a of await sentTo(true)) out.delete(a);
  if (out.size === 0) return out;
  const sender = sql<string>`lower(${messages.fromAddress})`;
  const placed = await db.selectDistinct({ sender }).from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(and(eq(messages.accountId, accountId), inArray(sender, [...out]),
      eq(folderState.desiredFolder, OHBOX), isNotNull(folderState.decidedAt)));
  for (const p of placed) out.delete(p.sender);
  return out;
}

/** An address at one of these mail hosts, or at a subdomain of one. */
export function atHostsSql(d: ReturnType<typeof dialect>, address: SQL, hosts: readonly string[]): SQL {
  const host = d.domainOf(address);
  return sql`(${sql.join(hosts.map((h) => sql`(${host} = ${h} or ${host} like ${`%.${h}`})`), sql` or `)})`;
}

/**
 * EVERYONE THIS ACCOUNT EVER WROTE TO AT THESE MAIL HOSTS, by its own Sent copies, whenever they were
 * written: asked only to keep a letter from being filed, so the consent point, which guards what is let
 * in, is not read.
 */
export async function writtenToAtHosts(db: Tx, accountId: string, hosts: readonly string[]): Promise<Set<string>> {
  const inSent = hosts.length === 0 ? null : await inOwnSentSql(db, accountId);
  if (inSent === null) return new Set();
  const d = dialect(db);
  const to = d.jsonArrayElements(messages.toAddresses, "wh_to");
  const cc = d.jsonArrayElements(messages.ccAddresses, "wh_cc");
  const rows = await db.select({ to: messages.toAddresses, cc: messages.ccAddresses }).from(messages).where(and(
    eq(messages.accountId, accountId), inSent,
    sql`(exists (select 1 from ${to.from} where ${atHostsSql(d, sql`${to.value}->>'address'`, hosts)})
      or exists (select 1 from ${cc.from} where ${atHostsSql(d, sql`${cc.value}->>'address'`, hosts)}))`,
  ));
  return new Set(rows.flatMap((r) => [...addressesOf(r.to), ...addressesOf(r.cc)]));
}

/** One of the account's own Sent copies, by its Message-ID — see {@link ownSentCopies}. */
export interface OwnSentCopy {
  /** The newest copy's arrival, else its date. */
  sentAt: Date;
  /** Everybody a copy under this id was written to — To and Cc, lower-cased, never empty strings. */
  recipients: ReadonlySet<string>;
}

/**
 * THE ACCOUNT'S OWN SENT COPIES AMONG `ids` (bracket-free, as `threadKeyOf` parses them), keyed by
 * Message-ID: the reply arm's question and the bounce arm's (`RepoPort.citesOwnWriting`), over the
 * one own-writing scope. Copies sharing an id answer once, their recipients unioned, the newest
 * arrival kept. A recipient list stored empty names nobody: what a copy's headers say is not read.
 */
export async function ownSentCopies(
  db: Tx, accountId: string, ids: readonly string[],
  /** `automatic`: a calendar's answer counts too. A delivery report about one is still about the person's own letter. */
  opts: { automatic?: boolean } = {},
): Promise<Map<string, OwnSentCopy>> {
  if (ids.length === 0) return new Map();
  const scope = await ownWritingScope(db, accountId, opts);
  return scope === null ? new Map() : sentCopiesIn(db, scope, ids);
}

async function sentCopiesIn(
  db: Tx, scope: OwnWritingScope, ids: readonly string[],
): Promise<Map<string, OwnSentCopy>> {
  const out = new Map<string, { sentAt: Date; recipients: Set<string> }>();
  const unique = [...new Set(ids)];
  for (let at = 0; at < unique.length; at += REPLY_ARM_IDS_PER_STATEMENT) {
    const rows = await db.select({
      header: messages.messageIdHeader, to: messages.toAddresses, cc: messages.ccAddresses,
      arrivedAt: messages.arrivedAt, date: messages.date, createdAt: messages.createdAt,
    }).from(messages)
      .innerJoin(messageInstances, eq(messageInstances.messageId, messages.id))
      .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
      .leftJoin(accountSettings, eq(accountSettings.accountId, messages.accountId))
      .where(and(inArray(messages.messageIdHeader, unique.slice(at, at + REPLY_ARM_IDS_PER_STATEMENT)), ...scope.ownWriting));
    for (const r of rows) {
      if (!r.header) continue;
      const sent = sentAtOf(r);
      const copy = out.get(r.header) ?? { sentAt: sent, recipients: new Set<string>() };
      if (sent > copy.sentAt) copy.sentAt = sent;
      for (const a of [...addressesOf(r.to), ...addressesOf(r.cc)]) copy.recipients.add(a);
      out.set(r.header, copy);
    }
  }
  return out;
}

/**
 * Everyone this account wrote to since its consent point, with when it last did — the `wrote`
 * arm with no sender asked about, for the retro that teaches `contacts` what Sent copies ingested
 * before the ingest taught them already say. The newest {@link CORRESPONDENT_SCAN_ROWS} copies.
 */
export async function recipientsOfOwnWriting(db: Tx, accountId: string): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  const scope = await ownWritingScope(db, accountId);
  if (scope === null) return out;
  const rows = await db.select({
    to: messages.toAddresses, cc: messages.ccAddresses, arrivedAt: messages.arrivedAt,
    date: messages.date, createdAt: messages.createdAt,
  }).from(messages)
    .innerJoin(messageInstances, eq(messageInstances.messageId, messages.id))
    .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
    .leftJoin(accountSettings, eq(accountSettings.accountId, messages.accountId))
    .where(and(...scope.ownWriting))
    .orderBy(desc(scope.arrival))
    .limit(CORRESPONDENT_SCAN_ROWS);
  for (const r of rows) {
    const at = sentAtOf(r);
    for (const a of [...addressesOf(r.to), ...addressesOf(r.cc)]) {
      const held = out.get(a);
      if (!held || at > held) out.set(a, at);
    }
  }
  return out;
}

/**
 * IS `folder` THE MAILBOX'S SENT FOLDER — a Sent-shaped path, or the one the attach wrote down
 * (`mailboxes.sent_folder`, mail 0132): a server's own name for Sent. One spelling for the
 * own-writing scope below and the own-sent twin's lookup (`DrizzleRepo.findByMessageIdHeader`).
 */
export function inSentFolderSql(folder: SQLWrapper, sentFolder: SQLWrapper): SQL {
  return or(inArray(sql`lower(${folder})`, [...SENT_SHAPED_PATHS]), eq(folder, sentFolder))!;
}

/**
 * A sent reply imported before its parent may have anchored a separate thread on
 * that parent's id. Only the opening letter of each candidate thread is supplied.
 * Require the Sent locator, a direct citation of the anchor and a unique live
 * parent whose author the person actually addressed.
 */
export async function sentReplyParents(
  db: Tx, accountId: string, openings: readonly string[],
): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  if (!openings.length) return links;
  const d = dialect(db);
  const sent = await db.select({
    thread: threads.id, anchor: threads.rootMessageIdHeader, own: messages.messageIdHeader,
    to: messages.toAddresses, cc: messages.ccAddresses,
    inReplyTo: d.jsonGet(messageBodies.headers, "in-reply-to"),
  }).from(messages)
    .innerJoin(threads, and(eq(threads.id, messages.threadId), eq(threads.accountId, accountId)))
    .innerJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, accountId)))
    .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
    .where(and(
      eq(messages.accountId, accountId), inArray(messages.id, [...openings]), isNull(messages.deletedAt),
      isNull(mailboxes.erasedAt), sql`upper(${messages.nativeLocator}->>'folder') <> 'INBOX'`,
      inSentFolderSql(sql`${messages.nativeLocator}->>'folder'`, mailboxes.sentFolder),
    ));
  const replies = new Map<string, { thread: string; recipients: string[] }>();
  for (const r of sent) {
    if (!r.anchor || r.own === r.anchor || parseMessageIds(headerLines(r.inReplyTo))[0] !== r.anchor) continue;
    replies.set(r.anchor, { thread: r.thread, recipients: [...addressesOf(r.to), ...addressesOf(r.cc)] });
  }
  if (!replies.size) return links;
  const parents = await db.select({
    header: messages.messageIdHeader, thread: messages.threadId, from: messages.fromAddress,
    trusted: notFailedAuthSql(messages),
  }).from(messages).where(and(
    eq(messages.accountId, accountId), inArray(messages.messageIdHeader, [...replies.keys()]), isNull(messages.deletedAt),
  )).limit(replies.size + 1);
  if (parents.length > replies.size) return links;
  for (const p of parents) {
    const reply = p.header && replies.get(p.header);
    if (!reply || !p.thread || p.thread === reply.thread || !p.trusted) continue;
    if (parents.some((other) => other !== p && other.header === p.header)) continue;
    if (reply.recipients.includes(p.from.trim().toLowerCase())) links.set(reply.thread, p.thread);
  }
  return links;
}

interface OwnWritingScope { ownWriting: SQL[]; arrival: SQL }

/**
 * NOBODY'S FORM: not one of our automatic replies, and not a calendar's answer or a report
 * (`automaticAnswerWhere`), over `messages`. The one meaning of "the person wrote it" for every reader
 * that makes somebody known by it.
 */
function writtenByHandSql(d: ReturnType<typeof dialect>, opts: { automatic?: boolean } = {}): SQL {
  const row = { id: messages.id as unknown as SQL, accountId: messages.accountId as unknown as SQL };
  const away = sql`not ${autoReplyByUsWhere(d, {
    ...row, fromAddress: messages.fromAddress as unknown as SQL, messageIdHeader: messages.messageIdHeader as unknown as SQL,
  })}`;
  return opts.automatic === true ? away : sql`(${away} and not ${automaticAnswerWhere(d, row)})`;
}

/**
 * THE ACCOUNT'S OWN WRITING, as predicates over `messages ⋈ message_instances ⋈ mailboxes ⟕
 * account_settings`: an instance in a Sent folder ({@link inSentFolderSql}), arrived after the
 * consent point, written by hand ({@link writtenByHandSql}). `null` when no mailbox holds a Sent
 * folder. The folders are read first and spelled exactly, so the instance read is the unique index.
 */
async function ownWritingScope(db: Tx, accountId: string, opts: { automatic?: boolean } = {}): Promise<OwnWritingScope | null> {
  const d = dialect(db);
  const sentFolders = await db.select({ mailboxId: mailboxFolders.mailboxId, folder: mailboxFolders.folder })
    .from(mailboxFolders)
    .innerJoin(mailboxes, eq(mailboxes.id, mailboxFolders.mailboxId))
    .where(and(eq(mailboxes.accountId, accountId), inSentFolderSql(mailboxFolders.folder, mailboxes.sentFolder)));
  if (sentFolders.length === 0) return null;
  const inSent = or(...sentFolders.map((f) => and(
    eq(messageInstances.mailboxId, f.mailboxId), eq(messageInstances.folder, f.folder),
  )))!;
  const arrival = sql`coalesce(${messages.arrivedAt}, ${messages.date}, ${messages.createdAt})`;
  const afterConsent = sql`${arrival} > ${d.greatest(mailboxes.createdAt,
    sql`coalesce(${accountSettings.seedConfirmedAt}, ${mailboxes.createdAt})`)}`;
  const byHand = writtenByHandSql(d, opts);
  return {
    arrival,
    ownWriting: [
      eq(messages.accountId, accountId),
      inSent,
      /* ONE CASE, NOT TWO CONJUNCTS. As two, the planner ran the automatic-reply test (a mailbox
         subquery and three header reads per row) at the messages scan, for every Sent copy the
         account ever stored, before the join that brings the consent point: a large Sent folder
         made `GET /screener` pass its statement ceiling (57014). The CASE names the mailbox and the
         settings, so it runs after them, the cheap date first. */
      sql`(case when ${afterConsent} then ${byHand} else false end)`,
    ],
  };
}

const sentAtOf = (r: { arrivedAt: Date | null; date: Date | null; createdAt: Date }): Date =>
  r.arrivedAt ?? r.date ?? r.createdAt;

/**
 * A LETTER THE PERSON WROTE, WHENEVER IT WAS WRITTEN, as predicates over `messages ⋈ mailboxes ⟕
 * account_settings`: an instance in a Sent folder of one of the account's mailboxes ({@link
 * inSentFolderSql}) — the server's locator, which no stranger writes; never a `From` header, which
 * anybody can forge with a pass a shared sender's SPF lends them — and written by hand ({@link
 * writtenByHandSql}). Whether the person took part in a conversation does not wait for the consent
 * point; it rides as `afterConsent` for the readers that weigh it ({@link ownWritingScope} keeps it as a filter
 * for what is learned silently). Asked by id or by Message-ID, never as a scan. `null` with no Sent folder.
 */
interface OwnLetterScope { where: SQL[]; afterConsent: SQL }

/** An instance of this row in a Sent folder of one of the account's mailboxes; null when none holds one. */
async function inOwnSentSql(db: Tx, accountId: string): Promise<SQL | null> {
  const sentFolders = await db.select({ mailboxId: mailboxFolders.mailboxId, folder: mailboxFolders.folder })
    .from(mailboxFolders)
    .innerJoin(mailboxes, eq(mailboxes.id, mailboxFolders.mailboxId))
    .where(and(eq(mailboxes.accountId, accountId), inSentFolderSql(mailboxFolders.folder, mailboxes.sentFolder)));
  if (sentFolders.length === 0) return null;
  return sql`exists (
    select 1 from ${messageInstances}
     where ${messageInstances.messageId} = ${messages.id}
       and (${or(...sentFolders.map((f) => and(eq(messageInstances.mailboxId, f.mailboxId), eq(messageInstances.folder, f.folder))))})
  )`;
}

async function ownLetterScope(db: Tx, accountId: string): Promise<OwnLetterScope | null> {
  const d = dialect(db);
  const inSent = await inOwnSentSql(db, accountId);
  if (inSent === null) return null;
  const arrival = sql`coalesce(${messages.arrivedAt}, ${messages.date}, ${messages.createdAt})`;
  return {
    where: [
      eq(messages.accountId, accountId),
      inSent,
      writtenByHandSql(d),
    ],
    afterConsent: sql`${arrival} > ${d.greatest(mailboxes.createdAt,
      sql`coalesce(${accountSettings.seedConfirmedAt}, ${mailboxes.createdAt})`)}`,
  };
}

/**
 * THE LETTERS THE PERSON WROTE AMONG `ids` (bracket-free Message-IDs), whenever written ({@link
 * ownLetterScope}), keyed by Message-ID as {@link ownSentCopies} keys them: copies sharing an id answer
 * once, their recipients unioned, the newest kept, `historic` while every copy predates the consent point.
 */
async function ownLettersByHeader(
  db: Tx, accountId: string, ids: readonly string[],
): Promise<Map<string, OwnSentCopy & { historic: boolean }>> {
  const out = new Map<string, { sentAt: Date; recipients: Set<string>; historic: boolean }>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const scope = await ownLetterScope(db, accountId);
  if (scope === null) return out;
  for (let at = 0; at < unique.length; at += REPLY_ARM_IDS_PER_STATEMENT) {
    const rows = await db.select({
      header: messages.messageIdHeader, to: messages.toAddresses, cc: messages.ccAddresses,
      arrivedAt: messages.arrivedAt, date: messages.date, createdAt: messages.createdAt,
      consented: sql<number>`case when ${scope.afterConsent} then 1 else 0 end`.as("ol_consented"),
    }).from(messages)
      .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
      .leftJoin(accountSettings, eq(accountSettings.accountId, messages.accountId))
      .where(and(inArray(messages.messageIdHeader, unique.slice(at, at + REPLY_ARM_IDS_PER_STATEMENT)), ...scope.where));
    for (const r of rows) {
      if (!r.header) continue;
      const sent = sentAtOf(r);
      const copy = out.get(r.header) ?? { sentAt: sent, recipients: new Set<string>(), historic: true };
      if (sent > copy.sentAt) copy.sentAt = sent;
      if (Number(r.consented) === 1) copy.historic = false;
      for (const a of [...addressesOf(r.to), ...addressesOf(r.cc)]) copy.recipients.add(a);
      out.set(r.header, copy);
    }
  }
  return out;
}

/**
 * WHOM THE PERSON WROTE TO IN EACH OF THESE CONVERSATIONS: the To and Cc of every live letter they wrote
 * on it ({@link ownLetterScope}, whenever), by thread. The known-sender backfill's reading of a
 * conversation the person took part in; the caller bounds the threads.
 */
export async function ownWritingOnThreads(
  db: Tx, accountId: string, threadIds: readonly string[],
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const ids = [...new Set(threadIds)];
  if (ids.length === 0) return out;
  const scope = await ownLetterScope(db, accountId);
  if (scope === null) return out;
  for (let at = 0; at < ids.length; at += REPLY_ARM_IDS_PER_STATEMENT) {
    const rows = await db.select({ threadId: messages.threadId, to: messages.toAddresses, cc: messages.ccAddresses })
      .from(messages)
      .where(and(inArray(messages.threadId, ids.slice(at, at + REPLY_ARM_IDS_PER_STATEMENT)), isNull(messages.deletedAt), ...scope.where));
    for (const r of rows) {
      if (!r.threadId) continue;
      const named = out.get(r.threadId) ?? new Set<string>();
      for (const a of [...addressesOf(r.to), ...addressesOf(r.cc)]) named.add(a);
      out.set(r.threadId, named);
    }
  }
  return out;
}

/**
 * The letters among these stored rows the person wrote ({@link ownLetterScope}), each with when, and
 * whether after its mailbox's consent point.
 */
async function ownLettersAmong(
  db: Tx, accountId: string, messageIds: readonly string[],
): Promise<Map<string, { at: Date; consented: boolean }>> {
  const out = new Map<string, { at: Date; consented: boolean }>();
  const ids = [...new Set(messageIds)];
  if (ids.length === 0) return out;
  const scope = await ownLetterScope(db, accountId);
  if (scope === null) return out;
  for (let at = 0; at < ids.length; at += REPLY_ARM_IDS_PER_STATEMENT) {
    const rows = await db.select({
      id: messages.id, arrivedAt: messages.arrivedAt, date: messages.date, createdAt: messages.createdAt,
      consented: sql<number>`case when ${scope.afterConsent} then 1 else 0 end`.as("oa_consented"),
    }).from(messages)
      .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
      .leftJoin(accountSettings, eq(accountSettings.accountId, messages.accountId))
      .where(and(inArray(messages.id, ids.slice(at, at + REPLY_ARM_IDS_PER_STATEMENT)), ...scope.where));
    for (const r of rows) out.set(r.id, { at: sentAtOf(r), consented: Number(r.consented) === 1 });
  }
  return out;
}

/**
 * The message ids each sender's representative held message — the newest the Screener shows and
 * prices, never one that FAILED authentication or carries a company claim — names in
 * In-Reply-To/References: the reply arm's question for a pass with no arriving message in hand. One
 * row per sender, never a whole bag.
 */
async function heldReferences(
  db: Tx, accountId: string, senders: readonly string[], relations?: AccountRelations,
): Promise<Map<string, string[]>> {
  const d = dialect(db);
  const sender = sql`lower(${messages.fromAddress})`;
  const reps = db.select({
    from: messages.fromAddress,
    // Aliased: the device store returns rows positionally and refuses two same-named columns.
    inReplyTo: sql<unknown>`${d.jsonGet(messageBodies.headers, "in-reply-to")}`.as("co_in_reply_to"),
    references: sql<unknown>`${d.jsonGet(messageBodies.headers, "references")}`.as("co_references"),
    rank: sql<number>`row_number() over (
      partition by ${sender} order by ${heldSortKey(d, { date: sql`${messages.date}`, arrivedAt: sql`${messages.createdAt}` })} desc, ${messages.id} desc
    )`.as("rank"),
  }).from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
    .where(and(
      eq(messages.accountId, accountId),
      eq(folderState.desiredFolder, "ohmail/Screener"),
      heldSenderWhere(accountId, [...senders], relations),
      notFailedAuthSql(messages),
      notAClaimSql(messages),
    ))
    .as("co_reps");
  const rows = await db.select({ from: reps.from, inReplyTo: reps.inReplyTo, references: reps.references })
    .from(reps).where(eq(reps.rank, 1)).limit(CORRESPONDENT_HELD_ROWS);
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const key = r.from.trim().toLowerCase();
    const ids = boundedReferenceIds(null, parseMessageIds(headerLines(r.inReplyTo)), parseMessageIds(headerLines(r.references)));
    if (ids.length > 0) out.set(key, [...(out.get(key) ?? []), ...ids].slice(0, MAX_THREAD_CANDIDATES));
  }
  return out;
}

/** A stored header's values — a JSON array on the server, JSON text on the device store. */
export function headerLines(value: unknown): string[] {
  const v = typeof value === "string" ? safeJson(value) : value;
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * The lower-cased addresses of one stored `EmailAddress[]` column, whatever store decoded it. A
 * group's empty address (`undisclosed-recipients:;`) names nobody, so it is dropped.
 */
export function addressesOf(value: unknown): string[] {
  const list = typeof value === "string" ? safeJson(value) : value;
  if (!Array.isArray(list)) return [];
  return list
    .map((e) => (e && typeof e === "object" ? (e as { address?: unknown }).address : undefined))
    .filter((a): a is string => typeof a === "string")
    .map((a) => a.trim().toLowerCase())
    .filter((a) => a !== "");
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}

/**
 * A REPLY IN A CONVERSATION THE PERSON ACCEPTED (owner, 7 Dec 2026): "if someone replies to a message
 * that I accepted into my ohbox, they are allowed to enter my ohbox automatically". The one predicate
 * the gate's thread arm, the thread-admission pass, the auto-act guard and the Screener's advice all
 * read, so the gate, the retro and the Screener never disagree about who it admits.
 *
 * A Message-ID is chosen by its sender and travels with every forward and archive, and To and Cc are
 * the sender's own words. A standing sender admission requires all of the following:
 *  - the conversation is the one filing gives the reply: the nearest letter of THIS ACCOUNT its
 *    references name, as `findThreadParent` resolves it, and that letter's thread;
 *  - one of the reply's references names an ACCEPTED letter of that conversation: the person's own
 *    writing (a letter they wrote, whenever: `ownLetterScope`), or a letter in the Ohbox, authenticated by its
 *    provider (`auth_verdict = 'pass'`), that the person kept there (`decided_at`) or whose sender they
 *    screened in themselves (never a rule this arm wrote that nobody changed). A letter merely sitting
 *    in INBOX, held, in Junk or quarantined is none;
 *  - the newcomer is NAMED in To or Cc of an accepted letter of that conversation that somebody else
 *    wrote: the person, or a participant the person accepted, and never the newcomer's own claims;
 *  - the WHOLE conversation is read, to a bound past which it is refused rather than sampled: no letter
 *    of it is list or bulk mail, and no address on it is a list's.
 * The caller's own refusals (an authentication short of a provider's aligned pass, an identity claim, an
 * unconfirmed hold, a delivery report, list, bulk or automatic mail on the reply itself, a rule of any
 * kind about the sender, Junk) stand in front of this read.
 */
export interface ThreadAdmissionEvidence {
  /** The accepted conversation the reply joins: the thread filing gives it. */
  threadId: string;
  /** The accepted letter of that conversation the reply's references name. */
  citedMessageId: string;
  /** How the conversation came to be accepted, the strongest reading first. */
  via: "wrote" | "screened_in" | "kept";
  /** Only a newcomer named by an accepted participant can get a standing rule. */
  corroboration: "named" | "continuation";
  namedBy: string | null;
  /** A verified Outlook parent for filing when the ordinary header chain was missing. */
  recoveredParent?: string;
}

/** One letter asking: its author and the ids it references. */
export interface ThreadReplyQuestion {
  /** The newcomer, lower-cased. */
  author: string;
  /** Bracket-free message ids, nearest first, as `threadKeyOf` parses them. */
  references: readonly string[];
  /** Only the incoming letter can ask for a conversation-only placement. */
  reply?: NormalizedMessage;
  /** A stored letter asking about itself: never its own evidence. */
  messageId?: string;
}

/** Letters one conversation may hold and still be read whole; past it the conversation admits nobody. */
export const THREAD_ADMISSION_LETTERS = 500;
/** Conversations one call reads; questions past it are answered with nothing. */
export const THREAD_ADMISSION_THREADS = 50;
/** A held sender's newest conversations {@link sendersInConversationsTakenPart} reads, at most. */
const CONVERSATIONS_PER_HELD_SENDER = 3;
/** Ids per statement: under every store's bind limit. */
const IDS_PER_STATEMENT = 500;
/** Stored copies one statement of cited ids may name; past it the question is refused, never sampled. */
const PARENT_COPIES = 2 * THREAD_ADMISSION_LETTERS;

const OHBOX = "INBOX";

interface ThreadLetter {
  id: string;
  header: string | null;
  from: string;
  named: Set<string>;
  delivered: boolean;
  consent: ThreadAdmissionEvidence["via"] | null;
  /** When the person wrote it, for a letter of theirs (`consent` `wrote`); null otherwise. */
  wroteAt: Date | null;
  /**
   * Consent a continuation may rest on: a letter kept or screened in, or one the person wrote after its
   * mailbox's consent point. An older letter of theirs carries only what names its recipients: its id
   * sits in forwards and list archives, and its recipients are no tie for somebody it never named.
   */
  continues: boolean;
  via: ThreadAdmissionEvidence["via"] | null;
}

/** Outlook appends a five-byte response level to the original 22-byte index. */
function outlookIndex(headers: Record<string, string[]>): Buffer | null {
  const values = headers["thread-index"];
  if (values?.length !== 1 || typeof values[0] !== "string" || values[0].length > 2048) return null;
  const value = values[0].replace(/\s/g, "");
  const bytes = Buffer.from(value, "base64");
  return bytes.length >= 22 && (bytes.length - 22) % 5 === 0 && bytes[0] === 1
    && bytes.toString("base64") === value ? bytes : null;
}

function quotedOriginal(text: string, subject: string) {
  const lines = text.slice(0, 32768).split("\n").map(line => line.replace(/^[>\s]+/, "").trimEnd());
  for (let i = 0; i < lines.length; i++) {
    const from = /^(?:from|von):\s*(.+)$/i.exec(lines[i]!);
    if (!from) continue;
    const block = lines.slice(i + 1, i + 9);
    const at = block.findIndex(line => /^(?:subject|betreff):/i.test(line));
    if (at < 0 || !block.slice(0, at).some(line => /^(?:to|an):/i.test(line))) continue;
    if (baseSubject(block[at]!.slice(block[at]!.indexOf(":") + 1)) !== subject) continue;
    const address = /<([^<>]+)>/.exec(from[1]!)?.[1] ?? from[1]!;
    return { from: address.trim().toLowerCase(), words: lines.slice(i + at + 2).join(" ").trim().replace(/\s+/g, " ") };
  }
  return null;
}

/** Only on a missing header chain. The subject bounds the search, never the decision. */
async function outlookParent(db: Tx, accountId: string, reply: NormalizedMessage, self?: string) {
  const subject = baseSubject(reply.subject);
  if (!subject || subject === reply.subject.trim()) return null;
  const index = outlookIndex(reply.headers);
  const quote = quotedOriginal(reply.textBody, subject);
  if ((!index || index.length === 22) && !quote) return null;
  const candidates = await db.select({ id: threads.id }).from(threads).where(and(
    eq(threads.accountId, accountId), eq(threads.subject, subject),
    dialect(db).name === "pg" ? pgOnly(sql`left(${threads.subject}, 64) = left(${subject}, 64)
      and md5(${threads.subject}) = md5(${subject})`) : undefined,
  )).limit(9);
  if (!candidates.length || candidates.length > 8) return null;
  const rows = await db.select({
    id: messages.id, threadId: messages.threadId, header: messages.messageIdHeader,
    from: messages.fromAddress, headers: messageBodies.headers,
    words: quote ? sql<string | null>`substr(${messageBodies.text}, 1, 512)` : sql<null>`null`,
  }).from(messages).innerJoin(messageBodies, eq(messageBodies.messageId, messages.id)).where(and(
    eq(messages.accountId, accountId), inArray(messages.threadId, candidates.map(t => t.id)),
    isNull(messages.deletedAt), eq(messages.authVerdict, "pass"),
  )).limit(THREAD_ADMISSION_LETTERS + 1);
  if (rows.length > THREAD_ADMISSION_LETTERS) return null;
  let hit = null;
  let depth = -1;
  for (const row of rows) {
    if (!row.header || row.header === reply.canonical.messageIdHeader || row.id === self || !row.threadId) continue;
    const parent = index && outlookIndex(headerMapOf(row.headers));
    const child = index && parent && index.length > parent.length && index.subarray(0, parent.length).equals(parent);
    const words = row.words?.trim().replace(/\s+/g, " ") ?? "";
    const quoted = quote && quote.from === row.from.toLowerCase() && words.length >= 40 && quote.words.startsWith(words);
    if (!child && !quoted) continue;
    if (hit && hit.threadId !== row.threadId) return null;
    const rank = child ? parent.length : 0;
    if (rank > depth) {
      hit = { id: row.id, threadId: row.threadId, header: row.header };
      depth = rank;
    }
  }
  return hit;
}

/** A group reference is portable. If the newcomer was never named, look for a continuing
 * recipient or a company colleague, never just a claim about the original author. */
function continuesExchange(reply: NormalizedMessage, own: ReadonlySet<string>, cited: ThreadLetter): boolean {
  const recipients = new Set([...reply.to, ...reply.cc].map(r => r.address.toLowerCase()));
  if (![...own].some(a => recipients.has(a))) return false;
  const others = [...cited.named].filter(a => !own.has(a));
  const company = customMailDomain(reply.from.address);
  return (others.length === 0 && cited.named.size > 0) || others.some(a => recipients.has(a))
    || (company !== "" && [...own, cited.from].some(a => customMailDomain(a) === company));
}

/**
 * The evidence for each question, by its index; absent where the conversation is not accepted, is read
 * past its bound, or the reply lacks corroboration. Reads only; account-scoped.
 */
export async function acceptedConversations(
  db: Tx, accountId: string, questions: readonly ThreadReplyQuestion[],
): Promise<Map<number, ThreadAdmissionEvidence>> {
  const out = new Map<number, ThreadAdmissionEvidence>();
  const asked = questions.map((q) => ({
    ...q, author: q.author.trim().toLowerCase(), references: q.references.slice(0, MAX_THREAD_CANDIDATES),
  }));
  const allRefs = [...new Set(asked.flatMap((q) => q.references))];
  if (allRefs.length === 0 && !asked.some(q => q.reply)) return out;

  // THE PARENT, as `findThreadParent` resolves it for filing: every row of this account under a named
  // id, a threaded copy over an unthreaded one, the first id in reference order that names any.
  const byHeader = new Map<string, { id: string; threadId: string | null }>();
  for (let at = 0; at < allRefs.length; at += IDS_PER_STATEMENT) {
    // Bounded: past the bound the ids name more copies than any conversation holds, and nobody is admitted.
    const rows = await db.select({ id: messages.id, header: messages.messageIdHeader, threadId: messages.threadId })
      .from(messages)
      .where(and(eq(messages.accountId, accountId), inArray(messages.messageIdHeader, allRefs.slice(at, at + IDS_PER_STATEMENT))))
      .limit(PARENT_COPIES + 1);
    if (rows.length > PARENT_COPIES) {
      // The bound belongs to each question. One crowded reference cannot hide another reply.
      if (questions.length === 1 || questions.length > THREAD_ADMISSION_THREADS) return out;
      const middle = Math.floor(questions.length / 2);
      const first = await acceptedConversations(db, accountId, questions.slice(0, middle));
      const rest = await acceptedConversations(db, accountId, questions.slice(middle));
      return new Map([...first, ...[...rest].map(([i, evidence]) => [i + middle, evidence] as const)]);
    }
    for (const r of rows) {
      if (!r.header) continue;
      const prev = byHeader.get(r.header);
      if (!prev || (prev.threadId === null && r.threadId !== null)) byHeader.set(r.header, { id: r.id, threadId: r.threadId ?? null });
    }
  }
  const threadOf = asked.map((q) => {
    for (const ref of q.references) {
      const hit = byHeader.get(ref);
      if (hit && hit.id !== q.messageId) return hit.threadId;
    }
    return null;
  });
  const recovered = new Map<number, string>();
  for (const [i, q] of asked.entries()) {
    if (!q.reply || q.references.some(ref => byHeader.has(ref))) continue;
    const parent = await outlookParent(db, accountId, q.reply, q.messageId);
    if (!parent) continue;
    threadOf[i] = parent.threadId;
    recovered.set(i, parent.id);
    q.references = [parent.header];
  }
  const threadIds = [...new Set(threadOf.filter((t): t is string => t !== null))].slice(0, THREAD_ADMISSION_THREADS);
  if (threadIds.length === 0) return out;

  const letters = new Map<string, ThreadLetter[]>();
  for (const threadId of threadIds) {
    const read = await acceptedLettersOf(db, accountId, threadId);
    if (read !== null) letters.set(threadId, read);
  }
  const lists = await readListAddresses(db, accountId, asked.map((q) => q.author));
  const ownAddresses = await readOwnAddresses(db, accountId);
  const RANK = { wrote: 0, screened_in: 1, kept: 2 } as const;

  asked.forEach((q, i) => {
    const threadId = threadOf[i];
    if (threadId == null || !q.author.includes("@") || ownAddresses.has(q.author) || lists.has(q.author)) return;
    const all = letters.get(threadId);
    if (all === undefined) return;
    // Somebody else's accepted letters only: the newcomer's own are never their evidence.
    const accepted = all.filter((l) => l.via !== null && l.from !== q.author && l.id !== q.messageId);
    const cited = q.references.map((ref) => accepted.find((l) => l.header === ref)).find((l) => l !== undefined);
    const namer = accepted.find((l) => l.named.has(q.author));
    if (cited && namer && !recovered.has(i)) {
      const via = accepted.map((l) => l.via!).sort((a, b) => RANK[a] - RANK[b])[0]!;
      out.set(i, { threadId, citedMessageId: cited.id, via, corroboration: "named", namedBy: namer.id });
      return;
    }
    if (!q.reply) return;
    const anchor = all.find(l => l.continues && l.from !== q.author && l.id !== q.messageId);
    if (!anchor) return;
    const parent = q.references.map(ref => all.find(l => l.header === ref && l.id !== q.messageId &&
      (l.continues || (l.delivered && l.from === q.author)))).find(l => l !== undefined);
    if (!parent || !parent.header) return;
    if (recovered.has(i) && recovered.get(i) !== parent.id) return;
    if ((recovered.has(i) || parent.from !== q.author) && !continuesExchange(q.reply, ownAddresses, parent)) return;
    out.set(i, {
      threadId, citedMessageId: parent.continues ? parent.id : anchor.id,
      via: anchor.consent!, corroboration: "continuation", namedBy: null,
      ...(recovered.has(i) ? { recoveredParent: parent.header } : {}),
    });
  });
  return out;
}

/**
 * ONE CONVERSATION, READ WHOLE: every letter of it to {@link THREAD_ADMISSION_LETTERS}, each marked with
 * how it is accepted (or `null`). `null` for the conversation itself when it is longer than the bound,
 * when any letter is list or bulk mail, or when any address on it is a list's: such a conversation
 * admits nobody.
 */
async function acceptedLettersOf(db: Tx, accountId: string, threadId: string): Promise<ThreadLetter[] | null> {
  /* THE BOUND IS THE READ'S, NOT THE RESULT'S: the letters alone, by the account-and-thread index, stop
     at one past the bound (no order, no join for the planner to hash the whole thread into), and only
     then are their placements and headers read, by id. */
  const letters = await db.select({
    id: messages.id, header: messages.messageIdHeader, from: messages.fromAddress,
    to: messages.toAddresses, cc: messages.ccAddresses, auth: messages.authVerdict, deletedAt: messages.deletedAt,
  }).from(messages)
    .where(and(eq(messages.accountId, accountId), eq(messages.threadId, threadId)))
    .limit(THREAD_ADMISSION_LETTERS + 1);
  if (letters.length > THREAD_ADMISSION_LETTERS) return null;
  const ids = letters.map((l) => l.id);
  const placed = new Map<string, { desired: string; decidedAt: Date | null }>();
  const headersOf = new Map<string, unknown>();
  if (ids.length > 0) {
    for (const f of await db.select({ id: folderState.messageId, desired: folderState.desiredFolder, decidedAt: folderState.decidedAt })
      .from(folderState).where(inArray(folderState.messageId, ids))) {
      placed.set(f.id, { desired: f.desired, decidedAt: f.decidedAt ?? null });
    }
    for (const b of await db.select({ id: messageBodies.messageId, headers: messageBodies.headers })
      .from(messageBodies).where(inArray(messageBodies.messageId, ids))) {
      headersOf.set(b.id, b.headers);
    }
  }
  const rows = letters.map((l) => ({
    ...l, desired: placed.get(l.id)?.desired ?? null, decidedAt: placed.get(l.id)?.decidedAt ?? null,
    headers: headersOf.get(l.id) ?? null,
  }));
  if (rows.some((r) => isListOrBulkMail(headerMapOf(r.headers)))) return null;
  const addresses = new Set<string>();
  for (const r of rows) {
    addresses.add(r.from.trim().toLowerCase());
    for (const a of [...addressesOf(r.to), ...addressesOf(r.cc)]) addresses.add(a);
  }
  if ((await readListAddresses(db, accountId, [...addresses])).size > 0) return null;
  // The person's own letters in it, whenever written: taking part does not wait for the consent point.
  const own = await ownLettersAmong(db, accountId, rows.map((r) => r.id));
  const froms = [...new Set(rows.map((r) => r.from.trim().toLowerCase()).filter((a) => a.includes("@")))];
  const screenedIn = await personAcceptanceRules(db, accountId, froms);
  return rows.map((r) => {
    const from = r.from.trim().toLowerCase();
    const delivered = r.deletedAt === null && r.auth === "pass" && CONSENTING_DESTINATIONS.includes(r.desired ?? "");
    const consent: ThreadLetter["consent"] = own.has(r.id) && r.deletedAt === null ? "wrote"
      : delivered && screenedIn(from, r.desired!) ? "screened_in"
        : delivered && r.decidedAt != null ? "kept" : null;
    const via = consent === "wrote" || r.desired === OHBOX ? consent : null;
    return { id: r.id, header: r.header, from, named: new Set([...addressesOf(r.to), ...addressesOf(r.cc)]),
      delivered, consent, via, wroteAt: consent === "wrote" ? own.get(r.id)?.at ?? null : null,
      continues: consent === "wrote" ? own.get(r.id)?.consented === true : consent !== null };
  });
}

/**
 * Whom the person accepted: an enabled rule to the letter's destination on the address or its domain that
 * a person made (`person_decided_at`, or a manual or migrated rule). A rule this arm wrote counts only
 * once a person changed it: the conversation it came through is not the person's acceptance of it.
 */
async function personAcceptanceRules(db: Tx, accountId: string, froms: readonly string[]): Promise<(address: string, folder: string) => boolean> {
  if (froms.length === 0) return () => false;
  const domains = [...new Set(froms.map((a) => a.slice(a.lastIndexOf("@") + 1)).filter((x) => x !== ""))];
  const keys = [...new Set([...froms, ...domains])];
  const senders = new Set<string>();
  const domainSet = new Set<string>();
  for (let at = 0; at < keys.length; at += IDS_PER_STATEMENT) {
    const rows = await db.select({ kind: rulesTbl.kind, destination: rulesTbl.destination, key: sql<string>`${ruleMatchKeySql(rulesTbl.match)}`.as("ta_key") })
      .from(rulesTbl)
      .where(and(
        eq(rulesTbl.accountId, accountId),
        eq(rulesTbl.enabled, true),
        inArray(rulesTbl.destination, [...CONSENTING_DESTINATIONS]),
        isNull(rulesTbl.subjectContains),
        isNull(rulesTbl.bodyContains),
        inArray(ruleMatchKeySql(rulesTbl.match), keys.slice(at, at + IDS_PER_STATEMENT)),
        or(
          isNotNull(rulesTbl.personDecidedAt),
          and(inArray(rulesTbl.provenance, ["manual", "migrated"]), isNull(rulesTbl.admittedThreadId)),
        ),
      ));
    for (const r of rows) {
      if (r.kind === "sender") senders.add(`${r.destination}:${r.key}`);
      else if (r.kind === "domain") domainSet.add(`${r.destination}:${r.key}`);
    }
  }
  return (address, folder) => senders.has(`${folder}:${address}`) || domainSet.has(`${folder}:${address.slice(address.lastIndexOf("@") + 1)}`);
}

/**
 * DOES THIS CONVERSATION STILL ACCEPT SOMEBODY LET IN THROUGH IT — read whole, as admission read it: the
 * letter the admission cited is still accepted (any accepted letter of somebody else's where no citation
 * is on record). A standing admission also requires an accepted letter that still names them.
 * A continuation rests only on its cited consent and never grants a sender rule.
 */
export async function conversationStillAccepts(
  db: Tx, accountId: string, threadId: string, author: string, citedMessageId?: string | null, continuation = false,
): Promise<boolean> {
  const address = author.trim().toLowerCase();
  const all = await acceptedLettersOf(db, accountId, threadId);
  if (all === null) return false;
  if (continuation) return all.some(l => l.id === citedMessageId && l.from !== address && l.continues);
  const accepted = all.filter((l) => l.via !== null && l.from !== address);
  const cited = citedMessageId ? accepted.some((l) => l.id === citedMessageId) : accepted.length > 0;
  return cited && accepted.some((l) => l.named.has(address));
}

/** {@link acceptedConversations} for one letter. */
export async function acceptedConversationOf(
  db: Tx, accountId: string, question: ThreadReplyQuestion,
): Promise<ThreadAdmissionEvidence | null> {
  return (await acceptedConversations(db, accountId, [question])).get(0) ?? null;
}

/**
 * THE CONVERSATION A REPLY JOINS, as filing gives it (`findThreadParent`, and {@link acceptedConversations}'
 * own reading): the first of `references`, in order, naming a letter of this account, a threaded copy
 * over an unthreaded one. `null` when nothing is named, or when the ids name more copies than any
 * conversation holds: refused, never sampled.
 */
async function conversationNamedBy(
  db: Tx, accountId: string, references: readonly string[], self?: string,
): Promise<string | null> {
  const refs = [...new Set(references.slice(0, MAX_THREAD_CANDIDATES))];
  if (refs.length === 0) return null;
  const rows = await db.select({ id: messages.id, header: messages.messageIdHeader, threadId: messages.threadId })
    .from(messages)
    .where(and(eq(messages.accountId, accountId), inArray(messages.messageIdHeader, refs)))
    .limit(PARENT_COPIES + 1);
  if (rows.length > PARENT_COPIES) return null;
  for (const ref of refs) {
    const named = rows.filter((r) => r.header === ref && r.id !== self);
    if (named.length > 0) return (named.find((r) => r.threadId !== null) ?? named[0]!).threadId ?? null;
  }
  return null;
}

/**
 * A CONVERSATION THE PERSON TOOK PART IN (owner, 21 Dec 2026: "he's already in my ohbox and I have a
 * running thread"): for each address, the newest letter the person wrote in `threadId` (whenever, {@link
 * ownLetterScope}) that names it in To or Cc, as named evidence: the person wrote to them in this very
 * conversation. Read whole by {@link acceptedLettersOf}, so list or bulk mail anywhere in it, a list's
 * address on it, or a length past the bound answers nothing. Own and list addresses are never answered.
 */
async function ownWritingNaming(
  db: Tx, accountId: string, threadId: string, addresses: readonly string[], self?: string,
): Promise<Map<string, CorrespondentEvidence>> {
  const out = new Map<string, CorrespondentEvidence>();
  const asked = [...new Set(addresses.map((a) => a.trim().toLowerCase()).filter((a) => a.includes("@")))];
  if (asked.length === 0) return out;
  const letters = await acceptedLettersOf(db, accountId, threadId);
  if (letters === null) return out;
  const own = await readOwnAddresses(db, accountId);
  const lists = await readListAddresses(db, accountId, asked);
  for (const l of letters) {
    if (l.consent !== "wrote" || l.wroteAt === null || l.id === self) continue;
    for (const a of asked) {
      if (own.has(a) || lists.has(a) || !l.named.has(a)) continue;
      const ev: CorrespondentEvidence = { sentAt: l.wroteAt, via: "replied", named: true };
      if (outranks(ev, out.get(a))) out.set(a, ev);
    }
  }
  return out;
}

/**
 * THE GATE'S CONVERSATION ROUTE: the reply names no letter the person wrote, but the conversation its
 * references join ({@link conversationNamedBy}) holds one that names its author ({@link ownWritingNaming}).
 * The caller asks only for a reply its provider confirmed (`pass`) that is no list, bulk or automatic mail.
 */
export async function conversationTakenPartIn(
  db: Tx, accountId: string, author: string, references: readonly string[], self?: string,
): Promise<CorrespondentEvidence | null> {
  const threadId = await conversationNamedBy(db, accountId, references, self);
  if (threadId === null) return null;
  const address = author.trim().toLowerCase();
  return (await ownWritingNaming(db, accountId, threadId, [address], self)).get(address) ?? null;
}

/**
 * HELD SENDERS IN A CONVERSATION THE PERSON TOOK PART IN: a letter of theirs at the gate, live, its
 * provider's `pass`, no identity claim and no unconfirmed or advisory hold, filed into a conversation that
 * holds a letter the person wrote naming them ({@link ownWritingNaming}). The retro's twin of the gate's
 * conversation route, read off the conversation the letter is filed in, as the client's waiting set reads it.
 */
export async function sendersInConversationsTakenPart(
  db: Tx, accountId: string, senders: readonly string[],
): Promise<Map<string, CorrespondentEvidence>> {
  const out = new Map<string, CorrespondentEvidence>();
  const wanted = [...new Set(senders.map((s) => s.trim().toLowerCase()).filter((s) => s.includes("@")))];
  if (wanted.length === 0) return out;
  const from = sql<string>`lower(${messages.fromAddress})`;
  /* Each sender's newest conversations first, a few apiece, and the senders in turns: one sender held in
     many conversations takes no other's place in the bounded read. */
  const ranked = db.select({
    from: sql<string>`${from}`.as("tp_from"), threadId: messages.threadId,
    rank: sql<number>`row_number() over (
      partition by ${from} order by max(${messages.createdAt}) desc, ${messages.threadId}
    )`.as("tp_rank"),
  }).from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(and(
      eq(messages.accountId, accountId),
      eq(folderState.desiredFolder, "ohmail/Screener"),
      isNull(messages.deletedAt),
      eq(messages.authVerdict, "pass"),
      isNotNull(messages.threadId),
      notAClaimSql(messages),
      sql`not ${hasAdvisoryHoldReason()}`,
      inArray(from, wanted),
    ))
    .groupBy(from, messages.threadId)
    .as("tp_ranked");
  const rows = await db.select({ from: ranked.from, threadId: ranked.threadId }).from(ranked)
    .where(lte(ranked.rank, CONVERSATIONS_PER_HELD_SENDER))
    .orderBy(asc(ranked.rank), asc(ranked.from), asc(ranked.threadId))
    .limit(THREAD_ADMISSION_THREADS);
  const byThread = new Map<string, string[]>();
  for (const r of rows) {
    if (r.threadId) byThread.set(r.threadId, [...(byThread.get(r.threadId) ?? []), r.from]);
  }
  for (const [threadId, onIt] of byThread) {
    for (const [address, ev] of await ownWritingNaming(db, accountId, threadId, onIt)) {
      if (outranks(ev, out.get(address))) out.set(address, ev);
    }
  }
  return out;
}

/**
 * A STORED HELD LETTER AS THE GATE'S THREAD ARM WOULD JUDGE IT ARRIVING NOW: held at the gate, live,
 * authenticated by its provider's aligned pass, no identity claim, no hold for want of confirmation, no
 * delivery report, no list, bulk or automatic mail, and naming a message id. Read by every pass that
 * must agree with the gate about held mail.
 */
export interface HeldReply {
  id: string;
  author: string;
  threadId: string | null;
  question: ThreadReplyQuestion;
}

/** The held replies among the rows `where` selects (the caller bounds them), as {@link HeldReply}. */
export async function heldRepliesWhere(db: Tx, accountId: string, where: SQL, limit: number): Promise<HeldReply[]> {
  const rows = await db.select({
    id: messages.id, from: messages.fromAddress, fromName: messages.fromName, subject: messages.subject,
    header: messages.messageIdHeader, threadId: messages.threadId, headers: messageBodies.headers,
  }).from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
    .where(and(
      eq(messages.accountId, accountId),
      eq(folderState.desiredFolder, "ohmail/Screener"),
      isNull(messages.deletedAt),
      eq(messages.authVerdict, "pass"),
      notAClaimSql(messages),
      sql`not ${hasAdvisoryHoldReason()}`,
      where,
    ))
    .orderBy(desc(messages.createdAt))
    .limit(limit);
  const out: HeldReply[] = [];
  for (const r of rows) {
    const headers = headerMapOf(r.headers);
    const author = r.from.trim().toLowerCase();
    if (!author.includes("@")) continue;
    if (billingFilingPolicy({ fromAddress: author, fromName: r.fromName, subject: r.subject })) continue;
    if (isDeliveryReportShape(r.from, (headers["content-type"] ?? []).join(" "))) continue;
    if (isListOrBulkMail(headers) || autoReplySuppression(headers, r.from) !== null) continue;
    const references = boundedReferenceIds(r.header, parseMessageIds(headers["in-reply-to"]), parseMessageIds(headers["references"]));
    if (references.length === 0) continue;
    out.push({ id: r.id, author, threadId: r.threadId ?? null, question: { author, references, messageId: r.id } });
  }
  return out;
}

/**
 * EACH HELD LETTER'S EVIDENCE, by its id: the letters among `ids` that reply into an accepted
 * conversation as the gate would admit them, filed into that same conversation. The Screener's advice
 * reads it per letter, never a sender's other mail.
 */
export async function heldLettersReplyingIntoAccepted(
  db: Tx, accountId: string, ids: readonly string[],
  /** The account's rules, as `RepoPort.listRules` reads them: a letter a person's rule claims is none. */
  rules: readonly Rule[],
): Promise<Map<string, ThreadAdmissionEvidence>> {
  const out = new Map<string, ThreadAdmissionEvidence>();
  const wanted = [...new Set(ids)];
  for (let at = 0; at < wanted.length; at += THREAD_ADMISSION_THREADS) {
    const part = wanted.slice(at, at + THREAD_ADMISSION_THREADS);
    const held = await heldRepliesWhere(db, accountId, inArray(messages.id, part), part.length);
    const found = await acceptedConversations(db, accountId, held.map((h) => h.question));
    const claimed = await lettersRulesClaim(db, accountId, held.filter((_, i) => found.has(i)).map((h) => h.id), rules);
    held.forEach((h, i) => {
      const ev = found.get(i);
      // Filed into the conversation the evidence is about, and claimed by no rule, or it is none.
      if (ev && h.threadId === ev.threadId && !claimed.has(h.id)) out.set(h.id, ev);
    });
  }
  return out;
}

/**
 * THE STORED LETTERS A RULE CLAIMS, read as the gate's evaluator reads a letter at ingest — its own
 * sender, recipients, subject, headers and text (`message_bodies.text`, the haystack a body term is
 * matched in) — with its author known, so only a rule can place it. A sender rule under the author's
 * key, paused or not, claims all of their letters: a pause is a decision. The thread arm's evidence and
 * the retro's move read this one answer.
 */
export async function lettersRulesClaim(
  db: Tx, accountId: string, ids: readonly string[], rules: readonly Rule[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (ids.length === 0 || rules.length === 0) return out;
  const own = await readOwnAddresses(db, accountId);
  for (let at = 0; at < ids.length; at += IDS_PER_STATEMENT) {
    const rows = await db.select({
      id: messages.id, from: messages.fromAddress, threadId: messages.threadId,
      subject: messages.subject, to: messages.toAddresses,
      cc: messages.ccAddresses, header: messages.messageIdHeader, headers: messageBodies.headers, text: messageBodies.text,
    }).from(messages)
      .leftJoin(messageBodies, eq(messageBodies.messageId, messages.id))
      .where(and(eq(messages.accountId, accountId), inArray(messages.id, ids.slice(at, at + IDS_PER_STATEMENT))));
    for (const r of rows) {
      const author = r.from.trim().toLowerCase();
      // A rule generated from this conversation still needs each held letter's own evidence.
      const applicable = rules.filter((rule) => !rule.admittedThreadId || rule.admittedThreadId !== r.threadId
        || ruleMatchKey(rule.match) !== author);
      if (applicable.some((x) => x.kind === "sender" && ruleMatchKey(x.match) === author)) {
        out.add(r.id);
        continue;
      }
      const msg: NormalizedMessage = {
        canonical: { messageIdHeader: r.header, bodyHash: "" }, subject: r.subject,
        from: { name: null, address: author },
        to: addressesOf(r.to).map((address) => ({ name: null, address })),
        cc: addressesOf(r.cc).map((address) => ({ name: null, address })),
        date: null, headers: headerMapOf(r.headers), textBody: r.text ?? "", htmlBody: null,
        hasAttachments: false, attachments: [],
      };
      const decision = evaluateRules({
        msg, rules: applicable, knownSenders: { addresses: new Set([author]), inferred: new Set(), lists: new Map() },
        auth: "pass", ohboxPolicy: DEFAULT_OHBOX_POLICY, ownAddresses: own, identity: null,
      });
      if (decision.source === "rule") out.add(r.id);
    }
  }
  return out;
}

/** Under row security, seek the sender through the account view before fetching the held ids. */
function heldSenderWhere(accountId: string, senders: string[], relations?: AccountRelations) {
  if (relations?.through !== "views") return inArray(sql`lower(${messages.fromAddress})`, senders);
  return pgOnly(sql`${messages.id} in (
    select id from ${sql.raw(relations.messages)} held_reply
    where account_id = ${accountId} and ${inArray(sql`lower(held_reply.from_address)`, senders)}
    offset 0
  )`);
}

/**
 * Does this sender have any held letter the conversation would admit? The sender and thread indexes
 * narrow the candidates before reading their evidence. A page bounds the work per query, and an
 * empty result or the first qualifying letter ends the walk.
 */
export async function hasHeldReplyIntoAccepted(
  db: Tx, accountId: string, sender: string, readRules: () => Promise<readonly Rule[]>, relations?: AccountRelations,
): Promise<boolean> {
  const d = dialect(db);
  const pageSize = THREAD_ADMISSION_THREADS;
  let rules: readonly Rule[] | undefined;
  let after: string | undefined;
  for (;;) {
    const rows: { id: string }[] = await db.select({ id: messages.id }).from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .innerJoin(messageBodies, eq(messageBodies.messageId, messages.id))
      .where(and(
        eq(messages.accountId, accountId),
        heldSenderWhere(accountId, [sender], relations),
        eq(folderState.desiredFolder, "ohmail/Screener"),
        isNull(messages.deletedAt),
        eq(messages.authVerdict, "pass"),
        notAClaimSql(messages),
        after === undefined ? undefined : gt(messages.id, after),
        or(
          sql`${d.jsonGet(messageBodies.headers, "in-reply-to")} is not null`,
          sql`${d.jsonGet(messageBodies.headers, "references")} is not null`,
        ),
        sql`exists (
          select 1 from ${messages} cited
           where cited.account_id = ${messages.accountId} and cited.thread_id = ${messages.threadId}
             and cited.message_id_header is not null and cited.deleted_at is null
             and lower(trim(cited.from_address)) <> ${sender}
           limit 1
        )`,
      ))
      .orderBy(asc(messages.id))
      .limit(pageSize);
    if (rows.length === 0) return false;
    rules ??= await readRules();
    if ((await heldLettersReplyingIntoAccepted(db, accountId, rows.map((r) => r.id), rules)).size > 0) return true;
    if (rows.length < pageSize) return false;
    after = rows.at(-1)!.id;
  }
}

/** A stored header map — JSON on the server, JSON text on the device store. */
function headerMapOf(value: unknown): Record<string, string[]> {
  let v = value;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return {}; }
  }
  return v !== null && typeof v === "object" ? v as Record<string, string[]> : {};
}
