import { and, asc, eq, getTableColumns, inArray, isNotNull, isNull, sql, type SQL, type Table } from "drizzle-orm";
import { foldersEnabled, userFolderById, type UserFolderRow } from "../folders.js";
import { ownSentReaderCopy } from "../sent-reader-audience.js";
import {
  asAuthVerdict, canonicalDestination, capSuggestion, draftBodyOverCeiling, ownedSenderName, resolveOhboxPolicy,
  senderDomainOf, reasonDetail, suggestionAdvice, type CheckedSuggestion,
} from "@trafficflow/core/mail";
import { isSharedProviderDomain } from "@trafficflow/core/rule-order";
import { profileRuleByOhmail, readProfileApplied, subjectHeadingOf } from "@trafficflow/core/adapters/organizer-profile";
import {
  accountSettings, autoReplyByUsWhere, awayReplies, mailboxes, mailboxProfileMirror, isOrganizerKind, readScreenerAdvice,
  invitationWithoutEventWhere, itipReplyHeaderWhere, listAddresses, heldForIdentitySql, senderIsDecidedSql,
  messages, folderState, messageBodies, messageStates, threads, routingDecisions, approvals, rules, drafts,
  tags, messageTags, messageInvitations, invitationFieldOf, changeLog, outboundSends,
  SCREENER_SUGGESTION_PROVENANCE, SCREENER_SUGGESTION_FAILED, SCREENER_LEARNED_SUGGESTION_STATUS, isScreenerActRefusal, rulesTheActWrote, pendingRefileFrom, refileOwed,
} from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import type {
  ApprovalDTO,
  DraftDTO,
  DraftStatus,
  EmailAddress,
  Folder,
  FolderDTO,
  MailboxProfileDTO,
  MailRecordKind,
  MessageDTO,
  MessageStateDTO,
  RoutingDecisionDTO,
  RuleDTO,
  ScreenerSuggestionDTO,
  SenderCheckDTO,
  SensitivityFlags,
  SettingsDTO,
  TagDTO,
  ThreadDTO,
  TriageState,
} from "@ohmail/wire";
import { draftContentRevision } from "../draft-revision.js";
import { deviceNumbers } from "../device-numbers.js";
import { bridgeTx, type Db } from "../context.js";

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/**
 * The row → DTO projections are EXPORTED, and that is the point. Every `materializeX` below is
 * "one `select` by id, then project". `SyncService.getChanges` needs the by-id half (it starts
 * from a `change_log` row); `getSnapshot` reads a whole table at once and must not pay one round
 * trip per row — a seeded account holds one rule per correspondent, thousands of them, the same
 * N+1 shape as the outage `materializeMessages` ended. So the projection is a separate, pure
 * function per type and the by-id reader calls it: both callers produce the identical DTO by
 * construction. A snapshot projecting its own rules would be a second definition of the wire
 * shape, drifting on the first field either side added.
 */
