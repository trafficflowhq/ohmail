import { and, asc, eq, exists, gt, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { ScreenerSuggestionDTO } from "@ohmail/wire";
import { accountSettings, folderState, mailboxes, messages, routingDecisions, rules } from "./schema-mail.js";
import { recordChanges, type LedgerTx, type Tx } from "./change-log.js";
import { ruleMatchKeySql } from "./rule-match-sql.js";
import { dialect, type Dialect } from "./dialect/index.js";
import { fenceErased, readAccountErasedAt } from "./erasure-fence.js";

/**
 * Where a bought Screener suggestion is stored — the row shape, in ONE place, for the two callers
 * that write it. The always-on pass runs in a deployment whose closure is core + db only, so the
 * alternative to this file is the same INSERT typed twice — and {@link
 * SCREENER_SUGGESTION_PROVENANCE} is the WHERE clause of the read path and the delete: a second
 * writer spelling it differently would produce rows nothing reads (bought, charged, invisible).
 * {@link SCREENER_SUGGESTION_STATUS} keeps these rows INERT; the delete-then-insert is scoped to
 * this provenance so a pipeline routing decision is never touched. In `db` because it names a
 * table; it reaches `schema-mail.js` only.
 */

/**
 * The `input_provenance` that MARKS a row as a bought suggestion rather than a routing decision.
 *
 * `routing_decisions` is the one table both belong in — same shape, same message, same model —
 * and this string is what tells them apart. It has no unique key behind it: there is no
 * `UNIQUE (account_id, message_id)`, which is why {@link storeScreenerSuggestion} deletes and
 * then inserts rather than upserting, and why two concurrent buys of one message can leave two
 * rows (the read path takes the newest and the ledger charges once, so the duplicate costs a row
 * and nothing else).
 */
export const SCREENER_SUGGESTION_PROVENANCE = "screener_suggestion";

/**
 * The `status` these rows carry, and the reason they are genuinely inert.
 *
 * A suggestion emits NO `approvals` row and nothing reads it as an instruction: the code that
 * performs a routing decision acts on `pending_approval` / `approved`, which no row written here
 * ever has. "AI proposes, the user decides" is that absence, not a convention anybody has to
 * remember.
 */
export const SCREENER_SUGGESTION_STATUS = "suggestion";
export const SCREENER_REVIEW_STATUS = "suggestion_review";

/** The ingest verdict holds this letter for a person's decision. */
export function hasScreenerReview(accountId: SQL | typeof messages.accountId, messageId: SQL | typeof messages.id): SQL {
  return sql`exists (
    select 1 from ${routingDecisions} review
    where review.account_id = ${accountId} and review.message_id = ${messageId}
      and review.input_provenance = ${SCREENER_SUGGESTION_PROVENANCE}
      and review.status = ${SCREENER_REVIEW_STATUS}
  )`;
}
export const SCREENER_LEARNED_SUGGESTION_STATUS = "suggestion_learned";
const SCREENER_FILING_PROVENANCE = "screener_filing_advice";
/** Exhausted retries for this message. An explicit purchase can replace this inert row. */
export const SCREENER_SUGGESTION_FAILED = "suggestion_failed";

/** The exact presentation chosen when advice was bought. The verdict fields stay in their columns. */
export type ScreenerAdviceSnapshot = Pick<ScreenerSuggestionDTO,
  "decision" | "destination" | "spam" | "confidence" | "reasonCode" | "reasonBrand" | "reasonCount" | "modelSpam" | "holdReason" | "holdDetail"> & {
    modelDestination?: ScreenerSuggestionDTO["destination"];
    modelConfidence?: number;
  };

const SNAPSHOT_SEPARATOR = "\n";

export function encodeScreenerAdvice(reason: string, snapshot: ScreenerAdviceSnapshot): string {
  return reason + SNAPSHOT_SEPARATOR + JSON.stringify(snapshot);
}

/** Older rows contain the filing reason alone. New rows append the chosen presentation as JSON. */
export function readScreenerAdvice(value: string | null): {
  senderReason: string | null;
  snapshot?: ScreenerAdviceSnapshot;
} {
  const separator = value?.indexOf(SNAPSHOT_SEPARATOR) ?? -1;
  if (!value || separator < 0) return { senderReason: value };
  const senderReason = value.slice(0, separator);
  try {
    const snapshot = JSON.parse(value.slice(separator + 1)) as ScreenerAdviceSnapshot | null;
    if (snapshot && (snapshot.decision === "yes" || snapshot.decision === "no" || snapshot.decision === "hold")
      && typeof snapshot.destination === "string" && typeof snapshot.spam === "boolean"
      && Number.isFinite(snapshot.confidence)) return { senderReason, snapshot };
  } catch {
    // A malformed old row still has its filing reason.
  }
  return { senderReason };
}

function reasonMatches(column: SQL, reason: string): SQL {
  const prefix = reason + SNAPSHOT_SEPARATOR;
  return sql`(${column} = ${reason} or substr(${column}, 1, ${prefix.length}) = ${prefix})`;
}

/** A corroborated campaign or forged brand supplies evidence only for the letter on which it was bought. */
export function hasQuarantinePattern(): SQL {
  return sql`coalesce((
    select rd.destination = 'ohmail/Quarantine' and (
        ${reasonMatches(sql`rd.sender_reason`, "campaign")}
        or ${reasonMatches(sql`rd.sender_reason`, "campaign_appeal")}
        or ${reasonMatches(sql`rd.sender_reason`, "model_impersonation")}
      )
      from ${routingDecisions} rd
     where rd.account_id = ${messages.accountId} and rd.message_id = ${messages.id}
       and rd.input_provenance in (${SCREENER_SUGGESTION_PROVENANCE}, ${SCREENER_FILING_PROVENANCE})
       and rd.status = ${SCREENER_SUGGESTION_STATUS}
     order by rd.created_at desc, rd.id desc limit 1
  ), false)`;
}

/** Advisory billing mail remains in review even when another message has actionable advice. */
export function hasScreenerReason(reason: string): SQL<boolean> {
  return sql<boolean>`exists (
    select 1 from ${routingDecisions} rd
     where rd.account_id = ${messages.accountId} and rd.message_id = ${messages.id}
       and rd.input_provenance in (${SCREENER_SUGGESTION_PROVENANCE}, ${SCREENER_FILING_PROVENANCE})
       and ${reasonMatches(sql`rd.sender_reason`, reason)}
  )`;
}

/**
 * The stored reasons no automatic action may act on — core's `ADVISORY_HOLD_REASONS`: a billing or
 * brand advisory, and the sender check's own hold of a Spam answer, which was stored as a billing
 * advisory before it had its own reason and keeps every refusal that reason had.
 */
export const ADVISORY_HOLD_REASONS = ["billing_advisory", "spam_hold", "share_link"] as const;

/** {@link hasScreenerReason} for any of {@link ADVISORY_HOLD_REASONS}. */
export function hasAdvisoryHoldReason(): SQL<boolean> {
  return sql<boolean>`(${sql.join(ADVISORY_HOLD_REASONS.map((r) => hasScreenerReason(r)), sql` or `)})`;
}

/**
 * Which of these letters a model answered Spam about, by its own stored answer: never the verdict a
 * sender check forced or held beside it. A row older than the kept answer says so by its hold alone.
 */
export async function lettersModelCalledSpam(db: Tx, accountId: string, messageIds: readonly string[]): Promise<Set<string>> {
  if (messageIds.length === 0) return new Set();
  const rows = await db.select({ id: routingDecisions.messageId, reason: routingDecisions.senderReason }).from(routingDecisions)
    .where(and(
      eq(routingDecisions.accountId, accountId), inArray(routingDecisions.messageId, [...messageIds]),
      eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
      inArray(routingDecisions.status, [SCREENER_SUGGESTION_STATUS, SCREENER_LEARNED_SUGGESTION_STATUS]),
    ));
  return new Set(rows.filter((r) => {
    const { senderReason, snapshot } = readScreenerAdvice(r.reason);
    return snapshot === undefined ? senderReason === "spam_hold"
      : snapshot.modelSpam === true || snapshot.modelDestination === "ohmail/Quarantine";
  }).map((r) => r.id));
}

const SCREENER_RETRY = "screener_suggestion_retry";
const RETRY_STATES = ["retry_due", "retry_once", "retry_twice"] as const;

function retryOf(accountId: string, messageId: string) {
  return and(
    eq(routingDecisions.accountId, accountId), eq(routingDecisions.messageId, messageId),
    eq(routingDecisions.inputProvenance, SCREENER_RETRY),
  );
}

/** A manual run can leave approved work to an opted-in worker. Background attempts advance it. */
export async function recordScreenerSuggestionRetry(
  db: Tx, accountId: string, messageId: string, opts: { grant: Date; advance?: true },
): Promise<"pending" | "exhausted" | "withdrawn"> {
  return db.transaction(async (tx) => {
    // The erasure deletes the settings row below, and the decisions after it: ask the account first.
    if (await readAccountErasedAt(tx, dialect(tx), accountId) != null) return "withdrawn";
    // Serialize with opt-out and with another caller recording the same retry.
    const [settings] = await dialect(tx).forUpdate(
      tx.select({ grant: accountSettings.autoSuggestAt }).from(accountSettings)
        .where(eq(accountSettings.accountId, accountId)),
    );
    if (settings?.grant?.getTime() !== opts.grant.getTime()) return "withdrawn";
    const match = retryOf(accountId, messageId);
    const [retry] = await tx.select({ status: routingDecisions.status })
      .from(routingDecisions).where(match).limit(1);
    if (retry) {
      if (!opts.advance) return "pending";
      const at = RETRY_STATES.findIndex((status) => status === retry.status);
      const next = RETRY_STATES[at + 1];
      if (next === undefined) return "exhausted";
      await tx.update(routingDecisions).set({ status: next }).where(match);
    } else {
      await tx.insert(routingDecisions).values({
        accountId, messageId, destination: "ohmail/Screener", inputProvenance: SCREENER_RETRY,
        status: opts.advance ? RETRY_STATES[1] : RETRY_STATES[0],
      });
    }
    return "pending";
  });
}

export async function clearScreenerSuggestionRetries(db: Tx, accountId: string): Promise<void> {
  await db.delete(routingDecisions).where(and(
    eq(routingDecisions.accountId, accountId), eq(routingDecisions.inputProvenance, SCREENER_RETRY),
  ));
}

/** Retry only the same message that was already approved. A new representative has to qualify on its own. */
export function screenerSuggestionRetryDue(accountId: string, messageId: SQL): SQL<boolean> {
  return sql<boolean>`exists (
    select 1 from ${routingDecisions} pending
    where pending.account_id = ${accountId}
      and pending.message_id = ${messageId}
      and pending.input_provenance = ${SCREENER_RETRY}
  )`;
}

/** What one classifier verdict contributes to the stored row. */
export interface ScreenerSuggestionRow {
  accountId: string;
  messageId: string;
  destination: string;
  confidence: number;
  rationale: string;
  spam: boolean;
  /**
   * The sender check's code that capped the verdict, or `none` (`capSuggestion`'s `reasonCode`).
   * Required: the act reads a missing reason as "may not rule", so a writer that forgot it would
   * quietly stop every rule its advice could write.
   */
  senderReason: string;
  snapshot?: ScreenerAdviceSnapshot;
  personalized?: boolean;
  topic?: string;
  filing?: Pick<ScreenerSuggestionRow, "destination" | "confidence" | "rationale" | "spam" | "senderReason">;
  failed?: true;
}

/**
 * Persist ONE bought suggestion, in its OWN transaction — per message, not per batch: a host that
 * dies at sender 40 loses only the writes that had not happened yet, and the money already spent
 * buys those back for free, because the ledger source is the message. This DOES `recordChanges`
 * now — the 2026-09-18 ruling reversed "no model output in /sync": what rides the delta is the
 * NARROW verdict entity (`materializeScreenerSuggestion`), never the stored `rationale`, so every
 * device shows a purchase the second it commits (the NOTIFY at commit is the wake). The replaced
 * rows' deletes and the new row's create share one seq allocation, so a mirror never holds two
 * live rows for one purchase. The account's erasure fence comes first: a model answers seconds
 * after it was asked, and an account deleted meanwhile keeps nothing (`AccountErasedError`).
 */
export async function storeScreenerSuggestion(db: Tx, row: ScreenerSuggestionRow): Promise<string> {
  return db.transaction(async (tx) => {
    await fenceErased(tx, dialect(tx), { accountId: row.accountId });
    await tx.delete(routingDecisions).where(retryOf(row.accountId, row.messageId));
    if (!row.failed) await tx.delete(routingDecisions).where(and(
      eq(routingDecisions.accountId, row.accountId), eq(routingDecisions.messageId, row.messageId),
      eq(routingDecisions.inputProvenance, SCREENER_FILING_PROVENANCE),
    ));
    const removed = await tx.delete(routingDecisions).where(and(
      eq(routingDecisions.accountId, row.accountId),
      eq(routingDecisions.messageId, row.messageId),
      eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
      row.failed ? eq(routingDecisions.status, SCREENER_SUGGESTION_FAILED) : undefined,
    )).returning({ id: routingDecisions.id });
    const [inserted] = await tx.insert(routingDecisions).values({
      accountId: row.accountId,
      messageId: row.messageId,
      inputProvenance: SCREENER_SUGGESTION_PROVENANCE,
      destination: row.destination,
      confidence: row.confidence,
      rationale: row.rationale,
      spam: row.spam,
      status: row.failed ? SCREENER_SUGGESTION_FAILED
        : row.personalized ? SCREENER_LEARNED_SUGGESTION_STATUS : SCREENER_SUGGESTION_STATUS,
      senderReason: row.snapshot
        ? encodeScreenerAdvice(row.senderReason, row.snapshot) : row.senderReason,
      screenerTopic: row.topic ?? null,
    }).returning({ id: routingDecisions.id });
    if (row.filing) await tx.insert(routingDecisions).values({
      ...row.filing, accountId: row.accountId, messageId: row.messageId,
      inputProvenance: SCREENER_FILING_PROVENANCE, status: SCREENER_SUGGESTION_STATUS,
    });
    await recordChanges(tx, [
      ...removed.map((d) => ({
        accountId: row.accountId, entityType: "screener_suggestion" as const,
        entityId: d.id, op: "delete" as const,
      })),
      {
        accountId: row.accountId, entityType: "screener_suggestion" as const,
        entityId: inserted!.id, op: "create" as const,
      },
    ]);
    return inserted!.id;
  });
}

/**
 * The sender identity of a suggestion — asked in ONE place for three callers. A suggestion is
 * stored against a MESSAGE and is ABOUT A SENDER: every layer keyed off the per-sender
 * representative, so a sender who simply SENT AGAIN was bought again — once per message, the
 * sender choosing how many. The identity is `lower(from_address)`; `account_id` LEADS every
 * predicate. The ledger source did NOT move to the sender: an append-only `source` with a
 * guessable identifier would rebuild the oracle `classifyLedgerSource` destroyed its plaintexts
 * to close, and one shared source serialises the cron and the button. The entitlement is a QUERY
 * over rows we already hold — it writes nothing and cannot leak.
 */

/**
 * Does this account already hold Screener advice about this sender? — as an `EXISTS` fragment,
 * for a candidate query that must answer it per row without a second round trip. `senderExpr`
 * must be an ALREADY-LOWERED sql expression naming the sender of the row being tested; a
 * parameter rather than a column because the callers test a subquery's projection, not a table's.
 * The subquery walks from the SENDER to their messages to those messages' suggestions, in that
 * order, so it is served by `messages_account_from_addr_idx` and then the routing-decisions index
 * — bounded by how much mail that one sender has sent, not by how many routing decisions the
 * account has accumulated. Written the other way round it is a scan of the account.
 */
export function screenerSuggestedSenderExists(
  d: Dialect, accountId: string, senderExpr: SQL,
): SQL<boolean> {
  // The id is cast through the seam: the server needs the type to pick the index, and the device
  // store has no such type at all — its ids are text and a server cast is a syntax error there.
  const account = d.castUuid(accountId);
  return sql<boolean>`exists (
    select 1
      from ${messages} sm
      join ${folderState} sf on sf.message_id = sm.id
      join ${routingDecisions} rd
        on rd.message_id = sm.id
       and rd.account_id = ${account}
       and rd.input_provenance = ${SCREENER_SUGGESTION_PROVENANCE}
       and rd.status <> ${SCREENER_SUGGESTION_FAILED}
     where sm.account_id = ${account}
       and lower(sm.from_address) = ${senderExpr}
       and (sf.desired_folder = 'ohmail/Screener' or not coalesce(
         rd.sender_reason like '%"modelSpam":true%' or rd.sender_reason like '%"modelDestination":"ohmail/Quarantine"%', false))
  )`;
}

/** The current representative exhausted its automatic attempts. A new message gets its own chances. */
export function screenerSuggestionExhausted(accountId: string, messageId: SQL): SQL<boolean> {
  return sql<boolean>`exists (
    select 1 from ${routingDecisions} failed
    where failed.account_id = ${accountId}
      and failed.message_id = ${messageId}
      and failed.input_provenance = ${SCREENER_SUGGESTION_PROVENANCE}
      and failed.status = ${SCREENER_SUGGESTION_FAILED}
  )`;
}

/** One sender's most recent stored verdict, and which of their messages it was bought about. */
export interface StoredSenderSuggestion {
  /** The stored row's own id — where the act records a refusal. */
  id: string;
  /** The message the verdict was generated from — NOT necessarily the sender's current representative. */
  messageId: string;
  destination: string;
  confidence: number | null;
  rationale: string | null;
  spam: boolean;
  /** Why the act on suggestions could not file this sender, or `null`. */
  actRefusal: string | null;
  /** The advised message's `auth_verdict`: whether its provider confirmed the sender (`pass`), or NULL. */
  authVerdict: string | null;
  mailboxAddress: string;
  /** The advised letter's identity and subject, for interpreting its verdict. */
  fromName: string | null;
  subject: string;
  snippet: string;
  threadId: string | null;
  /** The fact that capped the verdict, or `none`; NULL on a row stored before mail 0156. */
  senderReason: string | null;
  snapshot?: ScreenerAdviceSnapshot;
  /** True when the suggestion used mailbox learning context. */
  personalized?: boolean;
  failed?: true;
  review?: true;
}

/**
 * The newest stored verdict per sender, for a bounded set of senders. One query for the whole set
 * and none for an empty one. A ranked window with `ORDER BY … created_at DESC, id DESC` makes
 * "newest wins" a property of the database rather than of a loop — and there genuinely can be
 * several rows per sender: one per message they have been advised about (see {@link
 * SCREENER_SUGGESTION_PROVENANCE} for why two concurrent buys of ONE message can also leave two).
 * `senders` must already be lower-cased; the map is keyed the same way.
 */
export async function screenerSuggestionsBySender(
  db: Tx, accountId: string, senders: string[], includeFailures = false, forFiling = false,
): Promise<Map<string, StoredSenderSuggestion>> {
  return new Map(await readScreenerSuggestions(db, accountId, senders, includeFailures, forFiling, false));
}

/** Putting one letter back changes the advice for all waiting letters from that address. */
export async function refreshReturnedAdvice(tx: LedgerTx, accountId: string, sender: string): Promise<void> {
  const rows = await tx.select({ id: routingDecisions.id }).from(routingDecisions)
    .innerJoin(messages, eq(messages.id, routingDecisions.messageId))
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(and(
      eq(routingDecisions.accountId, accountId), eq(messages.accountId, accountId),
      eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
      sql`lower(${messages.fromAddress}) = ${sender.toLowerCase()}`,
      eq(folderState.desiredFolder, "ohmail/Screener"), isNull(messages.deletedAt),
    ));
  await recordChanges(tx, rows.map(({ id }) => ({
    accountId, entityId: id, entityType: "screener_suggestion" as const, op: "update" as const,
  })));
}

/** The latest filing advice for each independently advised, still-pending letter of a sender. */
export async function pendingFilingSuggestions(
  db: Tx, accountId: string, senders: string[],
) {
  return readScreenerSuggestions(db, accountId, senders, false, true, true);
}

/** An untouched admission rule is the only kind that leaves earlier advice independently fileable. */
export function automaticThreadAdmissionRule(accountId: string): SQL {
  return and(eq(rules.accountId, accountId), eq(rules.kind, "sender"), eq(rules.enabled, true),
    eq(rules.destination, "INBOX"), eq(rules.provenance, "promoted"), isNull(rules.personDecidedAt),
    isNotNull(rules.admittedThreadId), eq(rules.createdAt, rules.updatedAt))!;
}

export async function pendingAdviceAfterThreadAdmission(
  db: Tx, accountId: string, after: string | undefined, limit: number,
) {
  return readScreenerSuggestions(db, accountId, undefined, false, true, true, { after, limit });
}

async function readScreenerSuggestions(
  db: Tx, accountId: string, senders: string[] | undefined, includeFailures: boolean, forFiling: boolean, pendingLetters: boolean,
  admitted?: { after: string | undefined; limit: number },
): Promise<Array<[string, StoredSenderSuggestion]>> {
  if (senders?.length === 0) return [];

  const sender = sql<string>`lower(${messages.fromAddress})`;
  // One row per sender, as a WINDOW rather than `DISTINCT ON`: `distinct on (k) … order by k, o`
  // and `row_number() over (partition by k order by o) = 1` pick the same row — the first in `o`
  // within each `k`. The first spelling exists only on the server; the second is standard and
  // both stores have it, so this is one statement rather than a branch, which is what a seam is
  // for when the answer really is shared. The ordering moves INSIDE the window, where it belongs
  // — under `distinct on` the leading `k` in the ORDER BY was there to satisfy the clause rather
  // than to order the result, the detail that makes the two look different when they are not.
  // Learned purchases now carry the original answer. Only older purchases and ordinary
  // screen-outs still need the separate filing row.
  const shown = db.select({
    id: routingDecisions.id,
    messageId: routingDecisions.messageId,
    destination: routingDecisions.destination,
    actRefusal: routingDecisions.actRefusal,
    senderReason: routingDecisions.senderReason,
  }).from(routingDecisions).where(and(
    eq(routingDecisions.accountId, accountId),
    eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
    eq(routingDecisions.status, SCREENER_LEARNED_SUGGESTION_STATUS),
  )).as("shown_suggestion");
  const offered = db.select({
    sender: sender.as("sender"),
    id: forFiling ? sql<string>`coalesce(${shown.id}, ${routingDecisions.id})`.as("suggestion_id") : routingDecisions.id,
    messageId: routingDecisions.messageId,
    destination: routingDecisions.destination,
    confidence: routingDecisions.confidence,
    rationale: routingDecisions.rationale,
    spam: routingDecisions.spam,
    actRefusal: forFiling ? sql<string | null>`case when ${shown.id} is not null then ${shown.actRefusal}
      else ${routingDecisions.actRefusal} end`.as("suggestion_act_refusal") : routingDecisions.actRefusal,
    authVerdict: messages.authVerdict,
    mailboxAddress: mailboxes.address,
    fromName: messages.fromName,
    subject: messages.subject,
    snippet: messages.snippet,
    threadId: messages.threadId,
    senderReason: routingDecisions.senderReason,
    // The filing row is ordinary advice even when it agrees with the visible learned verdict.
    status: forFiling ? sql<string>`case when ${shown.destination} = ${routingDecisions.destination}
      then ${SCREENER_LEARNED_SUGGESTION_STATUS} else ${routingDecisions.status} end`.as("advice_status")
      : routingDecisions.status,
    rank: sql<number>`row_number() over (
      partition by ${sender}${pendingLetters ? sql`, case when ${folderState.desiredFolder} = 'ohmail/Screener'
        then ${routingDecisions.messageId} end` : sql``}
      order by case
        when ${routingDecisions.status} = ${SCREENER_REVIEW_STATUS} then 0
        when ${routingDecisions.status} = ${SCREENER_SUGGESTION_FAILED} then 2
        else 1 end,
        ${routingDecisions.createdAt} desc, ${routingDecisions.id} desc
    )`.as("rank"),
  }).from(routingDecisions)
    .innerJoin(messages, and(
      eq(messages.id, routingDecisions.messageId),
      // `account_id` on BOTH sides of the join, so the sender identity is resolved inside this
      // account even if a `routing_decisions` row ever named a message that is not its own.
      eq(messages.accountId, accountId),
    ))
    .innerJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, accountId)));
  const withAdvice = forFiling ? offered.leftJoin(shown, and(
    eq(shown.messageId, routingDecisions.messageId),
    eq(routingDecisions.inputProvenance, SCREENER_FILING_PROVENANCE),
  )) : offered;
  const ranked = withAdvice.innerJoin(folderState, and(
    eq(folderState.messageId, messages.id),
    eq(folderState.accountId, accountId),
    !forFiling || admitted ? eq(folderState.desiredFolder, "ohmail/Screener") : undefined,
    admitted ? isNull(folderState.autoFilingUndoneAt) : undefined,
  )).where(and(
      isNull(messages.deletedAt),
      eq(routingDecisions.accountId, accountId),
      forFiling ? or(
        and(eq(routingDecisions.inputProvenance, SCREENER_FILING_PROVENANCE),
          or(isNull(shown.senderReason), sql`${shown.senderReason} not like '%"modelConfidence"%' `,
            and(eq(shown.destination, "ohmail/Screened"), eq(routingDecisions.destination, "ohmail/Screened")))),
        and(eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
          or(eq(routingDecisions.status, SCREENER_SUGGESTION_STATUS),
            and(eq(routingDecisions.status, SCREENER_LEARNED_SUGGESTION_STATUS),
              ne(routingDecisions.destination, "ohmail/Screened"),
              sql`${routingDecisions.senderReason} like '%"modelConfidence"%'`))),
      ) : eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
      senders === undefined ? undefined : inArray(sender, senders),
      admitted?.after === undefined ? undefined : gt(messages.id, admitted.after),
      admitted === undefined ? undefined : exists(db.select({ id: rules.id }).from(rules).where(and(
        automaticThreadAdmissionRule(accountId), eq(sender, ruleMatchKeySql(rules.match)),
        // Claims cannot qualify for thread consent. Keep their individual filing advice visible.
        or(isNull(messages.threadId), ne(messages.threadId, rules.admittedThreadId), eq(messages.senderCheck, "impersonation")),
      ))),
      includeFailures ? undefined : ne(routingDecisions.status, SCREENER_SUGGESTION_FAILED),
    ))
    .as("ranked");

  const latest = db.select({
    sender: ranked.sender,
    id: ranked.id,
    messageId: ranked.messageId,
    destination: ranked.destination,
    confidence: ranked.confidence,
    rationale: ranked.rationale,
    spam: ranked.spam,
    actRefusal: ranked.actRefusal,
    authVerdict: ranked.authVerdict,
    mailboxAddress: ranked.mailboxAddress,
    fromName: ranked.fromName,
    subject: ranked.subject,
    snippet: ranked.snippet,
    threadId: ranked.threadId,
    senderReason: ranked.senderReason,
    status: ranked.status,
  }).from(ranked).where(eq(ranked.rank, 1));
  // A sender page has at most one result per requested sender. Pending filing ranks by
  // letter instead, so a single sender can have many pending results.
  const rows = await (admitted !== undefined
    ? latest.orderBy(asc(ranked.messageId)).limit(admitted.limit)
    : senders !== undefined && !pendingLetters ? latest.limit(senders.length) : latest);

  return rows.map((r) => [r.sender, {
      id: r.id,
      messageId: r.messageId,
      destination: r.destination,
      confidence: r.confidence,
      rationale: r.status === SCREENER_REVIEW_STATUS ? null : r.rationale,
      spam: r.spam,
      actRefusal: r.actRefusal ?? null,
      authVerdict: r.authVerdict ?? null,
      mailboxAddress: r.mailboxAddress,
      fromName: r.fromName,
      subject: r.subject,
      snippet: r.snippet ?? "",
      threadId: r.threadId,
      ...readScreenerAdvice(r.senderReason ?? null),
      personalized: r.status === SCREENER_LEARNED_SUGGESTION_STATUS,
      ...(r.status === SCREENER_REVIEW_STATUS ? { review: true } : {}),
      ...(r.status === SCREENER_SUGGESTION_FAILED ? { failed: true } : {}),
  }]);
}

/**
 * Does this account hold advice about ONE sender? {@link screenerSuggestionsBySender} for a set of
 * one, so the identity rule has exactly one implementation.
 *
 * `sender` must already be lower-cased.
 */
export async function hasScreenerSuggestionForSender(
  db: Tx, accountId: string, sender: string,
): Promise<boolean> {
  const d = dialect(db);
  const rows = await d.exec(db, sql`select 1 where ${screenerSuggestedSenderExists(d, accountId, sql`${sender}`)}`);
  return rows.length > 0;
}