export function messageStateRowToDTO(r: typeof messageStates.$inferSelect): MessageStateDTO {
  return {
    messageId: r.messageId,
    state: r.state as TriageState,
    bubbleUpAt: iso(r.bubbleUpAt),
    setAt: r.setAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function routingDecisionRowToDTO(r: typeof routingDecisions.$inferSelect): RoutingDecisionDTO {
  return {
    id: r.id,
    accountId: r.accountId,
    messageId: r.messageId,
    inputProvenance: r.inputProvenance as RoutingDecisionDTO["inputProvenance"],
    matchedRuleId: r.matchedRuleId ?? null,
    destination: r.destination as Folder,
    confidence: r.confidence ?? null,
    rationale: r.rationale ?? null,
    spam: r.spam,
    status: r.status as RoutingDecisionDTO["status"],
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function approvalRowToDTO(a: typeof approvals.$inferSelect): ApprovalDTO {
  return {
    id: a.id,
    kind: a.kind as ApprovalDTO["kind"],
    messageId: a.messageId ?? null,
    proposed: { action: a.action, summary: a.summary, payload: a.payload ?? null },
    routingDecisionId: a.routingDecisionId ?? null,
    confidence: a.confidence ?? null,
    expiresAt: (iso(a.expiresAt) ?? a.createdAt.toISOString()),
    status: a.status as ApprovalDTO["status"],
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

/** `byOhmail` comes from {@link rulesTheActWrote} over the same rows; a single row defaults to a person's. */
export function ruleRowToDTO(r: typeof rules.$inferSelect, byOhmail = false): RuleDTO {
  return {
    id: r.id,
    kind: r.kind as RuleDTO["kind"],
    match: r.match,
    destination: r.destination as Folder,
    priority: r.priority,
    provenance: r.provenance as RuleDTO["provenance"],
    enabled: r.enabled,
    subjectContains: r.subjectContains ?? null,
    bodyContains: r.bodyContains ?? null,
    stats: { hits: r.hits, lastHitAt: iso(r.lastHitAt), demotions: r.demotions },
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    retro: {
      requestedAt: iso(r.retroRequestedAt), doneAt: iso(r.retroDoneAt),
      // Past its wait, a re-filing names the rule's own place: null reads as a walk a Change takes whole.
      from: (pendingRefileFrom(r) ?? (refileOwed(r) ? canonicalDestination(r.destination) : null)) as Folder | null,
    },
    byOhmail,
    ...(r.personDecidedAt != null ? { personDecided: true as const } : {}),
    ...(r.admittedThreadId != null ? { admittedThreadId: r.admittedThreadId } : {}),
  };
}

export function draftRowToDTO(d: typeof drafts.$inferSelect): DraftDTO {
  return {
    id: d.id,
    mailboxId: d.mailboxId,
    threadId: d.threadId ?? null,
    inReplyToMessageId: d.inReplyToMessageId ?? null,
    forwardOfMessageId: d.forwardOfMessageId ?? null,
    forwardParts: d.forwardOfMessageId ? d.forwardParts ?? null : null,
    ...(d.forwardSources != null ? { forwardSources: d.forwardSources } : {}),
    ...(d.replyAlternate && d.status !== "sent" ? { replyAlternate: d.replyAlternate } : {}),
    ...(d.status === "draft" && d.attachmentNames != null ? { attachmentNames: d.attachmentNames } : {}),
    subject: d.subject,
    body: d.body,
    html: d.html ?? null,
    to: (d.to as EmailAddress[]) ?? [],
    cc: (d.cc as EmailAddress[]) ?? [],
    bcc: (d.bcc as EmailAddress[]) ?? [],
    rationale: d.rationale ?? null,
    status: d.status as DraftStatus,
    // The appointment (mail 0077). `send_key` deliberately stays OFF the DTO: it is the send's
    // Idempotency-Key, and handing it to clients would let one replay a reservation it never made.
    sendAt: d.sendAt ? d.sendAt.toISOString() : null,
    sendError: d.sendError ?? null,
    // Mail 0179: only where an appointment carried files (the desktop's store), so no server row changes.
    ...(d.sendFiles > 0 ? { sendFiles: d.sendFiles } : {}),
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
    // WHICH VERSION OF THIS DRAFT THE READER IS HOLDING — see `draftContentRevision`. Carried
    // back on the send so a row another window rewrote under the press is refused rather than
    // delivered. Derived from the WHOLE row, which is why the bounded page below keeps it while
    // dropping the body: the client vouches for the row, never for the projection.
    contentRevision: draftContentRevision(d),
  };
}

/**
 * The draft as a BOUNDED PAGE may carry it — `draftRowToDTO` with one thing taken away.
 *
 * Page 1 emits every draft the account holds and nothing there bounds their bytes. A body past
 * `DRAFT_BODY_MAX_BYTES` goes as `null` plus its reason, never shortened: a client cannot tell a
 * truncation from the text and its autosave would write the shortening back (`draftBodyKnown` is
 * the client rule that makes `null` safe). A tripwire — the write door refuses an oversized body,
 * so only a pre-ceiling row takes this arm. It WRAPS the single-row projection, which stays whole:
 * `GET /drafts/:id` is how such a draft is opened and cut down.
 */
export function draftRowToSnapshotDTO(d: typeof drafts.$inferSelect): DraftDTO {
  const dto = draftRowToDTO(d);
  /**
   * A DRAFT THAT HAS ALREADY GONE CARRIES NO TEXT ONTO A BOOTSTRAP. Both encodings, because a
   * `multipart/alternative` is one message: leaving the `html` would carry the same words at the
   * same size under another key. The ROW stays whole — the sent list is a surface a person reads
   * offline and the address book learns its recipients from these rows — and the text is one
   * `GET /drafts/:id` away, exactly as a message body is.
   *
   * First, so it wins over the ceiling arm: both answer `null` and this reason is the more
   * specific one. A sent draft over the ceiling is a sent draft.
   */
  if (d.status === "sent") return { ...dto, body: null, html: null, bodyOmitted: "sent" };
  if (dto.body === null || !draftBodyOverCeiling(dto.body)) return dto;
  return { ...dto, body: null, bodyOmitted: "over_ceiling" };
}

/**
 * The draft as a page carries it when the ROW ITSELF outweighs the transport.
 *
 * `body` has a ceiling and `html` a database CHECK; `rationale` and the recipient lists have
 * neither, so a stored row can outweigh one frame while every documented limit holds — and the
 * page it rides then refuses whole. Withheld, not dropped: the row still LISTS with its subject
 * and dates, and the client fetches the text by id as it does for `over_ceiling`. All three
 * free-text fields go together, because leaving `html` carries the same words under another key
 * and leaving `rationale` leaves the very bytes that made the row too heavy.
 */
export function draftRowWithheldDTO(dto: DraftDTO): DraftDTO {
  const { replyAlternate: _alternate, ...rest } = dto;
  return { ...rest, body: null, html: null, rationale: null, bodyOmitted: "over_page_budget" };
}

export function tagRowToDTO(t: typeof tags.$inferSelect): TagDTO {
  return {
    id: t.id,
    name: t.name,
    hue: t.hue,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

/**
 * ONE message row → its DTO. Pure: every read has already happened. Extracted so the single-id
 * path and the batch path cannot drift — they used to be one function, and the cost hid in
 * `SyncService`, which called it once per `change_log` row: three sequential round trips per
 * message, 1 500 for a 500-row page, pushing the first page past the function timeout so the
 * client received NOTHING — on a large mailbox every view rendered empty. EXPORTED so the
 * sensitivity projection can be watched directly rather than only through a database round trip:
 * `sensitive` decides whether a client renders a message's text AT ALL, too consequential to be
 * reachable only through a fixture.
 */
/**
 * 48 hours: wide enough that no time-zone spelling, DST shift or ordinarily delayed delivery
 * (greylisting, a provider outage, a weekend retry queue) ever trips it — those live in minutes
 * to hours. A `Date:` further than this from a KNOWN arrival is not "when this mail happened":
 * calendar systems stamp an event's creation era, forwards and re-sends carry the original's
 * date, and a stranger writes whatever they like. Position follows arrival then; the header is
 * still what every surface SHOWS, unless it is later than the sort instant (`messageDisplayTime`).
 */
export const SORT_TOLERANCE_MS = 48 * 60 * 60 * 1000;

/**
 * The row's sorting instant — {@link MessageDTO.sortAt}. `undefined` when arrival was never
 * recorded (rows before mail 0119): the header keeps deciding, exactly the pre-field order.
 * With a known arrival: the header while it lies at or before the arrival and within
 * {@link SORT_TOLERANCE_MS} of it (the sender's finer, meaningful instant), else the arrival
 * itself. A header after its arrival is a lie outright (no letter is written after it arrived,
 * the IMAP adapter's own `arrivalKey` rule); a months-old one is a calendar stamp or a re-send.
 * Pure and exported so the clamp is watchable without a database round trip.
 */
export function sortAtOf(date: Date | null | undefined, arrivedAt: Date | null | undefined): string | undefined {
  // `== null`: a hand-built row (several direct-projection tests) leaves the field ABSENT, and
  // absent must mean exactly what NULL means — "arrival not recorded", never a throw.
  if (arrivedAt == null || Number.isNaN(arrivedAt.getTime())) return undefined;
  if (date == null || Number.isNaN(date.getTime())) return arrivedAt.toISOString();
  const behind = arrivedAt.getTime() - date.getTime();
  return behind >= 0 && behind <= SORT_TOLERANCE_MS
    ? date.toISOString()
    : arrivedAt.toISOString();
}

/**
 * `messages.sender_check` on the wire: `'impersonation'` → the fact, `'none'` → `null`, NULL (never
 * checked) → nothing. Below a claim, an address at a brand's own domain whose provider did not
 * confirm the sender (any verdict but `pass`, NULL included) reads `unverified`: derived here from
 * the two columns, never stored, and named as the address names itself (`ownedSenderName`: the
 * brand, or a government's umbrella domain, which names no one office). Whether the address is at a
 * shared provider is read here, off the one list; whether a list posts as it (`list`, mail 0150) is
 * the batch's answer. `held` is the gate's own mark (`unconfirmed_hold`, mail 0176).
 */
function senderCheckOf(
  value: string | null, brand: string | null, fromAddress: string, by: string | null | undefined, list: boolean,
  authVerdict: string | null, held: boolean,
): { senderCheck?: SenderCheckDTO | null } {
  const owned = value === "impersonation" || (!held && asAuthVerdict(authVerdict) === "pass") ? undefined : ownedSenderName(fromAddress);
  if (owned !== undefined) {
    return {
      senderCheck: {
        reason: "unverified", brand: owned, domainShared: false,
        ...(list ? { list: true as const } : {}),
        // The column under the line, for a press: only a checked-clean row moves on another's press.
        ...(value === "none" ? {} : { unchecked: true as const }),
        ...(held ? { held: true as const } : {}),
      },
    };
  }
  if (value === "none") return { senderCheck: null };
  if (value !== "impersonation") return {};
  return {
    senderCheck: {
      reason: "impersonation", brand: brand ?? "",
      domainShared: isSharedProviderDomain(senderDomainOf(fromAddress)),
      // Who wrote it (mail 0149); a NULL column is absent, the reading an older server gives.
      ...(by === "ingest" || by === "backfill" ? { by } : {}),
      ...(list ? { list: true as const } : {}),
      // Held for want of confirmation as well (mail 0176): dated as such, as `heldClaimInsideSql` dates it.
      ...(held ? { held: true as const } : {}),
    },
  };
}

export function messageRowToDTO(
  m: typeof messages.$inferSelect,
  fs: typeof folderState.$inferSelect | undefined,
  st: typeof messageStates.$inferSelect | undefined,
  labels: readonly string[] | undefined,
  /**
   * TRUE ⇒ the away responder sent this, decided by `autoReplyByUsWhere` in the batch below.
   *
   * A FIFTH PARAMETER rather than a field derived here, because the fact is not on the row: it
   * needs the `away_replies` ledger and the message's stored headers, and this function is pure
   * so that the snapshot and the delta cannot project a message differently. Omitted (the
   * direct-projection tests, and any caller that has not asked) ⇒ the key is ABSENT from the DTO,
   * which the wire contract reads as "not known" — see `MessageDTO.autoReplyByUs`.
   */
  autoReplyByUs?: boolean,
  /**
   * WHEN THE AWAY RESPONDER ANSWERED THIS MESSAGE, or `null` — the ORIGINAL's stamp, decided by
   * the `away_replies` read in the batch below.
   *
   * A SIXTH PARAMETER for the fifth's reason and not a field derived here: the fact lives in a
   * ledger this row has no column for. Omitted (the direct-projection tests, and any caller
   * that has not asked) ⇒ the key is ABSENT from the DTO, which the wire contract reads as "not
   * known" and every consumer must render exactly like `null` — see `MessageDTO.awayRepliedAt`.
   */
  awayRepliedAt?: string | null,
  /**
   * TRUE ⇒ a meeting invitation whose event we cannot show, decided by `invitationWithoutEventWhere`
   * in the batch below. A SEVENTH PARAMETER for the fifth's reason: the fact needs the stored
   * headers and parts, and this function is pure. Omitted ⇒ the key is ABSENT from the DTO.
   */
  invitationWithoutEvent?: boolean,
  /**
   * TRUE ⇒ the message declares `method=REPLY` (its top-level `Content-Type` or a calendar part's
   * stored type), decided by `itipReplyHeaderWhere`
   * in the batch below. An EIGHTH PARAMETER for the seventh's reason. Omitted ⇒ key ABSENT.
   */
  itipReplyHeader?: boolean,
  /**
   * TRUE ⇒ a claim from an address a list posts as (mail 0150), decided by the `list_addresses`
   * read in the batch below, for an impersonation row only. A NINTH PARAMETER for the fifth's
   * reason. Omitted ⇒ false: the fact carries no `list`.
   */
  listAddress?: boolean,
  /**
   * THE INVITATION THE LETTER CARRIES (mail 0204), from the `message_invitations` row the batch
   * below joins. A TENTH PARAMETER for the fifth's reason. Undefined (no row, or a caller that did
   * not ask) ⇒ the key is ABSENT, never null: `MessageDTO.invitation`.
   */
  invitation?: MessageDTO["invitation"],
  /** When a move last filed the letter into the Ohbox; undefined ⇒ the key is ABSENT (nothing moved it there). */
  filedInAt?: string,
  loadedRemoteContent?: boolean,
): MessageDTO {
  const loc = (m.nativeLocator as { folder?: string } | null) ?? null;
  const folder = (fs?.desiredFolder ?? loc?.folder ?? "INBOX") as Folder;
  const category = (m.sensitivityCategory as SensitivityFlags["category"]) ?? null;
  const sortAt = sortAtOf(m.date, m.arrivedAt);
  /**
   * `sensitive` is the POSITIVE match, and only the positive match. Core owns the definition:
   * `sensitive = category !== null`; `no_ai`/`no_kb` fail CLOSED on the whole INDETERMINATE
   * bucket — ordinary mail we declined to show a model. This line used to OR all five flags, and
   * the client treats the field as "render no text at all": `isProtectedMessage` reads
   * `sensitivity.sensitive` alone, `hydrateBody` refuses the body, the mirror purges any it held.
   * The OR was a strict superset of the categorised set, so everything in the difference was
   * unreadable in the worst way — no request to wait for, "Loading the full message…" for ever.
   * The dropped flags remain on the DTO below, readable by name.
   */
  const sensitivity: SensitivityFlags = {
    sensitive: category !== null,
    category,
    no_ai: m.noAi, no_forward: m.noForward, no_kb: m.noKb, priority: m.priority,
  };

  const identity = senderCheckOf(
    m.senderCheck, m.senderCheckBrand, m.fromAddress, m.senderCheckBy, listAddress === true, m.authVerdict,
    m.unconfirmedHold === true,
  );
  return {
    id: m.id,
    accountId: m.accountId,
    mailboxId: m.mailboxId,
    threadId: m.threadId ?? null,
    messageIdHeader: m.messageIdHeader ?? null,
    subject: m.subject,
    // `?? null` — a row written before mail 0057 has no name on record, and the reader falls
    // back to the address, exactly as it rendered before the column existed. This literal was
    // `name: null` for every message for its whole life; the name was parsed at ingest and
    // dropped for want of a column.
    from: { name: m.fromName ?? null, address: m.fromAddress },
    to: (m.toAddresses as EmailAddress[]) ?? [],
    cc: (m.ccAddresses as EmailAddress[]) ?? [],
    date: iso(m.date),
    // Spread-in so a row with no recorded arrival yields a DTO with the key ABSENT, not
    // present-and-undefined — the `autoReplyByUs` rule: absent reads "the header decides".
    ...(sortAt === undefined ? {} : { sortAt }),
    // The arrival, projected on EVERY message the API emits for `lastReadAt`'s reason — the
    // cutline reads it wherever a mirror was built, and a page that omitted it would retire a
    // sender the count keeps. `created_at` is NOT NULL on both stores, so this never manufactures
    // an instant: it is the moment the mailbox recorded the message.
    arrivedAt: m.createdAt.toISOString(),
    folder,
    snippet: m.snippet,
    unread: m.unread,
    // ONE projection, so read state and the open read reach the client by every route it can
    // arrive on: the list, the single read, the delta feed and the bootstrap snapshot all render a
    // message row through this function. A second projection for any one of them is how a mirror
    // ends up placing one page differently from the next.
    lastReadAt: iso(m.lastReadAt),
    openReadAt: iso(m.openReadAt),
    ...(filedInAt === undefined ? {} : { filedInAt }),
    hasAttachments: m.hasAttachments,
    attachmentCount: m.attachmentCount,
    sensitivity,
    triage: st ? messageStateRowToDTO(st) : null,
    // The tag ids on this message. This was a hardcoded `[]` in an early build until the tags
    // backend landed, which is what made the built tag UI inert in production: the
    // client filters `tags` by `m.labels.includes(tag.id)`, so an always-empty array meant no
    // message ever carried a tag no matter what the user clicked. `undefined` (the caller did
    // not fetch assignments) and "no assignments" both flatten to `[]` here, because the wire
    // contract has no third state and a missing array would crash `tagsOfMessage`.
    labels: labels ? [...labels] : [],
    remoteContent: loadedRemoteContent ? "loaded" : "none",
    updatedAt: m.updatedAt.toISOString(),
    // On the row, so every projection carries it; a word from the other vocabulary reads `null`.
    authVerdict: asAuthVerdict(m.authVerdict),
    // The identity fact, spread-in: a NULL column (never checked) leaves the key ABSENT.
    ...identity,
    ...(m.unconfirmedHold === true && identity.senderCheck?.held !== true ? { unconfirmedHold: true as const } : {}),
    // A placement somebody decided — a person, or the gate's admission of an answer — keeps the key.
    ...(fs?.decidedAt != null ? { placeDecided: true as const } : {}),
    // Spread-in rather than a plain `autoReplyByUs:` so an un-asked caller yields a DTO with the
    // key ABSENT, not present-and-undefined. The two are the same in TypeScript and different
    // over JSON, and "this server does not know" must look exactly like "this server predates
    // the field" — which is what makes the client's `!== true` test correct for both.
    ...(autoReplyByUs === undefined ? {} : { autoReplyByUs }),
    // Spread-in for `autoReplyByUs`'s reason, and the same distinction: absent is "this server
    // does not know", `null` is "it was asked and the responder never answered this message".
    // Both render nothing, which is what makes absent safe for a client older than the field.
    ...(awayRepliedAt === undefined ? {} : { awayRepliedAt }),
    // Spread-in for `autoReplyByUs`'s reason: absent must look exactly like "this server predates
    // the field", which is what makes the consumers' `=== true` test correct for both.
    ...(invitationWithoutEvent === undefined ? {} : { invitationWithoutEvent }),
    ...(itipReplyHeader === undefined ? {} : { itipReplyHeader }),
    // Mail 0164: the mail server holds no copy ohmail knows of; the mirror's is the only one.
    ...(m.serverMissingAt != null ? { missingOnServer: true as const } : {}),
    // Mail 0204: spread-in, so a letter without an invitation carries no key at all.
    ...(invitation === undefined ? {} : { invitation }),
  };
}

/**
 * Materialize MANY messages in ONE statement, whatever the count: the row, its folder and triage
 * state, its tags, the away answer and the three flags, joined on the account-scoped `messages`
 * row. One round trip, because production pays one per statement (`search-materialize.test.ts`
 * pins it). `accountId` is on the `messages` predicate; `message_tags` and `away_replies` also
 * filter their own `account_id`. A soft-deleted row materializes as ABSENT by default: an update
 * emitted after a delete used to re-materialize the DTO, and on a stale resume it SUPERSEDED the
 * delete tombstone. `deleted: "include"` is the receipt reader only; nothing that feeds a mirror
 * may pass it.
 */
export interface MaterializeMessagesOpts {
  /** Default `"omit"` — the living-view rule. See the header before passing `"include"`. */
  deleted?: "omit" | "include";
  /** Told how long the rows took to become DTOs, in ms, once they have (a search's `dto` phase). */
  onDto?: (ms: number) => void;
}

/**
 * A page whose rows this read joins in, so the rows and their DTOs are one statement: `rows`
 * answers `id` and the named `keys` at most once per id; `order` is over `p.<key>` and the
 * `messages` columns, and the answer comes back in it.
 */
export interface MaterializeSource {
  readonly rows: SQL;
  readonly keys: readonly string[];
  readonly order: SQL;
}

/** One materialized message and, for a joined page, its source row's keys in `keys` order. */
export interface MaterializedRow { readonly dto: MessageDTO; readonly keys: readonly unknown[] }

export async function materializeMessages(
  db: Db, accountId: string, ids: readonly string[], opts: MaterializeMessagesOpts = {},
): Promise<Map<string, MessageDTO>> {
  const out = new Map<string, MessageDTO>();
  if (ids.length === 0) return out;
  for (const r of await materializeRows(db, accountId, { ids: [...new Set(ids)] }, opts)) out.set(r.dto.id, r.dto);
  return out;
}

/** The DTOs of a joined page, in its `order` — the search page's rows and their DTOs at once. */
export function materializePage(
  db: Db, accountId: string, source: MaterializeSource, opts: Pick<MaterializeMessagesOpts, "onDto"> = {},
): Promise<MaterializedRow[]> {
  return materializeRows(db, accountId, { source }, opts);
}

/** Each key becomes a quoted identifier drizzle 0.36 does not escape: only a plain one is admitted. */
export function assertIdentifierKeys(keys: readonly string[]): void {
  for (const k of keys) {
    if (!/^[a-z_][a-z0-9_]*$/.test(k)) throw new Error(`materialize: key ${JSON.stringify(k).slice(0, 40)} is not an identifier`);
  }
}

async function materializeRows(
  db: Db, accountId: string,
  scope: { ids: readonly string[] } | { source: MaterializeSource },
  opts: MaterializeMessagesOpts,
): Promise<MaterializedRow[]> {
  const source = "source" in scope ? scope.source : null;
  assertIdentifierKeys(source?.keys ?? []);
  const d = dialect(db);
  const keyFields = Object.fromEntries((source?.keys ?? []).map((k, i) => [`k${i}`, sql`p.${sql.identifier(k)}`.as(`p_${k}`)]));
  /**
   * THE THREE FLAGS as columns of the same row — the auto-reply flag and the two calendar facts,
   * each asked on the account-scoped row, on BOTH paths: the receipt reader (`deleted:
   * "include"`) carries them too, so `MessageService.delete`'s echo cannot disagree with the row
   * the client already holds. One store answers a boolean and the other 0/1, normalised below.
   */
  // Order invitation metadata first. The outer limit stops probing letter rows as soon as
  // it finds a live revision. Without the subquery boundary, every older letter is read.
  type PreviousInvitation = { start: string | null; startsAt: string | number | null };
  const previousInvitation = sql<PreviousInvitation | string | null>`
    case when ${messageInvitations.hostedDetails} is null
      and ${messageInvitations.method} = 'REQUEST' and ${messageInvitations.sequence} > 0 then (
      select ${d.jsonObject({ start: sql`prior.start_raw`, startsAt: sql`prior.starts_at` })}
      from (
        select earlier.message_id, earlier.start_raw, earlier.starts_at, earlier.sequence, earlier.stamped_at
        from ${messageInvitations} earlier
        where earlier.account_id = ${d.castUuid(accountId)}
          and earlier.mailbox_id = ${messageInvitations.mailboxId}
          and earlier.uid = ${messageInvitations.uid} and earlier.recurrence_id = ${messageInvitations.recurrenceId}
          and lower(earlier.organizer) = lower(${messageInvitations.organizer})
          and earlier.method = 'REQUEST' and earlier.sequence < ${messageInvitations.sequence}
        order by earlier.sequence desc, earlier.stamped_at desc, earlier.message_id
        ${d.name === "pg" ? sql`offset 0` : sql`limit -1 offset 0`}
      ) prior
      where case when exists (
        select 1 from ${messages} letter
        where letter.account_id = ${d.castUuid(accountId)} and letter.id = prior.message_id and letter.deleted_at is null
      ) then true else false end
      order by prior.sequence desc, prior.stamped_at desc, prior.message_id
      limit 1
    ) end`;
  // MIME bytes omit Bcc. Older completed sends can still use the same mailbox's finished draft.
  const sentBcc = sql`case when ${ownSentReaderCopy()} then (
    select coalesce(${outboundSends.sentBcc}->'recipients', ${drafts.bcc}) from ${outboundSends}
    left join ${drafts} on ${drafts.id} = ${outboundSends.draftId}
      and ${drafts.accountId} = ${messages.accountId}
      and ${drafts.mailboxId} = ${messages.mailboxId}
      and ${drafts.status} = 'sent'
    where ${outboundSends.accountId} = ${messages.accountId}
      and ${outboundSends.mintedMessageId} = '<' || ${messages.messageIdHeader} || '>'
      and ${outboundSends.status} = 'sent'
      and (${outboundSends.sentBcc}->>'mailboxId' = cast(${messages.mailboxId} as text)
        or (${outboundSends.sentBcc} is null and ${drafts.id} is not null))
    limit 1
  ) end`.mapWith(drafts.bcc).as("sent_bcc");
  const fields = {
    m: messages,
    sentBcc,
    fs: prefixed(folderState, "fs"),
    st: prefixed(messageStates, "st"),
    inv: prefixed(messageInvitations, "inv"),
    previousInvitation: previousInvitation.as("inv_previous"),
    tagId: sql<string | null>`${messageTags.tagId}`.as("mt_tag_id"),
    loadedRemoteContent: sql`${messageBodies.loadedRemoteContent}`
      .mapWith(messageBodies.loadedRemoteContent).as("mb_loaded_remote_content"),
    awaySentAt: sql`${awayReplies.sentAt}`.mapWith(awayReplies.sentAt).as("ar_sent_at"),
    /* When a move last filed the letter into the Ohbox: the move-to-INBOX change rows, which the retention pass
       never compacts, read through their partial index (`change_log_move_to_inbox_idx`). Repeat placements do not count. */
    filedInAt: sql`(select max(cl.created_at) from ${changeLog} cl
      where cl.account_id = ${messages.accountId} and cl.entity_id = ${messages.id}
        and cl.entity_type = 'message' and cl.op = 'move' and cl.meta ->> 'to' = 'INBOX'
        and cl.meta ->> 'from' <> 'INBOX')`
      .mapWith(changeLog.createdAt).as("m_filed_in"),
    autoReply: sql<unknown>`case when ${autoReplyByUsWhere(d, {
      accountId: d.castUuid(accountId),
      id: sql`${messages.id}`,
      fromAddress: sql`${messages.fromAddress}`,
      messageIdHeader: sql`${messages.messageIdHeader}`,
    })} then 1 else 0 end`.as("m_auto_reply"),
    invitation: sql`${invitationWithoutEventWhere(d, { id: sql`${messages.id}`, accountId: sql`${messages.accountId}` })}`.as("m_invitation"),
    itipReply: sql`${itipReplyHeaderWhere(d, { id: sql`${messages.id}`, accountId: sql`${messages.accountId}` })}`.as("m_itip_reply"),
    // A claim from a list address (mail 0150): one primary-key probe, asked of held claims only.
    listAddress: sql<unknown>`case when ${heldForIdentitySql({ senderCheck: messages.senderCheck, unconfirmed: messages.unconfirmedHold })} and exists (
      select 1 from ${listAddresses} la
       where la.account_id = ${messages.accountId} and la.address = lower(${messages.fromAddress})
    ) then 1 else 0 end`.as("m_list_address"),
    ...keyFields,
  };
  type Row = {
    m: typeof messages.$inferSelect; fs: typeof folderState.$inferSelect;
    st: typeof messageStates.$inferSelect; inv: typeof messageInvitations.$inferSelect; tagId: string | null;
    previousInvitation: PreviousInvitation | string | null;
    loadedRemoteContent: boolean | null;
    sentBcc: EmailAddress[] | null;
    awaySentAt: Date | null; filedInAt: Date | null; autoReply: unknown; invitation: unknown; itipReply: unknown; listAddress: unknown;
  } & Record<string, unknown>;
  // Dynamic: the page join is present only for a joined page. Every join is 1:1 but the tags.
  // scoped-by: the `.where` below carries `eq(messages.accountId, accountId)`; every join keys on this row
  const base = (db.select(fields).from(messages) as unknown as { $dynamic: () => DynamicSelect }).$dynamic();
  const q = (source ? base.innerJoin(sql`(${source.rows}) p`, sql`p.id = ${messages.id}`) : base)
    .leftJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, accountId)))
    .leftJoin(folderState, eq(folderState.messageId, messages.id))
    .leftJoin(messageStates, eq(messageStates.messageId, messages.id))
    .leftJoin(messageBodies, and(eq(messageBodies.messageId, messages.id), eq(messageBodies.accountId, accountId)))
    // The invitation the letter carries (mail 0204): its key is `(account_id, message_id)`, one row at most.
    .leftJoin(messageInvitations, and(eq(messageInvitations.messageId, messages.id), eq(messageInvitations.accountId, accountId)))
    .leftJoin(messageTags, and(eq(messageTags.messageId, messages.id), eq(messageTags.accountId, accountId)))
    /**
     * The away answer stamp, on the ORIGINAL: `outcome in ('sent','unverified')` — "the claim is
     * kept and no second reply will ever be offered". `isNotNull(sent_at)` is a NARROWING, not a
     * second guard: `iso()` answers `null` for a null instant. The ledger's UNIQUE on
     * `(account_id, message_id)` is why this join cannot fan out.
     */
    .leftJoin(awayReplies, and(
      eq(awayReplies.messageId, messages.id), eq(awayReplies.accountId, accountId),
      inArray(awayReplies.outcome, ["sent", "unverified"]), isNotNull(awayReplies.sentAt),
    ))
    .where(and(
      ...("ids" in scope ? [inArray(messages.id, [...scope.ids])] : []),
      eq(messages.accountId, accountId),
      ...(opts.deleted === "include" ? [] : [isNull(messages.deletedAt)]),
    ))
    .orderBy(source ? source.order : sql`${messages.id}`, sql`${messageTags.createdAt}`, sql`${messageTags.tagId}`);
  const rows = (await q) as Row[];
  const dto0 = opts.onDto === undefined ? 0 : performance.now();

  const isYes = (v: unknown): boolean => v === true || v === 1;
  const byId = new Map<string, { row: Row; tags: string[] }>();
  for (const r of rows) {
    const seen = byId.get(r.m.id);
    if (!seen) byId.set(r.m.id, { row: r, tags: r.tagId === null ? [] : [r.tagId] });
    else if (r.tagId !== null && !seen.tags.includes(r.tagId)) seen.tags.push(r.tagId);
  }
  const out: MaterializedRow[] = [];
  for (const { row: r, tags: labels } of byId.values()) {
    const invitation = r.inv?.messageId == null ? undefined : invitationFieldOf(r.inv);
    // SQLite returns the object as text and stores the instant in milliseconds.
    const previous = typeof r.previousInvitation === "string"
      ? JSON.parse(r.previousInvitation) as PreviousInvitation : r.previousInvitation;
    if (invitation && previous !== null && (previous.start !== null || previous.startsAt !== null)) {
      invitation.previous = {
        start: previous.start,
        startsAt: previous.startsAt === null ? null : new Date(previous.startsAt).toISOString(),
      };
    }
    const dto = messageRowToDTO(
      // A side row the left join did not find comes back as columns that are all null.
      r.m, r.fs?.id == null ? undefined : r.fs, r.st?.id == null ? undefined : r.st, labels, isYes(r.autoReply),
      // `?? null` and never `undefined`: the batch ASKED, so "no ledger row" is a known answer
      // and says so on the wire. Absent is reserved for a caller that did not ask.
      iso(r.awaySentAt),
      isYes(r.invitation),
      isYes(r.itipReply),
      isYes(r.listAddress),
      invitation,
      iso(r.filedInAt) ?? undefined,
      isYes(r.loadedRemoteContent),
    );
    out.push({
      dto: r.sentBcc?.length ? { ...dto, sentBcc: r.sentBcc } : dto,
      keys: (source?.keys ?? []).map((_, i) => r[`k${i}`]),
    });
  }
  opts.onDto?.(performance.now() - dto0);
  return out;
}

/**
 * A joined table's columns each under its own name (`fs_id`, `st_id`, …), decoded by the column:
 * the device store reads columns BY NAME and refuses two of one name, which every side table's
 * `id` and `updated_at` would be beside the message's own.
 */
function prefixed<T extends Table>(table: T, prefix: string): Record<string, SQL.Aliased> {
  return Object.fromEntries(Object.entries(getTableColumns(table)).map(([key, column]) =>
    [key, sql`${column}`.mapWith(column).as(`${prefix}_${column.name}`)]));
}

/** The dynamic select the materializing read builds, as far as it uses it. */
interface DynamicSelect {
  innerJoin: (t: SQL, on: SQL) => DynamicSelect;
  leftJoin: (t: unknown, on: SQL | undefined) => DynamicSelect;
  where: (w: SQL | undefined) => DynamicSelect;
  orderBy: (...o: SQL[]) => PromiseLike<unknown[]>;
}

/**
 * The same one statement as {@link materializeMessages}, in the caller's order.
 * `materializeMessages` is keyed by id and says nothing about sequence — right for `getChanges`,
 * whose `change_log` page carries the order. A snapshot page IS an ordered window (newest first,
 * keyset-paged), so it needs the DTOs back in the order it asked. Ids the account does not own
 * are absent from the map and simply skipped, preserving the batch's account filter rather than
 * re-implementing it. `opts` passes straight through, so a caller that owes its reader a
 * just-written row keeps the receipt reader's `deleted: "include"` while paying one page of round
 * trips.
 */
export async function materializeMessagesInOrder(
  db: Db, accountId: string, ids: readonly string[], opts: MaterializeMessagesOpts = {},
): Promise<MessageDTO[]> {
  const byId = await materializeMessages(db, accountId, ids, opts);
  const out: MessageDTO[] = [];
  for (const id of ids) {
    const dto = byId.get(id);
    if (dto) out.push(dto);
  }
  return out;
}

export async function materializeMessage(db: Db, accountId: string, id: string): Promise<MessageDTO | null> {
  // `include`: the singular is the RECEIPT reader — every caller is a route echoing the row it
  // just wrote, and one of them (`MessageService.delete`) has just stamped `deleted_at` on it.
  // The living-view rule is the batch's default; see the header above.
  return (await materializeMessages(db, accountId, [id], { deleted: "include" })).get(id) ?? null;
}

export async function materializeMessageState(db: Db, accountId: string, id: string): Promise<MessageStateDTO | null> {
  const [st] = await db.select().from(messageStates)
    .where(and(eq(messageStates.id, id), eq(messageStates.accountId, accountId))).limit(1);
  return st ? messageStateRowToDTO(st) : null;
}

/**
 * The batched small-state readers — one query per TYPE, not one per ROW. `getChanges` used to
 * route every non-message/thread/folder change through the per-id readers, one sequential round
 * trip each: invisible on a steady-state page, dominant on a BACKLOG page — measured on the live
 * serverless path, a 500-row page carrying 38 `message_state`/`draft` changes spent ~680 ms of
 * its 1,084 ms p50 in that loop, ~18 ms per row. Same fix as `materializeMessages`, for the
 * remaining volume types: one `inArray` read per type present on the page, projected by the SAME
 * `xRowToDTO` the per-id reader uses, so the paths cannot drift. Account scoping is on every
 * predicate; an id the account does not own is absent from the map — a delete tombstone.
 */
export async function materializeMessageStates(
  db: Db, accountId: string, ids: readonly string[],
): Promise<Map<string, MessageStateDTO>> {
  const out = new Map<string, MessageStateDTO>();
  if (ids.length === 0) return out;
  const rows = await db.select().from(messageStates)
    .where(and(inArray(messageStates.id, [...new Set(ids)]), eq(messageStates.accountId, accountId)));
  for (const r of rows) out.set(r.id, messageStateRowToDTO(r));
  return out;
}

export async function materializeRoutingDecisions(
  db: Db, accountId: string, ids: readonly string[],
): Promise<Map<string, RoutingDecisionDTO>> {
  const out = new Map<string, RoutingDecisionDTO>();
  if (ids.length === 0) return out;
  const rows = await db.select().from(routingDecisions)
    .where(and(inArray(routingDecisions.id, [...new Set(ids)]), eq(routingDecisions.accountId, accountId)));
  for (const r of rows) out.set(r.id, routingDecisionRowToDTO(r));
  return out;
}

export async function materializeApprovals(
  db: Db, accountId: string, ids: readonly string[],
): Promise<Map<string, ApprovalDTO>> {
  const out = new Map<string, ApprovalDTO>();
  if (ids.length === 0) return out;
  const rows = await db.select().from(approvals)
    .where(and(inArray(approvals.id, [...new Set(ids)]), eq(approvals.accountId, accountId)));
  for (const r of rows) out.set(r.id, approvalRowToDTO(r));
  return out;
}

/**
 * One change per CHILD row of the messages on a page — three queries, whatever the page holds.
 * `message_state`, a pending `routing_decision` and an `approval` all describe a message, so the
 * snapshot reads them BY PARENT rather than by account: at most `limit` parents is at most
 * `limit` children, and a child can never be delivered without the row it describes. Keyed on
 * `messageId`, not the child's own id — what separates this from the readers above, which
 * re-materialize a `change_log` row by entity id. A DECIDED routing decision is history and stays
 * out: the delta carries a decision's outcome. `accountId` is on every predicate beside the
 * `messageId` filter, belt and braces: a page naming another account's message must fail closed.
 */
export interface MessageChildChange {
  type: "message_state" | "routing_decision" | "approval";
  id: string;
  entity: MessageStateDTO | RoutingDecisionDTO | ApprovalDTO;
  updatedAt: string;
}

export async function materializeMessageChildren(
  db: Db, accountId: string, messageIds: readonly string[],
): Promise<MessageChildChange[]> {
  const out: MessageChildChange[] = [];
  if (messageIds.length === 0) return out;
  const ids = [...new Set(messageIds)];

  const stateRows = await db.select().from(messageStates)
    .where(and(eq(messageStates.accountId, accountId), inArray(messageStates.messageId, ids)));
  for (const s of stateRows) {
    out.push({
      type: "message_state", id: s.id, entity: messageStateRowToDTO(s),
      updatedAt: s.updatedAt.toISOString(),
    });
  }

  const decisionRows = await db.select().from(routingDecisions).where(and(
    eq(routingDecisions.accountId, accountId),
    eq(routingDecisions.status, "pending_approval"),
    inArray(routingDecisions.messageId, ids),
  ));
  for (const d of decisionRows) {
    out.push({
      type: "routing_decision", id: d.id, entity: routingDecisionRowToDTO(d),
      updatedAt: d.updatedAt.toISOString(),
    });
  }

  const approvalRows = await db.select().from(approvals)
    .where(and(eq(approvals.accountId, accountId), inArray(approvals.messageId, ids)));
  for (const a of approvalRows) {
    out.push({
      type: "approval", id: a.id, entity: approvalRowToDTO(a),
      updatedAt: a.updatedAt.toISOString(),
    });
  }

  return out;
}

export async function materializeRules(
  db: Db, accountId: string, ids: readonly string[],
): Promise<Map<string, RuleDTO>> {
  const out = new Map<string, RuleDTO>();
  if (ids.length === 0) return out;
  const rows = await db.select().from(rules)
    .where(and(inArray(rules.id, [...new Set(ids)]), eq(rules.accountId, accountId)));
  const act = await rulesTheActWrote(bridgeTx(db), accountId, rows);
  for (const r of rows) out.set(r.id, ruleRowToDTO(r, act.has(r.id)));
  return out;
}

export async function materializeDrafts(
  db: Db, accountId: string, ids: readonly string[],
): Promise<Map<string, DraftDTO>> {
  const out = new Map<string, DraftDTO>();
  if (ids.length === 0) return out;
  const rows = await db.select().from(drafts)
    .where(and(inArray(drafts.id, [...new Set(ids)]), eq(drafts.accountId, accountId)));
  for (const r of rows) out.set(r.id, draftRowToDTO(r));
  return out;
}

export async function materializeTags(
  db: Db, accountId: string, ids: readonly string[],
): Promise<Map<string, TagDTO>> {
  const out = new Map<string, TagDTO>();
  if (ids.length === 0) return out;
  const rows = await db.select().from(tags)
    .where(and(inArray(tags.id, [...new Set(ids)]), eq(tags.accountId, accountId)));
  for (const r of rows) out.set(r.id, tagRowToDTO(r));
  return out;
}

/**
 * One thread row + ITS messages (date-ascending) + the folder_state of the first of them → DTO.
 *
 * `msgs` must already be ordered oldest-first and must be exactly this thread's messages: the DTO
 * publishes `messageIds` in that order and derives `unreadCount` and `folder` from it. Both
 * readers below hand it the same shape, which is the point of it being a function.
 */
export type ThreadMember = Pick<typeof messages.$inferSelect, "id" | "unread" | "nativeLocator">;

export function threadRowsToDTO(
  t: typeof threads.$inferSelect,
  msgs: readonly ThreadMember[],
  firstFolderState: Pick<typeof folderState.$inferSelect, "desiredFolder"> | undefined,
): ThreadDTO {
  let folder: Folder = "INBOX";
  const first = msgs[0];
  if (first) {
    const loc = (first.nativeLocator as { folder?: string } | null) ?? null;
    folder = (firstFolderState?.desiredFolder ?? loc?.folder ?? "INBOX") as Folder;
  }
  return {
    id: t.id,
    accountId: t.accountId,
    subject: t.subject,
    messageIds: msgs.map((m) => m.id),
    participants: (t.participants as EmailAddress[]) ?? [],
    lastMessageAt: (iso(t.lastMessageAt) ?? t.updatedAt.toISOString()),
    unreadCount: msgs.filter((m) => m.unread).length,
    muted: t.muted,
    folder,
    updatedAt: t.updatedAt.toISOString(),
  };
}

export async function materializeThread(db: Db, accountId: string, id: string): Promise<ThreadDTO | null> {
  const [t] = await db.select().from(threads)
    .where(and(eq(threads.id, id), eq(threads.accountId, accountId))).limit(1);
  if (!t) return null;

  // Live letters only, as the list renders them: a tombstoned row keeps its `thread_id`, and the
  // client counts a conversation by this list's length.
  const msgs = await db.select().from(messages)
    .where(and(eq(messages.accountId, accountId), eq(messages.threadId, id), isNull(messages.deletedAt)))
    .orderBy(asc(messages.date));

  const [fs] = msgs[0]
    // scoped-by: msgs[0] comes from the account-scoped thread read just above
    ? await db.select().from(folderState).where(eq(folderState.messageId, msgs[0].id)).limit(1)
    : [undefined];

  return threadRowsToDTO(t, msgs, fs);
}

/**
 * Materialize MANY threads in THREE queries, whatever the count. `materializeThread` is three
 * round trips for ONE thread, and a snapshot page can reference hundreds — the exact outage shape
 * `materializeMessages` ended. The message read is a single `inArray` over the surviving thread
 * ids ordered date-ascending, grouped in returned order — each slice matches the per-id reader's
 * own `orderBy`, so the shared projection cannot see a difference. `accountId` is on the
 * `threads` AND `messages` predicates, so a foreign thread id is filtered before it can pull
 * messages into a DTO; `folder_state` is keyed by the first message of each SURVIVING thread. A
 * missing id is absent from the map.
 */
export async function materializeThreads(
  db: Db, accountId: string, ids: readonly string[],
): Promise<Map<string, ThreadDTO>> {
  const out = new Map<string, ThreadDTO>();
  if (ids.length === 0) return out;

  const unique = [...new Set(ids)];
  const tRows = await db.select().from(threads)
    .where(and(inArray(threads.id, unique), eq(threads.accountId, accountId)));
  if (tRows.length === 0) return out;

  const owned = tRows.map((t) => t.id);
  // Live letters only — the per-id reader's predicate, so the two cannot disagree. Only the
  // columns the DTO reads, so a long conversation does not read every member's subject and snippet.
  const mRows = await db.select({
    id: messages.id, threadId: messages.threadId, unread: messages.unread, nativeLocator: messages.nativeLocator,
  }).from(messages)
    .where(and(eq(messages.accountId, accountId), inArray(messages.threadId, owned), isNull(messages.deletedAt)))
    .orderBy(asc(messages.date));

  const msgsBy = new Map<string, typeof mRows>();
  for (const m of mRows) {
    const key = m.threadId!;
    const list = msgsBy.get(key);
    if (list) list.push(m);
    else msgsBy.set(key, [m]);
  }

  const firstIds = owned.map((id) => msgsBy.get(id)?.[0]?.id).filter((v): v is string => v != null);
  const fsRows = firstIds.length > 0
    // scoped-by: firstIds derive from `owned`, the account-scoped thread page above
    ? await db.select().from(folderState).where(inArray(folderState.messageId, firstIds))
    : [];
  const fsBy = new Map(fsRows.map((r) => [r.messageId, r]));

  for (const t of tRows) {
    const msgs = msgsBy.get(t.id) ?? [];
    out.set(t.id, threadRowsToDTO(t, msgs, msgs[0] ? fsBy.get(msgs[0].id) : undefined));
  }
  return out;
}

export async function materializeRoutingDecision(db: Db, accountId: string, id: string): Promise<RoutingDecisionDTO | null> {
  const [r] = await db.select().from(routingDecisions)
    .where(and(eq(routingDecisions.id, id), eq(routingDecisions.accountId, accountId))).limit(1);
  return r ? routingDecisionRowToDTO(r) : null;
}

/**
 * A bought suggestion as the delta serves it — the VERDICT, derived exactly as the page derives
 * it (`screener-advice.ts`), never the stored `rationale`. Provenance-scoped: a change row that
 * named a pipeline decision's id materializes NOTHING here, so a mistyped change can never
 * smuggle a `routing_decision` (with the model's text) out under this type. The sender check
 * runs over the ONE message the advice was bought about — `campaign` is a set-scoped signal, so
 * the page read can name it where this cannot; the page stays the richer reader, and the
 * activation re-read remains the backstop that serves it.
 */
export async function materializeScreenerSuggestion(
  db: Db, accountId: string, id: string,
): Promise<ScreenerSuggestionDTO | null> {
  const [r] = await db.select({
    id: routingDecisions.id,
    messageId: routingDecisions.messageId,
    destination: routingDecisions.destination,
    status: routingDecisions.status,
    topic: routingDecisions.screenerTopic,
    confidence: routingDecisions.confidence,
    rationale: routingDecisions.rationale,
    spam: routingDecisions.spam,
    senderReason: routingDecisions.senderReason,
    createdAt: routingDecisions.createdAt,
    updatedAt: routingDecisions.updatedAt,
    actRefusedAt: routingDecisions.actRefusedAt,
    actRefusal: routingDecisions.actRefusal,
    fromAddress: messages.fromAddress,
    fromName: messages.fromName,
    subject: messages.subject,
    snippet: messages.snippet,
    threadId: messages.threadId,
    authVerdict: messages.authVerdict,
  }).from(routingDecisions)
    .innerJoin(messages, and(
      eq(messages.id, routingDecisions.messageId),
      eq(messages.accountId, accountId),
    ))
    .where(and(
      eq(routingDecisions.id, id),
      eq(routingDecisions.accountId, accountId),
      eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
      sql`not ${senderIsDecidedSql(dialect(db), accountId, sql`lower(${messages.fromAddress})`)}`,
    )).limit(1);
  if (!r) return null;
  if (r.status === SCREENER_SUGGESTION_FAILED) return {
    id: r.id, messageId: r.messageId, senderKey: r.fromAddress.toLowerCase(),
    decision: "hold", destination: "ohmail/Screener", spam: false, confidence: 0, failed: true,
    boughtAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
    actRefusedAt: null, actRefusal: null,
  };
  const { senderReason, snapshot } = readScreenerAdvice(r.senderReason);
  const display = snapshot ?? await readLegacyScreenerAdvice(db, accountId, r, senderReason);
  return {
    id: r.id,
    messageId: r.messageId,
    ...(r.topic ? { topic: r.topic } : {}),
    senderKey: r.fromAddress.toLowerCase(),
    ...display,
    ...(r.status === SCREENER_LEARNED_SUGGESTION_STATUS ? { personalized: true as const } : {}),
    ...(r.status === SCREENER_LEARNED_SUGGESTION_STATUS && display.destination === "ohmail/Screened"
      && r.rationale === "You usually screen out webinar invitations" && !display.reasonCode
      ? { learnedReason: "webinar" as const } : {}),
    boughtAt: r.createdAt.toISOString(),
    updatedAt: (r.updatedAt ?? r.createdAt).toISOString(),
    // The act on suggestions tried to file this sender and was refused. Both or neither.
    actRefusedAt: r.actRefusedAt && isScreenerActRefusal(r.actRefusal) ? r.actRefusedAt.toISOString() : null,
    actRefusal: r.actRefusedAt && isScreenerActRefusal(r.actRefusal) ? r.actRefusal : null,
  };
}

/** Older suggestions predate purchase snapshots. Preserve their evidence checks without rebuying. */
async function readLegacyScreenerAdvice(db: Db, accountId: string, r: {
  messageId: string; fromAddress: string; fromName: string | null; subject: string;
  snippet: string; threadId: string | null; authVerdict: string | null; destination: string; confidence: number | null;
  rationale: string | null; spam: boolean;
}, senderReason: string | null) {
  const [pref] = await db.select({ ohboxPolicy: accountSettings.ohboxPolicy })
    .from(accountSettings).where(eq(accountSettings.accountId, accountId)).limit(1);
  const policy = resolveOhboxPolicy(pref?.ohboxPolicy ?? null);
  // The Screener service also uses this module to project rules.
  const { conversationsOf, markCorrespondents, senderSignalsByMessage } = await import("../screener-service.js");
  const tx = bridgeTx(db);
  const signalsByMessage = senderSignalsByMessage([r], await conversationsOf(tx, accountId, [r]));
  await markCorrespondents(tx, accountId, [r], signalsByMessage);
  const signals = signalsByMessage.get(r.messageId);
  const first = suggestionAdvice(r.destination, r.spam, r.rationale ?? "", policy);
  const proposal: CheckedSuggestion = {
    destination: first.destination, confidence: r.confidence ?? 0, rationale: r.rationale ?? "", spam: first.spam,
  };
  const capped = signals ? capSuggestion(proposal, signals, senderReason) : proposal;
  return {
    ...suggestionAdvice(capped.destination, capped.spam, capped.rationale, policy),
    confidence: capped.confidence,
    ...(signals && capped.reasonCode ? { reasonCode: capped.reasonCode, ...reasonDetail(signals, capped.reasonCode) } : {}),
  };
}

export async function materializeApproval(db: Db, accountId: string, id: string): Promise<ApprovalDTO | null> {
  const [a] = await db.select().from(approvals)
    .where(and(eq(approvals.id, id), eq(approvals.accountId, accountId))).limit(1);
  return a ? approvalRowToDTO(a) : null;
}

export async function materializeRule(db: Db, accountId: string, id: string): Promise<RuleDTO | null> {
  const [r] = await db.select().from(rules)
    .where(and(eq(rules.id, id), eq(rules.accountId, accountId))).limit(1);
  if (!r) return null;
  return ruleRowToDTO(r, (await rulesTheActWrote(bridgeTx(db), accountId, [r])).has(r.id));
}

/**
 * Re-materialize a draft into DraftDTO. MANDATORY: `EntityType` already
 * includes `"draft"`, so without this case a `draft` change_log row would fall
 * through to `default: null` and SyncService would delete-tombstone every live
 * draft. accountId-scoped.
 */
export async function materializeDraft(db: Db, accountId: string, id: string): Promise<DraftDTO | null> {
  const [d] = await db.select().from(drafts)
    .where(and(eq(drafts.id, id), eq(drafts.accountId, accountId))).limit(1);
  return d ? draftRowToDTO(d) : null;
}

/**
 * Re-materialize the CURRENT DTO for a `change_log` row's entity. Returns
 * `null` when the live entity is gone → SyncService emits a `delete` tombstone.
 * A kind with no builder here does not compile (see {@link materialize}).
 */
/**
 * One `tags` row → `TagDTO`. Its existence is the precondition for growing
 * `EntityType`: without this case `materialize` would fall through to `null` and `SyncService`
 * would read every tag change as a tombstone, deleting each tag from the client the moment it
 * was created. Added alongside the `"tag"` union member, deliberately.
 *
 * No `className` — see the migration. The client derives it from `hue`.
 */
export async function materializeTag(db: Db, accountId: string, id: string): Promise<TagDTO | null> {
  const [t] = await db.select().from(tags)
    .where(and(eq(tags.id, id), eq(tags.accountId, accountId))).limit(1);
  return t ? tagRowToDTO(t) : null;
}

/**
 * One `mailbox_folders` row → the `folder` entity (FOLDERS-SPEC.md §4). Pure — the reads (the
 * mailbox join, the exclusion, the flag) have already happened in `materializeFolder`.
 */
export function folderRowToDTO(r: UserFolderRow): FolderDTO {
  return {
    id: r.id,
    name: r.folder,
    mailboxId: r.mailboxId,
    mailbox: r.address,
    updatedAt: r.updatedAt.toISOString(),
    // The in-flight command marker (stage 2) rides only when one exists, so a settled folder's
    // DTO — every folder of every account that never used the verbs — is byte-identical to the
    // foundation's.
    ...(r.op
      ? {
          op: {
            kind: r.op.kind,
            ...(r.op.to !== null ? { to: r.op.to } : {}),
            ...(r.op.error !== null ? { error: r.op.error } : {}),
          },
        }
      : {}),
  };
}

/**
 * The delta materializer for `folder` change rows. THREE nulls, all deliberate and all drained
 * as delete tombstones: the row is gone, the row is excluded (never a user folder), or the
 * account's "Use folders" flag is OFF — the last one is what keeps a disable's tombstones and
 * any straggler rows from re-materializing after the flag went off, so a flag-off account's
 * delta carries no live `folder` entity ever (the parity claim, spec §10).
 */
async function materializeFolder(db: Db, accountId: string, id: string): Promise<FolderDTO | null> {
  if (!(await foldersEnabled(db, accountId))) return null;

  const row = await userFolderById(db, accountId, id);
  return row ? folderRowToDTO(row) : null;
}

/**
 * The account's settings row — the `"settings"` entity. NEVER NULL for the caller's own account,
 * and that is load-bearing: `getChanges` reads a null entity as a tombstone and would drain the
 * change as a DELETE — but "no row yet" is a real settings state (every knob at its default), not
 * an absence: a missing row materializes as the default-shaped DTO, exactly what `GET /consent`
 * reports. The id is the ACCOUNT id; any other id answers null, indistinguishable from missing,
 * tombstoned harmlessly. The per-mailbox exceptions live on `mailboxes.folders_disabled_at` (spec
 * §17) and travel here because "which mailboxes are switched off?" is a settings question
 * wherever the column lives.
 */
export async function materializeSettings(db: Db, accountId: string, id: string): Promise<SettingsDTO | null> {
  if (id !== accountId) return null;
  const [row] = await db.select().from(accountSettings)
    .where(eq(accountSettings.accountId, accountId)).limit(1);
  const off: Record<string, string> = {};
  const boxes = await db.select({ id: mailboxes.id, at: mailboxes.foldersDisabledAt })
    .from(mailboxes).where(eq(mailboxes.accountId, accountId));
  for (const b of boxes) {
    if (b.at !== null) off[b.id] = b.at.toISOString();
  }
  const subjectHeading = subjectHeadingOf(row?.subjectHeading, row?.subjectHeadingAt);
  const named = await deviceNumbers(db, accountId);
  // THE PER-MAILBOX SIGNATURES (mail 0075) ARE DELIBERATELY NOT ON THIS ENTITY, and the
  // absence is a bound, not an omission. Every signature write appends its
  // own settings change row, and this materializer runs once PER ROW with no compaction — so
  // a batch of N signature writes would repeat the account's ENTIRE signature map N times in
  // the next delta (N mailboxes at the 10 000-character ceiling is megabytes of repetition).
  // The entity is the DOORBELL: its stamp moves per write, every stamp-watching client
  // re-asks GET /consent, and THAT read carries the map exactly once. Nothing consumes a
  // signatures field here — the compose surfaces and the Settings pane all read the consent
  // answer — so the field would be pure amplification.
  return {
    accountId,
    dormancyDays: row?.dormancyDays ?? null,
    autoSuggestAt: iso(row?.autoSuggestAt),
    blockRemoteImagesAt: iso(row?.blockRemoteImagesAt),
    loadTrackingPixelsAt: iso(row?.loadTrackingPixelsAt),
    blockAutoUnsubscribeAt: iso(row?.blockAutoUnsubscribeAt),
    foldersEnabledAt: iso(row?.foldersEnabledAt),
    folderMailboxesOff: off,
    locale: row?.locale ?? null,
    draftReplies: row?.draftReplies ?? true,
    screenerAcknowledgements: row?.screenerAcknowledgements ?? 0,
    // The subject's place, present only while stated: an account that stated nothing sends the record
    // it sent before the key.
    ...(subjectHeading === null ? {} : { subjectHeading }),
    // The account's named devices, as three whole numbers (`device-numbers.ts`): the two that only
    // rise are what a client decides a device notice from; the third is what a person is shown.
    devices: named.live,
    devicesMade: named.made,
    devicesRevoked: named.revoked,
    // A missing row still needs a stamp the client can compare; the epoch is honest for "nothing
    // was ever written", and the first real write replaces it with the row's own.
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : new Date(0).toISOString(),
  };
}

/** One mirrored document row with the holder columns beside it, as {@link mailboxProfileRows} reads it. */
export interface MailboxProfileRow {
  mailboxId: string;
  doc: unknown;
  readAt: Date;
  kind: string | null;
  name: string | null;
  since: Date | null;
}

const RULE_KINDS: ReadonlySet<string> = new Set(["sender", "domain", "header"]);

/** One document rule as a `RuleDTO`, or `null` for an entry that does not say what a rule says. */
function profileRuleToDTO(mailboxId: string, at: number, e: unknown, asOf: string): RuleDTO | null {
  if (e === null || typeof e !== "object") return null;
  const r = e as Record<string, unknown>;
  if (typeof r.kind !== "string" || !RULE_KINDS.has(r.kind)) return null;
  if (typeof r.match !== "string" || typeof r.destination !== "string") return null;
  const term = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
  // The rule's own age where the organizer published it; the read's otherwise.
  const age = typeof r.updatedAt === "string" && writtenInstant(r.updatedAt) ? r.updatedAt : asOf;
  const personDecided = typeof r.personDecidedAt === "string" && writtenInstant(r.personDecidedAt);
  return {
    // The document is written in canonical order, so the index names the same rule on every read.
    id: `profile:${mailboxId}:${at}`,
    kind: r.kind as RuleDTO["kind"],
    match: r.match,
    destination: r.destination as Folder,
    priority: typeof r.priority === "number" && Number.isFinite(r.priority) ? r.priority : 0,
    provenance: (typeof r.provenance === "string" ? r.provenance : "manual") as RuleDTO["provenance"],
    enabled: r.enabled === true,
    subjectContains: term(r.subjectContains),
    bodyContains: term(r.bodyContains),
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: age,
    updatedAt: age,
    retro: { requestedAt: null, doneAt: null, from: null },
    byOhmail: profileRuleByOhmail(r.destination, personDecided, r.provenance, r.byOhmail) === true,
    ...(personDecided ? { personDecided: true as const } : {}),
  };
}

/**
 * The `mailbox_profile` entity from its row, or `null` when the cached document carries no rule
 * list — which the client reads as "no document": that mailbox is then judged by the local rules.
 */
export function mailboxProfileRowToDTO(r: MailboxProfileRow): MailboxProfileDTO | null {
  const doc = r.doc;
  if (doc === null || typeof doc !== "object") return null;
  const list = (doc as { rules?: unknown }).rules;
  if (!Array.isArray(list)) return null;
  const asOf = r.readAt.toISOString();
  const rules: RuleDTO[] = [];
  list.forEach((e, at) => {
    const rule = profileRuleToDTO(r.mailboxId, at, e, asOf);
    if (rule !== null) rules.push(rule);
  });
  return {
    mailboxId: r.mailboxId,
    rules,
    asOf,
    from: { kind: isOrganizerKind(r.kind) ? r.kind : null, name: r.name ?? null, since: iso(r.since) },
    updatedAt: asOf,
    // The requests the organizer says this copy includes; `null` from an organizer that does not say.
    applied: readProfileApplied((doc as { applied?: unknown }).applied) ?? null,
  };
}

function writtenInstant(s: string): boolean {
  const t = Date.parse(s);
  return Number.isFinite(t) && new Date(t).toISOString() === s;
}

/**
 * THE MIRRORED DOCUMENTS IN FORCE ON THIS ACCOUNT — one row per mailbox this install READS. Never
 * for an organizer (its local rows are the configuration, `readMailboxProfile`'s rule) and never
 * for a tombstone. The account is in the predicate on BOTH tables: the mirror is keyed by mailbox
 * alone, so a join on the id would admit whatever row carried that uuid.
 */
export async function mailboxProfileRows(
  db: Db, accountId: string, mailboxId?: string,
): Promise<MailboxProfileRow[]> {
  return db.select({
    mailboxId: mailboxProfileMirror.mailboxId,
    doc: mailboxProfileMirror.doc,
    readAt: mailboxProfileMirror.readAt,
    kind: mailboxes.organizedByKind,
    name: mailboxes.organizedByName,
    since: mailboxes.organizedSince,
  })
    .from(mailboxProfileMirror)
    .innerJoin(mailboxes, and(
      eq(mailboxes.id, mailboxProfileMirror.mailboxId),
      eq(mailboxes.accountId, accountId),
    ))
    .where(and(
      eq(mailboxProfileMirror.accountId, accountId),
      sql`${mailboxes.organizerRole} <> 'organizer'`,
      sql`${mailboxes.status} <> 'disabled'`,
      ...(mailboxId === undefined ? [] : [eq(mailboxProfileMirror.mailboxId, mailboxId)]),
    ));
}

async function materializeMailboxProfile(db: Db, accountId: string, id: string): Promise<MailboxProfileDTO | null> {
  const [row] = await mailboxProfileRows(db, accountId, id);
  return row ? mailboxProfileRowToDTO(row) : null;
}

/**
 * One mail record as it stands now, or `null` when it is gone. Mail kinds only: the calendar's
 * are built behind a port this module never reaches (`calendar-port.ts`). No default arm, so a
 * mail kind added to the wire without its case here does not compile — the silent alternative was
 * every row of it draining to clients as a deletion.
 */
export function materialize(db: Db, accountId: string, type: MailRecordKind, id: string): Promise<unknown | null> {
  switch (type) {
    case "message": return materializeMessage(db, accountId, id);
    case "folder": return materializeFolder(db, accountId, id);
    case "tag": return materializeTag(db, accountId, id);
    case "message_state": return materializeMessageState(db, accountId, id);
    case "thread": return materializeThread(db, accountId, id);
    case "routing_decision": return materializeRoutingDecision(db, accountId, id);
    case "screener_suggestion": return materializeScreenerSuggestion(db, accountId, id);
    case "approval": return materializeApproval(db, accountId, id);
    case "rule": return materializeRule(db, accountId, id);
    case "draft": return materializeDraft(db, accountId, id);
    case "settings": return materializeSettings(db, accountId, id);
    case "mailbox_profile": return materializeMailboxProfile(db, accountId, id);
    // A mailbox's receipt is only ever a delete, which the reader answers before it gets here.
    case "mailbox": return Promise.resolve(null);
    default: return unbuildable(type);
  }
}

/** Reached only by a kind the switch above does not name, which the compiler refuses first. */
function unbuildable(kind: never): Promise<null> {
  throw new Error(`materialize: no builder for the record kind ${String(kind)}`);
}
