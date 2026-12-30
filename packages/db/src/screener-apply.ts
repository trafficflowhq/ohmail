import type { AccountRelations } from "./account-rows.js";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  accountSettings, auditLog, contacts, routingDecisions, folderState, messageInstances, messageInvitations, messages, rules as rulesTbl,
} from "./schema-mail.js";
import { recordChanges, type ChangeInput, type LedgerTx, type Tx } from "./change-log.js";
import { lockAccountMailboxes } from "./mailbox-row-order.js";
import { upgradeContactsToPerson } from "./contact-source.js";
import { consentListBrands, lockListAddress, readListAddresses, readListAddressesLetIn } from "./list-addresses.js";
import { dialect } from "./dialect/index.js";
import { AccountErasedError, readAccountErasedAt } from "./erasure-fence.js";
import { readMailboxesTakingAPress, readOrganizerRole } from "./organizer-role.js";
import { recordScreenerChoice } from "./screener-learning-choice.js";
import { recordLearningSignal } from "./learning-signal.js";
import { ruleMatchKey, ruleMatchKeySql, sharedProviderAllowRefusal, SharedProviderDomainError } from "./rule-match-sql.js";
import { endOwedWalk, findRulesByKey, keptProvenance, lockAccountRuleKeys, writeRuleUnderKey, type RuleRowWrite } from "./rule-key.js";
import { SCREENER_SUGGESTION_PROVENANCE, automaticThreadAdmissionRule, hasAdvisoryHoldReason, hasScreenerReason, hasQuarantinePattern } from "./screener-suggestion.js";
import { authScreensSql, storedAuthScreens, unconfirmedSql } from "./screening-verdicts.js";
import { auditAction } from "./staff-channels.js";

/**
 * `@trafficflow/core/rule-order#RULE_PRIORITY_MAX`, copied: this package does not import core.
 * `rules-priority-bound.test.ts` (services) pins the two equal; the drain reads it here.
 */
export const RULE_PRIORITY_MAX = 1000;

/** The drain's copy of the match key, re-exported from the leaf that holds it (`rule-match-sql.ts`). */
export { ruleMatchKey };

/**
 * How many messages one set of a per-message write carries — a decision's held mail, the bulk
 * mark-read route's ids: `@trafficflow/core`'s `FILING_BATCH_MAX`, copied for
 * the same reason; `screener-decide-statements.test.ts` (services) pins the two equal. Their
 * statements grow with these sets, not with their messages.
 */
export const DECISION_BATCH_MAX = 50;

/**
 * `recordChange` wants `LedgerTx` (`PgTransaction`, narrower than `Tx`/`PgDatabase`) because it is
 * only ever safe to call inside an open transaction. Every caller of this module already is one —
 * `applyScreenerDecision` runs inside the caller's own `db.transaction(...)` — so the cast is the
 * same one `screener-service.ts` already makes at its own `recordChange` call sites, not a
 * widening of what is actually safe.
 */
const ledger = (tx: Tx): LedgerTx => tx as unknown as LedgerTx;

/**
 * The Screener decision's apply, on its own leaf — moved down the spine (0.14.1).
 * `ScreenerService.decide` is a promoted rule and a held-bag re-route in one
 * transaction; 0.14.1 adds a second caller — a READER's decision drained from `ohmail/_meta` by
 * the worker, which may not import services at runtime. The transactional CORE (contacts, the
 * baseline stamp, the promoted rule, the guarded re-route, `change_log`, the learning
 * signal) lives here; `ScreenerService.applyDecision` is a thin wrapper. Not moved: the physical
 * IMAP move (a caller concern), the auto-unsubscribe courtesy (the drain does not perform it — a
 * named gap), and the idempotency claim-and-replay (each door keys its own).
 */

/** Where unknown first-contact senders are held (core routing, `source:"screener"`). */
export const SCREENER_FOLDER = "ohmail/Screener";
const YES_FOLDER = "INBOX"; // Imbox
const NO_FOLDER = "ohmail/Screened";

/**
 * The five places a decision may file mail, duplicated from core's `effectForDestination` rather
 * than imported — this package must not depend on `@trafficflow/core`
 * (`organizer-role.ts#CAPABILITY_REQUESTS` has the direction argument). The set is closed and
 * stable, and `screener-apply.test.ts` holds this copy equal to `effectForDestination`'s answer
 * for every member. `ohmail/Screener` is deliberately ABSENT: it is where mail is HELD, never a
 * place a decision may file to. The allow members are {@link YES_FOLDER}, `ohmail/News`,
 * `ohmail/Receipts`; the deny members are {@link NO_FOLDER} and `ohmail/Quarantine`.
 */
/** The two stored spellings of the News pile, pinned to the core resolver by the Screener tests. */
export const NEWS_FOLDER = "ohmail/News";
export const LEGACY_NEWS_FOLDER = "ohmail/Reads";
export const CUTLINE_GATE_FOLDER = SCREENER_FOLDER;
export const CUTLINE_SPAM_FOLDER = "ohmail/Quarantine";

export const CUTLINE_ALLOW_DESTINATIONS: readonly string[] = [
  YES_FOLDER, NEWS_FOLDER, LEGACY_NEWS_FOLDER, "ohmail/Receipts",
];
export const CUTLINE_DECIDED_DESTINATIONS: readonly string[] = [
  ...CUTLINE_ALLOW_DESTINATIONS, NO_FOLDER, CUTLINE_SPAM_FOLDER,
];
export const CUTLINE_PRESENTED_FOLDERS: readonly string[] = [
  YES_FOLDER, CUTLINE_GATE_FOLDER, NEWS_FOLDER, LEGACY_NEWS_FOLDER, "ohmail/Receipts", NO_FOLDER, CUTLINE_SPAM_FOLDER,
];
export const CUTLINE_ACTIVITY_FOLDERS: readonly string[] =
  CUTLINE_PRESENTED_FOLDERS.filter((folder) => folder !== CUTLINE_SPAM_FOLDER);

/** `@trafficflow/core`'s `canonicalDestination`, restated for the import direction above. */
export function canonicalNewsSpelling(folder: string): string {
  return folder === LEGACY_NEWS_FOLDER ? NEWS_FOLDER : folder;
}

export const DECIDABLE_FOLDERS: ReadonlySet<string> = new Set([
  YES_FOLDER, NEWS_FOLDER, LEGACY_NEWS_FOLDER, "ohmail/Receipts", NO_FOLDER, "ohmail/Quarantine",
]);

/** `effectForDestination(dest) === "allow"` for the {@link DECIDABLE_FOLDERS} set, duplicated for the same reason. */
export function admitsDestination(dest: string): boolean {
  return dest === YES_FOLDER || dest === NEWS_FOLDER || dest === LEGACY_NEWS_FOLDER || dest === "ohmail/Receipts";
}

/**
 * Validate a decision payload that arrived through an RFC822 header (0.14.1). At the writing end
 * it was built from already-validated values; by the time the drain reads it back it has crossed
 * an install boundary through a mailbox ANOTHER machine wrote to — a corrupted append, a future
 * build's shape, or a hostile one — so it is validated again, independently, with the SAME rules
 * the writing end enforces. Untrusted and bounded (the wire format caps it at {@link
 * REQUEST_PAYLOAD_MAX_BYTES} encoded); every field checked before a single write. Returns `null`
 * for anything that fails ANY check. The caller REFUSES on `null`, never coerces to a guess.
 */
export interface ValidatedRequestPayload {
  scope: "sender" | "domain";
  /** Lower-cased. Always present — a domain decision's domain is derived from it, never carried separately. */
  address: string;
  appliedFolder: string;
  decision: "yes" | "no";
  /**
   * Whether the person asked for the promoted rule to reach mail already filed. Absent ⇒ `true`,
   * the same default every other door carries, so a payload written by a build that predates the
   * option keeps today's behaviour; a non-boolean refuses the whole record rather than coercing.
   */
  applyRetro: boolean;
  confirmedIds?: string[];
  unsubscribeIds?: string[];
  learningMessage?: string;
  shownSuggestionId?: string;
}

/** A generous ceiling on the address field alone — RFC 5321's own 254-octet mailbox limit, doubled. */
const REQUEST_ADDRESS_MAX_CHARS = 512;

/** The held-bag restriction shared by the live press, forwarded claims and the request drain. */
export function confirmedScreenerRows(ids: readonly string[]): SQL {
  return inArray(messages.id, [...ids]);
}

export function parseDecisionScope(scope: unknown, ids: unknown, unsubscribe: unknown): {
  scope: "sender" | "domain"; confirmedIds?: string[]; unsubscribeIds?: string[];
} | null {
  const isId = (id: unknown): id is string =>
    typeof id === "string" && id.length === 36 && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
  if (scope === "sender" || scope === "domain") {
    if (ids !== undefined) return null;
    if (unsubscribe === undefined) return { scope };
    return Array.isArray(unsubscribe) && unsubscribe.every(isId)
      ? { scope, unsubscribeIds: [...new Set<string>(unsubscribe)] } : null;
  }
  if (scope !== "confirmed_sender" && scope !== "confirmed_domain") return null;
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isId)) return null;
  const confirmed = new Set<string>(ids);
  const grants = unsubscribe === undefined ? [] : unsubscribe;
  if (!Array.isArray(grants) || grants.some((id) => !confirmed.has(id))) return null;
  return {
    scope: scope === "confirmed_sender" ? "sender" : "domain",
    confirmedIds: [...confirmed], unsubscribeIds: [...new Set<string>(grants)],
  };
}

export function validateRequestPayload(payload: unknown): ValidatedRequestPayload | null {
  if (typeof payload !== "object" || payload === null) return null;
  const p = payload as Record<string, unknown>;

  const parsed = parseDecisionScope(p.scope, p.confirmedIds, p.unsubscribeIds);
  if (!parsed) return null;
  const { scope, confirmedIds } = parsed;

  const decision = p.decision;
  if (decision !== "yes" && decision !== "no") return null;

  const addressRaw = p.address;
  if (typeof addressRaw !== "string") return null;
  const address = addressRaw.trim().toLowerCase();
  if (address === "" || address.length > REQUEST_ADDRESS_MAX_CHARS) return null;

  const appliedFolder = p.appliedFolder;
  if (typeof appliedFolder !== "string" || !DECIDABLE_FOLDERS.has(appliedFolder)) return null;
  // MEMBERSHIP FIRST, agreement second — `decide`'s own validate does the same in the same
  // order, and for the same reason: a caller must name a real folder before its side of the
  // gate is even asked.
  if (admitsDestination(appliedFolder) !== (decision === "yes")) return null;

  // A domain decision needs a domain — `decide`'s own 422, re-checked here because the payload
  // could claim `scope: "domain"` against an address with no `@` at all.
  if (scope === "domain" && domainOf(address) === "") return null;
  // …and never lets everyone at a shared provider through — `decide`'s own 422, re-checked here.
  if (scope === "domain" && sharedProviderAllowRefusal({
    kind: "domain", match: domainOf(address), destination: appliedFolder,
  }) !== null) return null;

  // Absent is the default, a non-boolean is a refusal — `"false"` is truthy, and reading a decline
  // as consent to re-file a backlog is the mistake this whole validator exists to make impossible.
  if (p.applyRetro !== undefined && typeof p.applyRetro !== "boolean") return null;
  const applyRetro = confirmedIds === undefined && (p.applyRetro ?? true);

  const learningMessage = typeof p.learningMessage === "string" && /^[a-f0-9]{64}$/.test(p.learningMessage)
    ? p.learningMessage : null;
  const shownSuggestionId = typeof p.shownSuggestionId === "string"
    && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(p.shownSuggestionId) ? p.shownSuggestionId : null;
  return { ...parsed, address, appliedFolder, decision, applyRetro,
    ...(learningMessage ? { learningMessage } : {}), ...(shownSuggestionId ? { shownSuggestionId } : {}) };
}

/**
 * `domainOf` — everything after the FIRST `@`, or `""` for an address with none. Several copies of
 * this one-liner exist elsewhere in the repository, each its own file for the same reason as
 * `CAPABILITY_REQUESTS`: no shared dependency `packages/core` or a worker-side caller can reach.
 * `packages/services/src/screener-service.ts` is NOT one of them (0.14.1 removed its own
 * copy) — `services` may import `db`, so THIS is the shared implementation for that direction, the
 * export in `index.ts` below is load-bearing, and `screener-apply.test.ts` pins its behaviour for
 * both callers rather than each testing its own copy.
 */
export function domainOf(address: string): string {
  const i = address.indexOf("@");
  return i >= 0 ? address.slice(i + 1) : "";
}

/** A held (or formerly held) message, as the apply and the validate layers both need it. */
export interface AppliedScreenerRow {
  messageId: string;
  mailboxId: string;
  threadId: string | null;
  fromAddress: string;
  fromName: string | null;
  subject: string;
  snippet: string;
  date: Date | null;
  observedFolder: string;
  nativeLocator: unknown;
  updatedAt: Date;
  /** The server's current `\Seen`, `!unread`, as the mirror last recorded it. */
  unread: boolean;
  /** `messages.sender_check` (mail 0148): `'impersonation'` holds the row from a pass's admission. */
  senderCheck: string | null;
  /** `messages.auth_verdict`: a row its provider failed is never moved by the held-release press. */
  authVerdict: string | null;
  /** `messages.sender_check_brand`: the company a claim names; a person's press on a list address consents it. */
  senderCheckBrand: string | null;
  /** `messages.dedup_key`: how a `message.move` request names the row to the install that organizes it. */
  dedupKey: string;
  /** `messages.unconfirmed_hold` (mail 0176): held as a claim is, though it names no other company. */
  unconfirmedHold: boolean;
  /** Marks evidence that belongs to this one letter, even when it has no stored advice. */
  billingFiling?: "urgent" | "advisory";
  independentQuarantineEvidence?: boolean;
}

const HELD_COLUMNS = {
  messageId: messages.id, mailboxId: messages.mailboxId, threadId: messages.threadId,
  fromAddress: messages.fromAddress, subject: messages.subject, snippet: messages.snippet,
  date: messages.date, nativeLocator: messages.nativeLocator, observedFolder: folderState.observedFolder,
  updatedAt: messages.updatedAt, unread: messages.unread, senderCheck: messages.senderCheck,
  authVerdict: messages.authVerdict, senderCheckBrand: messages.senderCheckBrand, dedupKey: messages.dedupKey,
  unconfirmedHold: messages.unconfirmedHold,
} as const;

function toAppliedScreenerRow(r: {
  messageId: string; mailboxId: string; threadId: string | null; fromAddress: string; fromName: string | null; subject: string;
  snippet: string; date: Date | null; nativeLocator: unknown; observedFolder: string;
  updatedAt: Date; unread: boolean; senderCheck: string | null; authVerdict: string | null;
  senderCheckBrand: string | null; dedupKey: string; unconfirmedHold: boolean | null;
}): AppliedScreenerRow {
  return {
    messageId: r.messageId, mailboxId: r.mailboxId, threadId: r.threadId ?? null, fromAddress: r.fromAddress,
    fromName: r.fromName, subject: r.subject, snippet: r.snippet, date: r.date, observedFolder: r.observedFolder,
    // `?? null`, not a bare pass-through — `unknown` accepts `undefined` too, and
    // `screener-service.ts`'s own opportunistic reconcile pass casts this field straight to
    // `NativeLocator` (`m.nativeLocator as NativeLocator`) before handing it to the adapter. A
    // `null` here is drizzle's own convention for an absent JSONB column and something that call
    // site can at least fail predictably on; `undefined` is not a value that column ever holds and
    // has no business surviving this row's own construction. Same defensive shape as `threadId`.
    nativeLocator: r.nativeLocator ?? null, updatedAt: r.updatedAt, unread: r.unread,
    senderCheck: r.senderCheck ?? null, authVerdict: r.authVerdict ?? null, senderCheckBrand: r.senderCheckBrand ?? null,
    dedupKey: r.dedupKey,
    unconfirmedHold: r.unconfirmedHold === true,
  };
}

type BillingFilingPolicy = (letter: {
  fromAddress: string;
  fromName: string | null;
  subject: string;
  legacyImpersonation: boolean;
}) => AppliedScreenerRow["billingFiling"];

/**
 * All held mail for the account, optionally narrowed by `extra` and by `mailboxId`. Mirrors
 * `ScreenerReadService.heldRows`. `mailboxId` is OPTIONAL everywhere since the account-wide
 * decision ruling (0.20): a decision is about the SENDER, so {@link applyScreenerDecision} reads
 * the whole account's bag and fences the one-organizer rule PER MAILBOX with a role lock instead
 * of narrowing the query — a mailbox this install does not organize is returned to the caller as
 * `heldElsewhere`, never written.
 */
async function heldRows(
  tx: Tx, accountId: string, extra?: SQL, mailboxId?: string, billingPolicy?: BillingFilingPolicy, folder: string = SCREENER_FOLDER,
): Promise<AppliedScreenerRow[]> {
  const filters: SQL[] = [
    eq(messages.accountId, accountId),
    eq(folderState.desiredFolder, folder),
    isNull(messages.deletedAt),
  ];
  if (mailboxId !== undefined) filters.push(eq(messages.mailboxId, mailboxId));
  if (extra) filters.push(extra);
  const rows = await tx.select({
    ...HELD_COLUMNS,
    fromName: messages.fromName,
    legacyImpersonation: (billingPolicy ? hasScreenerReason("impersonation") : sql<boolean>`false`).as("legacy_impersonation"),
    billingAdvisory: (billingPolicy ? hasAdvisoryHoldReason() : sql<boolean>`false`).as("billing_advisory"),
    independentEvidence: (billingPolicy
      ? sql<boolean>`(${quarantineEvidence(false)}) is true` : sql<boolean>`true`).as("independent_quarantine_evidence"),
  }).from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(and(...filters))
    .orderBy(desc(messages.date));
  return rows.map((r) => ({
    ...toAppliedScreenerRow(r),
    ...(billingPolicy ? {
      billingFiling: r.billingAdvisory ? "advisory" as const : billingPolicy(r),
      independentQuarantineEvidence: Boolean(r.independentEvidence),
    } : {}),
  }));
}

/** A held row's author is this address (lower-cased by the caller). */
const senderIs = (address: string): SQL => sql`lower(${messages.fromAddress}) = ${address}`;

/**
 * THE HELD-BAG RE-ROUTE, one implementation for the Screener's decision and the profile import.
 * One bag per mailbox, each mailbox's role read UNDER LOCK (`FOR SHARE`, `assertOrganizerRole`'s
 * lock) before a row moves, in SORTED mailbox order against the lease gate's exclusive lock. A row
 * is desired only while it is still the gate (a row that moved on keeps where it went), with a
 * `change_log` move. Its read state is the person's: nothing here marks a letter read.
 */
async function rerouteHeldBag(
  tx: Tx, accountId: string, heldMail: readonly AppliedScreenerRow[], appliedFolder: string, now: Date,
): Promise<{ rerouted: AppliedScreenerRow[]; heldElsewhere: HeldElsewhereMailbox[]; lastSeq: bigint | null }> {
  const byMailbox = new Map<string, AppliedScreenerRow[]>();
  for (const m of heldMail) {
    const bag = byMailbox.get(m.mailboxId);
    if (bag) bag.push(m); else byMailbox.set(m.mailboxId, [m]);
  }

  const d = dialect(tx);
  const rerouted: AppliedScreenerRow[] = [];
  const heldElsewhere: HeldElsewhereMailbox[] = [];
  const writable: AppliedScreenerRow[] = [];
  for (const mbx of [...byMailbox.keys()].sort()) {
    const bag = byMailbox.get(mbx)!;
    const role = await readOrganizerRole(tx, d, accountId, mbx, { lock: true });
    if (!role || role.status === "disabled" || role.role !== "organizer") {
      heldElsewhere.push({ mailboxId: mbx, held: bag.length });
      continue;
    }
    writable.push(...bag);
  }

  // IN SETS OF DECISION_BATCH_MAX, inside the one transaction: each set is one guarded upsert and
  // one change-log append of its moves. Nothing commits until the decision does. A decision files
  // and never marks read: a letter is read when the person read it.
  let lastSeq: bigint | null = null;
  for (let i = 0; i < writable.length; i += DECISION_BATCH_MAX) {
    const batch = writable.slice(i, i + DECISION_BATCH_MAX);
    const hits = await tx.insert(folderState).values(batch.map((m) => ({
      messageId: m.messageId, accountId, desiredFolder: appliedFolder, observedFolder: m.observedFolder,
      lastSetBy: "us", reconcileStatus: "pending", conflict: false,
    }))).onConflictDoUpdate({
      target: folderState.messageId,
      set: {
        desiredFolder: appliedFolder, lastSetBy: "us", reconcileStatus: "pending", conflict: false,
        updatedAt: now,
      },
      // A row that has moved ON since `heldMail` was read keeps where it went. See `decide`'s own
      // header for the misfiled-bulletins defect this guard closes.
      setWhere: eq(folderState.desiredFolder, SCREENER_FOLDER),
    }).returning({ messageId: folderState.messageId });
    const hit = new Set(hits.map((h) => h.messageId));
    const moved = batch.filter((m) => hit.has(m.messageId));
    if (moved.length === 0) continue;
    rerouted.push(...moved);

    const changes: ChangeInput[] = moved.map((m) => ({
      accountId, entityType: "message", entityId: m.messageId, op: "move",
      meta: { from: SCREENER_FOLDER, to: appliedFolder },
    }));
    const seqs = await recordChanges(ledger(tx), changes);
    lastSeq = seqs[seqs.length - 1]!;
  }

  return { rerouted, heldElsewhere, lastSeq };
}

/**
 * THE IMPORT'S SCREEN-OUTS REACH THE MAIL THIS ORGANIZER HELD FOR THEM. For one screen-out rule a
 * profile import wrote (bare `sender` or `domain`), the held bag it names is re-routed as a
 * Screener decision re-routes its own — narrowed to `last_set_by = 'us'`: a hand placement
 * (`'external'`) and another install's (`'peer'`) are never touched. Without it the app presents
 * the letter as screened out while the mailbox keeps it at the gate.
 */
export async function rerouteOwnHeldBag(
  tx: Tx, input: { accountId: string; kind: "sender" | "domain"; match: string; appliedFolder: string; now: Date; automatic?: boolean; billingPolicy?: BillingFilingPolicy },
): Promise<{ rerouted: number; lastSeq: bigint | null }> {
  const key = ruleMatchKey(input.match);
  const claims = input.kind === "domain" ? domainIs(tx, key) : senderIs(key);
  const held = await heldRows(tx, input.accountId, and(
    claims, eq(folderState.lastSetBy, "us"),
    input.automatic ? and(isNull(folderState.autoFilingUndoneAt), automaticFilingAdmits(input.appliedFolder)) : undefined,
  ), undefined, input.automatic ? input.billingPolicy : undefined);
  const moved = await rerouteHeldBag(tx, input.accountId, held.filter((r) => !r.billingFiling), input.appliedFolder, input.now);
  return { rerouted: moved.rerouted.length, lastSeq: moved.lastSeq };
}

/** Require evidence belonging to this letter before automatically moving it to Quarantine. */
function quarantineEvidence(includeIdentity: boolean): SQL {
  const auth = sql`${messages.authVerdict}`;
  return sql`(not ${unconfirmedSql(auth)} or ${authScreensSql(auth)}
    or ${hasQuarantinePattern()}${includeIdentity ? sql` or coalesce(${messages.senderCheck}, '') = 'impersonation'` : sql``})`;
}

/** Every automatic filing respects sensitivity. Quarantine also checks the candidate’s evidence. */
export function automaticFilingAdmits(destination?: string, includeIdentity = false): SQL {
  return and(eq(messages.noAi, false), isNull(messages.sensitivityCategory),
    destination === undefined ? undefined : sql`not ${hasAdvisoryHoldReason()}`,
    destination === "ohmail/Quarantine" ? quarantineEvidence(includeIdentity) : undefined)!;
}

/** What {@link rerouteUnconfirmedHeld} or {@link rerouteAdvisedLetter} did. */
export interface UnconfirmedRerouteResult {
  /** `ruled`: the sender's key has a rule, enabled or paused, and nothing was filed. */
  skipped?: "ruled";
  /** The held letters it filed: only the ones its door admits. */
  rerouted: AppliedScreenerRow[];
  /** Mailboxes holding such letters that this install does not organize; nothing was written there. */
  heldElsewhere: HeldElsewhereMailbox[];
  lastSeq: bigint | null;
}

/**
 * A PASS'S DENY THAT MEETS A LETTER ITS PROVIDER DID NOT CONFIRM (the act on suggestions): files the
 * sender's unconfirmed held letters (only the letter `only` names, when given). For Quarantine each
 * needs its own failure, impersonation or campaign evidence. This writes nothing standing: no rule, contact, learning signal, baseline, retro
 * or list brand. A rule promoted on a forgery's advice could file the address's later authenticated mail. With no rule to undo, each letter filed gets
 * an automatic filing's audit row and its inverse, which Filed automatically
 * lists and Put back reads. A put-back letter stays; a key with any rule is not this pass's (`skip`).
 * Fences as the decision does: the erased account, then the rule-key lock before the bag's mailbox
 * locks. Files only to a deny destination; anything else throws before a statement.
 */
export async function rerouteUnconfirmedHeld(
  tx: Tx, input: { accountId: string; address: string; appliedFolder: string; now: Date; only?: string; admissionRuleId?: string; purchase?: SpamPurchase; billingPolicy?: BillingFilingPolicy },
): Promise<UnconfirmedRerouteResult> {
  if ((input.admissionRuleId !== undefined || input.purchase !== undefined) && input.only === undefined) {
    throw new Error("Advice after a thread admission must name one letter");
  }
  const unconfirmed = unconfirmedSql(sql`${messages.authVerdict}`);
  return actFiling(tx, input, "rerouteUnconfirmedHeld",
    input.only === undefined ? unconfirmed : and(unconfirmed, eq(messages.id, input.only))!,
    input.only !== undefined);
}

/**
 * A PASS'S DENY THAT MAY NOT STAND AS A RULE, ON A CONFIRMED LETTER (the act on suggestions): advice
 * capped by other senders' mail (one subject from other first-time senders) or stored before its
 * reason was is no fact about the address. It files exactly the held letter it was bought about,
 * whatever its verdict, and nothing else of the address's; nothing standing, each filing listed with
 * its undo, as {@link rerouteUnconfirmedHeld}. Leaves deleted letters, put-back letters, and sensitive mail in place.
 */
export async function rerouteAdvisedLetter(
  tx: Tx, input: { accountId: string; address: string; appliedFolder: string; now: Date; messageId: string; admissionRuleId?: string; purchase?: SpamPurchase; billingPolicy?: BillingFilingPolicy },
): Promise<UnconfirmedRerouteResult> {
  return actFiling(tx, input, "rerouteAdvisedLetter",
    eq(messages.id, input.messageId), true);
}

interface SpamPurchase {
  spellings?: string[];
  id: string;
  relations?: AccountRelations;
  forged?: boolean;
}

/** A parsed request with an organizer stays for a reply. */
export function screeningInvitation(accountId: string): SQL<boolean> {
  return sql<boolean>`exists (
    select 1 from ${messageInvitations} invitation where invitation.account_id = ${accountId}
      and invitation.message_id = ${messages.id} and invitation.method = 'REQUEST'
      and nullif(trim(invitation.organizer), '') is not null
  )`;
}

/** A forged alert can move on its own. Codes and password resets always stay. */
export function advisedLetterAdmits(forged?: boolean): SQL {
  return forged ? and(eq(messages.senderCheck, "impersonation"), inArray(messages.sensitivityCategory, ["verification", "security_alert"]))!
    : automaticFilingAdmits();
}

/** Probe the sender index first, then the placement by id. Row policies can block lower() on the table. */
function currentSpamPurchase(accountId: string, address: string, purchase: SpamPurchase): SQL {
  const source = purchase.relations?.through === "views" ? sql.raw(purchase.relations.messages) : messages;
  return and(advisedLetterAdmits(purchase.forged), isNull(folderState.decidedAt), sql`not ${screeningInvitation(accountId)} and exists (
    select 1 from ${routingDecisions} advice where advice.id = ${purchase.id}
      and advice.account_id = ${accountId} and advice.message_id = ${messages.id}
      and advice.input_provenance = ${SCREENER_SUGGESTION_PROVENANCE}
  ) and exists (
    select 1 from ${messageInstances} copy where copy.account_id = ${accountId} and copy.message_id = ${messages.id}
  ) and not exists (
    select 1 from ${source} prior
    where prior.account_id = ${accountId} and ${inArray(sql`lower(prior.from_address)`, purchase.spellings ?? [address])}
      and exists (
        select 1 from ${folderState} placement
        where placement.account_id = ${accountId} and placement.message_id = prior.id
          and (placement.auto_filing_undone_at is not null or placement.decided_at is not null)
        limit 1 offset 0
      )
  )`)!;
}

/** The act's two doors: a standing sender rule decides the address, and sensitive mail stays in place. */
async function actFiling(
  tx: Tx, input: { accountId: string; address: string; appliedFolder: string; now: Date; admissionRuleId?: string; purchase?: SpamPurchase; billingPolicy?: BillingFilingPolicy },
  name: string, within: SQL, allowUrgentBilling: boolean,
): Promise<UnconfirmedRerouteResult> {
  // This exception is bound to the exact visible purchase, never a sender-wide bag.
  const clear = input.purchase && input.appliedFolder === "ohmail/Quarantine"
    ? currentSpamPurchase(input.accountId, input.address, input.purchase) : undefined;
  const filed = await fileWithoutRule(tx, input, {
    name,
    within: input.admissionRuleId === undefined ? within : and(within, or(
      eq(messages.senderCheck, "impersonation"),
      sql`not exists (
        select 1 from ${rulesTbl} where ${rulesTbl.id} = ${input.admissionRuleId}
          and ${rulesTbl.admittedThreadId} = ${messages.threadId}
      )`,
    ))!,
    admits: clear ?? automaticFilingAdmits(input.appliedFolder, allowUrgentBilling || !input.billingPolicy),
    billingPolicy: clear ? undefined : input.billingPolicy,
    allowUrgentBilling,
    decided: async (address) => {
      const existing = await findRulesByKey(tx, input.accountId, {
        kind: "sender", match: ruleMatchKey(address), subjectContains: null, bodyContains: null,
      });
      if (input.admissionRuleId === undefined) return existing.length > 0;
      if (existing.length !== 1 || existing[0]!.id !== input.admissionRuleId) return true;
      const [admission] = await tx.select({ id: rulesTbl.id }).from(rulesTbl)
        .where(and(eq(rulesTbl.id, input.admissionRuleId), automaticThreadAdmissionRule(input.accountId)));
      return admission === undefined;
    },
  });
  return filed === "decided" ? { skipped: "ruled", rerouted: [], heldElsewhere: [], lastSeq: null } : filed;
}

/** One door that files held letters with no rule: its bag, what it may read, and who it leaves alone. */
interface WithoutRuleDoor {
  name: string;
  /** The caller's bag over `messages` and `folder_state`. */
  within: SQL;
  /** Which letters this path may file. */
  admits: SQL;
  billingPolicy?: BillingFilingPolicy;
  allowUrgentBilling?: boolean;
  /** The address is not this door's; asked under the rule-key lock, before anything is read. */
  decided: (address: string) => Promise<boolean>;
  /** Said on each audit row beside the move, so a surface can tell this door's filings apart. */
  why?: "impersonation";
}

/**
 * The doors' one body: the erased account, the rule-key lock before the bag's mailbox locks, a
 * decided address skipped, the sender's held letters the door admits (none put back) filed, and an
 * automatic filing's audit row with its inverse per letter. Deny destinations only.
 */
async function fileWithoutRule(
  tx: Tx, input: { accountId: string; address: string; appliedFolder: string; now: Date }, door: WithoutRuleDoor,
): Promise<Omit<UnconfirmedRerouteResult, "skipped"> | "decided"> {
  const { accountId, appliedFolder } = input;
  if (!DECIDABLE_FOLDERS.has(appliedFolder) || admitsDestination(appliedFolder)) {
    throw new Error(`${door.name} files only to a deny destination, not ${appliedFolder}`);
  }
  const address = input.address.toLowerCase();
  if (await readAccountErasedAt(tx, dialect(tx), accountId) != null) throw new AccountErasedError(accountId);
  await lockAccountRuleKeys(tx, accountId);
  if (await door.decided(address)) return "decided";
  const filed = await rerouteWithoutRuleLocked(tx, { ...input, address }, door);
  for (const batch of automaticFilingAudits(accountId, appliedFolder, filed.rerouted, door.why)) {
    await tx.insert(auditLog).values(batch);
  }
  return filed;
}

/** Move the selected held letters after the account and sender-key locks have been taken. */
async function rerouteWithoutRuleLocked(
  tx: Tx, input: { accountId: string; address: string; appliedFolder: string; now: Date },
  door: Omit<WithoutRuleDoor, "name" | "decided" | "why">,
): Promise<Omit<UnconfirmedRerouteResult, "skipped">> {
  const { accountId, address, appliedFolder, now } = input;
  const held = await heldRowsForSender(tx, accountId, address, undefined, {
    skipPutBack: true, within: and(door.within, door.admits)!, billingPolicy: door.billingPolicy,
  });
  const fileable = held.filter((r) => {
    if (r.billingFiling === "advisory") return false;
    if (r.billingFiling === "urgent") return door.allowUrgentBilling === true;
    return appliedFolder !== IMPERSONATION_FILING_FOLDER || r.independentQuarantineEvidence !== false;
  });
  return rerouteHeldBag(tx, accountId, fileable, appliedFolder, now);
}

function* automaticFilingAudits(
  accountId: string, appliedFolder: string, rerouted: readonly AppliedScreenerRow[], reason?: "impersonation",
) {
  const why = reason === undefined ? {} : { why: reason };
  for (let i = 0; i < rerouted.length; i += DECISION_BATCH_MAX) {
    yield rerouted.slice(i, i + DECISION_BATCH_MAX).map((m) => ({
      accountId, action: auditAction("screener_auto_apply_move"),
      payload: { mailboxId: m.mailboxId, messageId: m.messageId, from: SCREENER_FOLDER, to: appliedFolder, ...why },
      inverse: { messageId: m.messageId, from: appliedFolder, to: SCREENER_FOLDER },
    }));
  }
}

/** Where the organizer's pass files a held letter that impersonates a company: Spam, never Screened. */
export const IMPERSONATION_FILING_FOLDER = "ohmail/Quarantine";
/** The most letters one call names: one statement's parameters stay well inside either store's bound. */
export const IMPERSONATION_FILING_IDS_MAX = 500;

/** What {@link fileImpersonationLetters} did. `tied`: the address has a rule, a contact or a put-back letter. */
export interface ImpersonationFilingResult extends Omit<UnconfirmedRerouteResult, "skipped"> {
  skipped?: "tied";
}

/**
 * The senders among `senders` (lower-cased) with a letter back at the gate that the impersonation pass
 * filed before: put back, moved to the Screener by hand, or returned by a reader's request. Such a
 * letter is never filed again, and its sender is the person's to decide.
 */
export async function impersonationReturnedSenders(
  tx: Tx, accountId: string, senders: readonly string[],
): Promise<Set<string>> {
  if (senders.length === 0) return new Set();
  const named = sql`${auditLog.payload}->>'messageId'`;
  const rows = await tx.selectDistinct({ address: sql<string>`lower(${messages.fromAddress})` }).from(auditLog)
    .innerJoin(messages, and(eq(messages.id, dialect(tx).castUuid(named)), eq(messages.accountId, auditLog.accountId)))
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(and(
      eq(auditLog.accountId, accountId), eq(auditLog.action, auditAction("screener_auto_apply_move")),
      sql`${auditLog.payload}->>'why' = 'impersonation'`, eq(folderState.desiredFolder, SCREENER_FOLDER),
      inArray(sql`lower(${messages.fromAddress})`, [...senders]),
    ));
  return new Set(rows.map((r) => r.address));
}

/**
 * "NOT SPAM", REMEMBERED — `folder_state.auto_filing_undone_at` as a person's move to `to` leaves it:
 * a return from Spam to the Screener or a company claim taken out of Spam is stamped like a
 * Put back, so its sender is never filed by the impersonation pass again, also after the letter is
 * read and gone. Every other row keeps its value. For the `set` of an upsert on `folder_state`.
 */
export function notSpamStampSql(tx: Tx, to: string, at: Date): SQL {
  const d = dialect(tx);
  return sql`case when ${folderState.autoFilingUndoneAt} is null
      and ${folderState.desiredFolder} = ${IMPERSONATION_FILING_FOLDER}
      and exists (
        select 1 from messages claim join mailboxes box on box.id = claim.mailbox_id
         where claim.id = ${folderState.messageId} and (claim.sender_check = 'impersonation' or ${to} = 'ohmail/Screener')
           and ${to} not in (${IMPERSONATION_FILING_FOLDER}, 'ohmail/Screened')
           and ${to} is distinct from box.trash_folder and ${to} is distinct from box.junk_folder
      ) then ${d.ts(at)} else ${folderState.autoFilingUndoneAt} end`;
}

/**
 * THE ORGANIZER'S PASS FILES A HELD LETTER THAT IMPERSONATES A COMPANY (mail 0184's switch): only the
 * named letters, each still held, still carrying the claim, with no code in it, a copy still on the
 * server and none put back, to Spam. No rule, contact, learning signal or routing decision: a claim is
 * a fact about the letter, and the address's later mail is the person's. The `no_ai` flag is not read:
 * the decision was made without a model. Nor is stored advice: {@link automaticFilingAdmits} keeps
 * every filing that rests on advice away from a held suggestion, because advice without evidence of
 * its own files nothing. This door rests on the letter's own claim, and a model that also says Spam
 * must not be what leaves the letter waiting. Under the rule-key lock, an address with any rule on it or
 * its domain, any contact, any letter the person put back, or a filing of this pass back at the gate
 * is skipped whole, so the pass files a letter once. Each filing's audit row says
 * `why: "impersonation"` and holds no mail content; Put back reads its inverse.
 */
export async function fileImpersonationLetters(
  tx: Tx, input: { accountId: string; address: string; messageIds: readonly string[]; now: Date },
): Promise<ImpersonationFilingResult> {
  if (input.messageIds.length === 0) return { rerouted: [], heldElsewhere: [], lastSeq: null };
  if (input.messageIds.length > IMPERSONATION_FILING_IDS_MAX) {
    throw new Error(`fileImpersonationLetters names at most ${IMPERSONATION_FILING_IDS_MAX} letters`);
  }
  const { accountId } = input;
  const filed = await fileWithoutRule(tx, { ...input, appliedFolder: IMPERSONATION_FILING_FOLDER }, {
    name: "fileImpersonationLetters",
    within: and(
      inArray(messages.id, [...input.messageIds]),
      eq(messages.senderCheck, "impersonation"),
      sql`${messages.unconfirmedHold} is not true`,
      sql`exists (select 1 from ${messageInstances} ci where ci.message_id = ${messages.id})`,
    )!,
    admits: isNull(messages.sensitivityCategory),
    why: "impersonation",
    decided: async (address) => {
      const named = sql`${ruleMatchKeySql(rulesTbl.match)}`;
      const [rule] = await tx.select({ id: rulesTbl.id }).from(rulesTbl).where(and(
        eq(rulesTbl.accountId, accountId),
        sql`((${rulesTbl.kind} = 'sender' and ${named} = ${address}) or (${rulesTbl.kind} = 'domain' and ${named} = ${domainOf(address)}))`,
      )).limit(1);
      if (rule !== undefined) return true;
      const [contact] = await tx.select({ id: contacts.id }).from(contacts)
        .where(and(eq(contacts.accountId, accountId), sql`lower(${contacts.address}) = ${address}`)).limit(1);
      if (contact !== undefined) return true;
      const [putBack] = await tx.select({ id: messages.id }).from(messages)
        .innerJoin(folderState, eq(folderState.messageId, messages.id))
        .where(and(eq(messages.accountId, accountId), senderIs(address), isNotNull(folderState.autoFilingUndoneAt)))
        .limit(1);
      return putBack !== undefined || (await impersonationReturnedSenders(tx, accountId, [address])).size > 0;
    },
  });
  return filed === "decided" ? { skipped: "tied", rerouted: [], heldElsewhere: [], lastSeq: null } : filed;
}

/** One held message by id, scoped to the account. `null` when it is not currently held. */
export async function heldRowById(tx: Tx, accountId: string, id: string): Promise<AppliedScreenerRow | null> {
  const rows = await heldRows(tx, accountId, eq(messages.id, id));
  return rows[0] ?? null;
}

/**
 * A letter the impersonation pass filed while the person still saw it waiting: their press is a decision
 * about its sender all the same ({@link ApplyScreenerDecisionInput.filedLetterId}). `null` for any other.
 */
export async function impersonationFiledRowById(tx: Tx, accountId: string, id: string): Promise<AppliedScreenerRow | null> {
  const rows = await heldRows(tx, accountId, and(eq(messages.id, id), isNull(folderState.autoFilingUndoneAt), sql`exists (
    select 1 from ${auditLog} where ${auditLog.accountId} = ${accountId} and ${auditLog.action} = ${auditAction("screener_auto_apply_move")}
      and ${auditLog.payload}->>'messageId' = ${id} and ${auditLog.payload}->>'why' = 'impersonation')`),
  undefined, undefined, IMPERSONATION_FILING_FOLDER);
  return rows[0] ?? null;
}

/**
 * Every held row for ONE sender, matched case-insensitively — account-wide unless `mailboxId`
 * narrows it. See `decide`'s own comment for why `lower()`, and {@link heldRows} for where the
 * one-organizer fence lives now that the mailbox filter is optional.
 */
export async function heldRowsForSender(
  tx: Tx, accountId: string, address: string, mailboxId?: string, o: HeldRowsOptions = {},
): Promise<AppliedScreenerRow[]> {
  return heldRows(tx, accountId, withPutBack(senderIs(address), o), mailboxId, o.billingPolicy);
}

/**
 * `skipPutBack` — leave out a message the person put back from automatic filing (mail 0138).
 * `within` — the caller's own bag over `messages` and `folder_state`: only rows it admits are read.
 * `billingPolicy` — classify each letter before automatic filing.
 */
export interface HeldRowsOptions { skipPutBack?: boolean; within?: SQL; billingPolicy?: BillingFilingPolicy }

/* AN AUTOMATIC DECISION NEVER FILES WHAT THE PERSON PUT BACK: the auto-apply pass reads the column
   as its sixth exclusion, and the act on suggestions decides through this door, so its held bag
   leaves those rows at the gate. A person's own decision still moves them. */
const withPutBack = (extra: SQL, o: HeldRowsOptions): SQL => {
  const put = o.skipPutBack === true ? sql`${extra} and ${folderState.autoFilingUndoneAt} is null` : extra;
  return o.within === undefined ? put : sql`${put} and ${o.within}`;
};

/**
 * Every held row for ONE domain — `domainOf`, translated to SQL — account-wide unless `mailboxId`
 * narrows it. See `decide`'s own comment for the three rejected shapes.
 */
export async function heldRowsForDomain(
  tx: Tx, accountId: string, domain: string, mailboxId?: string, o: HeldRowsOptions = {},
): Promise<AppliedScreenerRow[]> {
  return heldRows(tx, accountId, withPutBack(domainIs(tx, domain), o), mailboxId, o.billingPolicy);
}

function domainIs(tx: Tx, domain: string): SQL {
  /* BOTH HALVES THROUGH THE SEAM. `position(x IN y)` and `substring(x FROM n)` are SQL SYNTAX and
     not functions — the argument separator is a KEYWORD — which is why no list of function names
     ever caught them, and why the device store answers a syntax error at the query rather than a
     wrong result. Its own spellings take the arguments in the opposite order, so this is a member
     rather than a shared string. */
  const d = dialect(tx);
  const address = sql`lower(${messages.fromAddress})`;
  const at = d.strpos(address, sql`'@'`);
  return sql`
    ${at} > 0
    and ${d.substr(address, sql`${at} + 1`)} = ${domain}
  `;
}

/** Ids per read-back of the rows a press checked first. */
const HELD_CHECK_READ_BATCH = 500;

/**
 * DOES A PERSON'S PRESS MOVE THIS HELD ROW — `@trafficflow/core/sender-headers#heldMovesOnPress`,
 * copied for the header's reason and pinned equal by `screener-press-moves-one-rule.test.ts`
 * (services). The client's optimistic overlay asks core's, so the two cannot hide different rows.
 * A letter held for want of confirmation (mail 0176) is a claim here.
 */
export function heldRowMovesOnPress(
  r: Pick<AppliedScreenerRow, "senderCheck" | "fromAddress" | "authVerdict"> & { unconfirmedHold?: boolean },
  pressed: string, marked: "pressed" | "none" = "pressed",
): boolean {
  if (marked === "none" && storedAuthScreens(r.authVerdict)) return false;
  if (r.senderCheck === "none" && r.unconfirmedHold !== true) return true;
  return marked === "pressed" && r.fromAddress.trim().toLowerCase() === pressed.trim().toLowerCase();
}

/** The bag `read` answers, its rows the check never reached checked first and the bag read again. */
async function checkedBag(
  tx: Tx, accountId: string, read: () => Promise<AppliedScreenerRow[]>, check: ApplyScreenerDecisionInput["checkUnchecked"],
): Promise<AppliedScreenerRow[]> {
  const bag = await read();
  const unread = bag.filter((r) => r.senderCheck === null).map((r) => r.messageId);
  if (unread.length === 0 || !check) return bag;
  await check(tx, accountId, unread);
  return read();
}

/**
 * THE CLAIMS A PERSON'S SCREEN-OUT AT `address` FILES ALONE (mail 0150), from its checked held bag:
 * at a list address a person let in, the claims the press moves in a mailbox a press reaches. Empty
 * where the screen-out is the address's. Every door asks this, so such a subject never travels as a
 * decision about the address, which a store holding no claim would apply to the whole list.
 */
async function listClaimsFiledAlone(
  tx: Tx, accountId: string, address: string, bag: readonly AppliedScreenerRow[], marked: "pressed" | "none" = "pressed",
): Promise<AppliedScreenerRow[]> {
  const marks = bag.filter((r) => r.senderCheck === "impersonation" && heldRowMovesOnPress(r, address, marked));
  const reach = await readMailboxesTakingAPress(tx, accountId, marks.map((r) => r.mailboxId));
  const claims = marks.filter((r) => reach.has(r.mailboxId));
  const pressed = address.toLowerCase();
  return claims.length > 0 && (await readListAddressesLetIn(tx, accountId, [pressed])).has(pressed) ? claims : [];
}

/**
 * {@link listClaimsFiledAlone} AT A DOOR THAT WRITES NO DECISION ITSELF (a reader's): the sender's
 * held bag account-wide, checked first as a press checks it. Empty at an address no list posts as.
 */
export async function readListClaimsFiledAlone(
  tx: Tx, accountId: string, address: string, check: ApplyScreenerDecisionInput["checkUnchecked"], within?: SQL,
): Promise<AppliedScreenerRow[]> {
  if (!(await readListAddresses(tx, accountId, [address.toLowerCase()])).has(address.toLowerCase())) return [];
  return listClaimsFiledAlone(tx, accountId, address,
    await checkedBag(tx, accountId, () => heldRowsForSender(tx, accountId, address, undefined, { within }), check));
}

export interface ApplyScreenerDecisionInput {
  accountId: string;
  scope: "sender" | "domain";
  /**
   * The representative message's from-address, lower-cased — ALWAYS required regardless of
   * `scope`, on `decide`'s own shape: a domain decision still adds this ONE address as a contact
   * and still derives the domain FROM it (`domainOf(address)`), never from a second field a caller
   * could disagree with the first about.
   */
  address: string;
  /** Already validated by the caller: a member of {@link DECIDABLE_FOLDERS} that agrees with `decision`. */
  appliedFolder: string;
  decision: "yes" | "no";
  /** A press on a shared document moves only this letter, without teaching the address. */
  onlyMessageId?: string;
  /**
   * The letter pressed on had just been filed by the impersonation pass ({@link impersonationFiledRowById}):
   * it goes back to the gate first, marked as put back, so this decision moves it with the sender's rest.
   */
  filedLetterId?: string;
  /** Both a local decision and a forwarded one leave the service’s other shares waiting. */
  isRelayShare?: (address: string, name: string | null, subject: string, snippet: string) => boolean;
  /** The representative of a direct press. A pass sends no learning input. */
  learning?: { messageId: string; shownSuggestionId?: string; pressedAt?: Date };
  /** Dedup key for the learning signal — `screener:<message id>` on the HTTP door, `screener:<request id>` on the drain. */
  triggeringActionId: string;
  now: Date;
  billingPolicy?: BillingFilingPolicy;
  /** May file this independently advised letter when billing mail prevents a standing rule. */
  advisedMessageId?: string;
  purchase?: SpamPurchase;
  /**
   * Defaults `true`. The organizer's request drain never stamps `screening_baseline_at`, so it
   * passes `false`. `screening_baseline_at` gates which of an account's ALREADY-HELD mail counts
   * as pre-existing versus newly screened (see this function's own comment on the `setWhere`
   * above); it is account-wide with no per-mailbox fence to fall back on. Request signatures are
   * still owed — see `packages/organizer/src/request-drain.ts`'s own header — so until it lands, the
   * drain path must not be the one thing that can move this account-wide cutoff.
   */
  stampBaseline?: boolean;
  /**
   * Also apply the PROMOTED rule to this sender's mail that has already left the gate. Defaults
   * `true`, the same default `RulesService.create` carries, because the surfaces state the answer
   * either way. The decide files the HELD mail itself; this stamps `retro_requested_at` so
   * `rule-retro.ts` owns the rest — without it a sender with five messages waiting and four
   * hundred already in Reads had no door to the four hundred.
   */
  applyRetro?: boolean;
  /**
   * What the decision does over a subject whose bare key already has a rule. `converge`: the ACTING
   * row takes the decision and its twins go (a press). `skip`: a key with any row, enabled or
   * paused, is not this caller's, and NOTHING is written or filed (the auto-act pass). No default:
   * the branch is named at every caller.
   */
  overExisting: "converge" | "skip";
  /**
   * Write an address decision's promoted rule at the priority its domain's rules filing elsewhere
   * hold ({@link addressPriorityOver}), so the person's answer about this address outranks them.
   * Defaults `true`, as a press; the auto-act pass passes `false` and never overrules a domain rule.
   */
  liftOverDomain?: boolean;
  /**
   * WHO DECIDED — required, no default: the default would be the branch that licenses an
   * unsubscribe. `person` is a press (the HTTP door, a reader's request drained here); `pass` is
   * the auto-act pass. Only a person's decision stamps `rules.person_decided_at` on the promoted
   * rule, which is the automatic unsubscribe pass's whole licence to act.
   */
  decidedBy: "person" | "pass";
  /**
   * WHICH MARKED ROWS THE DECISION MOVES (mail 0148). `pressed`, the default: a person's press moves
   * a claim only from the address they pressed on, the row that told them; a domain press leaves
   * another address's claim to its own press. `none`: moves no claim and no row that FAILED
   * authentication. A pass's yes moves only rows the check cleared and the provider did not fail.
   */
  marked?: "pressed" | "none";
  /**
   * THE CALLER'S BAG (FIX-026): the held rows this decision may move, as the caller counted them —
   * its own predicate over `messages` and `folder_state`, read before this decision writes anything
   * and asked again after the check, so a press moves exactly what its offer showed. The held-release
   * contact line passes its offer's.
   */
  within?: SQL;
  /**
   * THE CHECK A PRESS RUNS FIRST (mail 0148): writes the identity fact for held rows the check has
   * not reached, by id, before anything moves (`@trafficflow/core#checkUncheckedById`; this package
   * does not import core). Without it such a row moves only on a press made on its own address.
   */
  checkUnchecked?: (tx: Tx, accountId: string, messageIds: readonly string[]) => Promise<void>;
}

/**
 * `@trafficflow/core/rule-order#addressPriorityOver`, pinned here for the header's reason (this
 * package does not import core); `screener-apply-lift.test.ts` holds the two equal. The lowest
 * priority at or above `held` meeting every domain rule filing elsewhere; `null` past the bound.
 */
export function addressPriorityOver(
  domainRules: readonly { priority: number; destination: string }[], destination: string, held: number,
): number | null {
  const finite = (p: number) => (Number.isFinite(p) ? p : 0);
  let need = finite(held);
  for (const r of domainRules) {
    if (r.destination !== destination) need = Math.max(need, finite(r.priority));
  }
  return need > RULE_PRIORITY_MAX ? null : need;
}

/** The addresses at a domain that an enabled rule for all their mail files anywhere but `appliedFolder`. */
async function sendersWithOwnRule(
  tx: Tx, accountId: string, domain: string, appliedFolder: string,
): Promise<ReadonlySet<string>> {
  const match = sql<string>`${ruleMatchKeySql(rulesTbl.match)}`;
  const rows = await tx.select({ match, destination: rulesTbl.destination }).from(rulesTbl).where(and(
    eq(rulesTbl.accountId, accountId), eq(rulesTbl.enabled, true), eq(rulesTbl.kind, "sender"),
    isNull(rulesTbl.subjectContains), isNull(rulesTbl.bodyContains), sql`${dialect(tx).domainOf(match)} = ${domain}`,
  ));
  return new Set(rows.filter((r) => canonicalNewsSpelling(r.destination) !== canonicalNewsSpelling(appliedFolder)).map((r) => r.match));
}

/** A mailbox whose held bag this decision could NOT touch — the caller decides what to do about it. */
export interface HeldElsewhereMailbox {
  mailboxId: string;
  /** How many of the sender's messages are held there, so a response can be honest about scale. */
  held: number;
}

export interface ApplyScreenerDecisionResult {
  /**
   * The one rule under the subject's key afterwards — inserted, or the acting row converged onto;
   * `null` when skipped, and when the decision filed claims alone ({@link claimsOnly}).
   */
  createdRuleId: string | null;
  /** Always empty since the decision converges the key: kept for the wire shape callers answer with. */
  retargetedRuleIds: string[];
  /**
   * `ruled`: `overExisting: "skip"` met a key with a rule, and nothing was written or filed.
   * `identity`: a pass's yes met held mail carrying the identity fact (mail 0148), and nothing was
   * written or filed — only a person's press admits that sender.
   * `sensitive`: a pass's decision met sensitive held mail, such as a code or a reset,
   * and nothing was written or filed — the person decides that sender.
   * `unconfirmed`: a held letter lacked the evidence needed to promote an automatic Spam rule.
   * `billing_review`: a billing letter requires an individual decision. The sender stays in review.
   */
  skipped?: "ruled" | "identity" | "sensitive" | "unconfirmed" | "billing_review";
  /** The subset of the held bag this decision ACTUALLY re-routed — see `decide`'s own `desired=Screener` guard. */
  rerouted: AppliedScreenerRow[];
  /** The LAST `change_log` seq this call emitted — an HTTP caller re-emits it as `X-Sync-Seq` on an idempotent replay. `null` when it emitted none. */
  lastSeq: bigint | null;
  /**
   * Mailboxes holding this sender's mail that this install does NOT organize (role read under
   * lock, per mailbox). Nothing was written there. The HTTP door turns each into an
   * `organizer_requests` row and says so in its response; the drain leaves them — the requesting
   * side already queued its own, and a drain that re-queued would ping-pong two installs.
   */
  heldElsewhere: HeldElsewhereMailbox[];
  /**
   * A press filed individual shared documents or list claims alone. No rule, contact
   * or learning signal was written, so no address decision may travel for it. `elsewhere`: the
   * claims held in mailboxes this install does not organize; nothing was written there.
   */
  claimsOnly?: { elsewhere: AppliedScreenerRow[] };
}

/**
 * A PASS ASKED TO LET A SENDER IN (owner ruling 2026-11-02): only a person's press admits a stranger,
 * so the door refuses before it reads or writes anything. A pass's deny still files.
 */
export class PassMayNotAdmitError extends Error {
  readonly code = "pass_may_not_admit";
  constructor() {
    super("a pass may not let a sender in: only a person's press admits");
    this.name = "PassMayNotAdmitError";
  }
}

/**
 * THE ONE IMPLEMENTATION. The screening baseline, the subject's ONE rule (the key converged onto
 * its acting row, or the promoted rule where it has none), contacts, the held-bag re-route
 * (guarded on `desired_folder = 'ohmail/Screener'`: a row that moved on keeps where it went),
 * `change_log` for every write, and the learning signal. The bag is read
 * ACCOUNT-WIDE and written per mailbox behind a `FOR SHARE` role lock — only mailboxes this
 * install organizes move; the rest return as `heldElsewhere`. FENCES FIRST (it writes
 * `account_settings`, `erasure-fence.ts`'s rule), then the account's rule-key lock, before the
 * first `rules` statement and the bag's mailbox locks.
 */
export async function applyScreenerDecision(
  tx: Tx, input: ApplyScreenerDecisionInput,
): Promise<ApplyScreenerDecisionResult> {
  if (input.decidedBy === "pass" && input.decision === "yes") throw new PassMayNotAdmitError();
  const {
    accountId, scope, address, appliedFolder, decision, triggeringActionId, now,
    stampBaseline = true, applyRetro = true, overExisting, liftOverDomain = true, decidedBy, marked = "pressed",
  } = input;
  const domain = domainOf(address);

  const erasedAt = await readAccountErasedAt(tx, dialect(tx), accountId);
  if (erasedAt != null) throw new AccountErasedError(accountId);


  // The screening baseline, stamped on the first decide and never again — see `decide`'s own
  // header  for the full argument; `setWhere: isNull(...)` is what makes a later decide
  // a no-op here rather than a re-stamp that drags the cutoff forward. `stampBaseline` false skips
  // this write entirely — see the field's own doc comment on `ApplyScreenerDecisionInput`.
  if (stampBaseline) {
    await tx.insert(accountSettings).values({
      accountId, screeningBaselineAt: now, updatedAt: now,
    }).onConflictDoUpdate({
      target: accountSettings.accountId,
      set: { screeningBaselineAt: now, updatedAt: now },
      setWhere: isNull(accountSettings.screeningBaselineAt),
    });
  }

  /* THE RULE-KEY LOCK, after the settings row and before the first `rules` statement and every
     mailbox lock the held bag takes below: every rules writer keeps that order. The contact row
     follows it, as on "Not junk, always allow", so the two never wait on each other crosswise. */
  await lockAccountRuleKeys(tx, accountId);

  /* THE ACCOUNT'S MAILBOX ROWS, right after the rule-key lock and before the list row, the first
     `rules` statement and its delta: a hosted write group takes its mailbox row FOR UPDATE first and
     the list row, `messages` and the counter after it, so a press holding one of those when it asked
     the row was that group's deadlock partner (40P01, a 500 on the press). */
  await lockAccountMailboxes(tx, accountId);

  if (input.filedLetterId !== undefined) {
    await tx.update(folderState).set({ desiredFolder: SCREENER_FOLDER, autoFilingUndoneAt: now }).where(and(
      eq(folderState.messageId, input.filedLetterId), eq(folderState.accountId, accountId),
      eq(folderState.desiredFolder, IMPERSONATION_FILING_FOLDER),
      // Only where this install files: another organizer's mailbox hears of the decision by request.
      sql`exists (select 1 from messages fm join mailboxes fb on fb.id = fm.mailbox_id
        where fm.id = ${folderState.messageId} and fb.organizer_role = 'organizer' and fb.status <> 'disabled')`,
    ));
  }

  /* A LIST ADDRESS'S ROW (mail 0150) is LOCKED now, after the rule-key lock and before the first delta,
     the order every writer of the table keeps. A yes there consents brands, decided below from what the
     press MOVES (only a person's press on the address moves a claim); a no files its claims alone. */
  const pressed = address.toLowerCase();
  const listed = await lockListAddress(tx, accountId, pressed);
  const consents = decision === "yes" && listed;

  /* THE ACT NEVER ADMITS A MARKED SENDER (mail 0148), asked of the bag before the first rules,
     contacts or move statement: a pass's yes over held mail whose name claims a brand its address
     does not own leaves the sender waiting and writes nothing of the decision. A row the check
     never reached (NULL) counts as marked here: this door cannot compute the fact, and the act
     checks its senders' rows before it decides (fail closed). A letter held for want of
     confirmation (mail 0176) is marked here too. A person's press stands; the row told them. The
     act stamps no baseline (`stampBaseline: false`). */
  const automatic = decidedBy === "pass";
  const readHeld = (within?: SQL, billingPolicy?: BillingFilingPolicy) => {
    const held = { skipPutBack: automatic, within, billingPolicy };
    return scope === "domain"
      ? heldRowsForDomain(tx, accountId, domain, undefined, held)
      : heldRowsForSender(tx, accountId, address, undefined, held);
  };
  if (!automatic && input.onlyMessageId) {
    const letter = await readHeld(and(input.within, eq(messages.id, input.onlyMessageId)));
    const filed = await rerouteHeldBag(tx, accountId, letter, appliedFolder, now);
    return {
      createdRuleId: null, retargetedRuleIds: [], ...filed,
      claimsOnly: { elsewhere: filed.heldElsewhere.length ? letter : [] },
    };
  }
  const passAdmits = automatic && decision === "yes";
  if (passAdmits) {
    const bag = await readHeld();
    if (bag.some((r) => r.senderCheck !== "none" || r.unconfirmedHold)) {
      return { createdRuleId: null, retargetedRuleIds: [], rerouted: [], lastSeq: null, heldElsewhere: [], skipped: "identity" };
    }
  }
  /* A PASS NEVER FILES A SENSITIVE LETTER: its bag holding one (a code, a reset) leaves the sender
     whole for the person, before anything is written. A person's press still moves it. */
  if (automatic) {
    if (input.purchase && !(await readHeld(currentSpamPurchase(accountId, pressed, input.purchase))).length) {
      return { createdRuleId: null, retargetedRuleIds: [], rerouted: [], lastSeq: null, heldElsewhere: [], skipped: "unconfirmed" };
    }
    const sensitive = await readHeld(sql`not ${automaticFilingAdmits()}`);
    if (sensitive.length > 0) {
      return { createdRuleId: null, retargetedRuleIds: [], rerouted: [], lastSeq: null, heldElsewhere: [], skipped: "sensitive" };
    }
  }

  // Recheck the promotion under the mailbox locks. A neighbour may have arrived after planning.
  if (automatic) {
    const checked = input.billingPolicy ? await readHeld(undefined, input.billingPolicy) : undefined;
    if (checked?.some((r) => r.billingFiling)) {
      const withheld: ApplyScreenerDecisionResult = {
        createdRuleId: null, retargetedRuleIds: [], rerouted: [], lastSeq: null, heldElsewhere: [], skipped: "billing_review",
      };
      if (input.advisedMessageId === undefined || scope !== "sender") return withheld;
      const existing = await findRulesByKey(tx, accountId, {
        kind: "sender", match: ruleMatchKey(pressed), subjectContains: null, bodyContains: null,
      });
      if (existing.length !== 0) return { ...withheld, skipped: "ruled" };
      // Both locks are already held. File only the advised copy in this transaction.
      const filed = await rerouteWithoutRuleLocked(tx, { accountId, address: pressed, appliedFolder, now }, {
        within: and(
          eq(messages.id, input.advisedMessageId),
          eq(messages.authVerdict, "pass"),
          sql`exists (select 1 from ${messageInstances} ci where ci.message_id = ${messages.id})`,
        )!,
        admits: automaticFilingAdmits(appliedFolder),
        billingPolicy: input.billingPolicy,
      });
      for (const batch of automaticFilingAudits(accountId, appliedFolder, filed.rerouted)) {
        await tx.insert(auditLog).values(batch);
      }
      return { ...withheld, ...filed };
    }
    const unsupported = checked
      ? appliedFolder === IMPERSONATION_FILING_FOLDER && checked.some((r) => !r.independentQuarantineEvidence)
      : (await readHeld(or(
        hasAdvisoryHoldReason(),
        appliedFolder === IMPERSONATION_FILING_FOLDER ? sql`not ${quarantineEvidence(false)}` : undefined,
      ))).length > 0;
    if (unsupported) {
      return { createdRuleId: null, retargetedRuleIds: [], rerouted: [], lastSeq: null, heldElsewhere: [], skipped: "unconfirmed" };
    }
  }

  const readBag = async () => {
    if (!automatic) {
      const bag = await readHeld(input.within);
      return bag.filter(r => !input.isRelayShare?.(r.fromAddress, r.fromName, r.subject, r.snippet));
    }
    const bag = await readHeld(and(input.within, automaticFilingAdmits(appliedFolder)), input.billingPolicy);
    return bag.filter((r) => !r.billingFiling);
  };
  /* A CALLER'S BAG IS READ BEFORE THIS DECISION WRITES ANYTHING (FIX-026): the rule and the contact
     written below change what it admits, and the press moves what its offer counted. Its unchecked
     rows are checked first and the bag is asked again over the facts just written. */
  const readCallerBag = (): Promise<AppliedScreenerRow[]> => checkedBag(tx, accountId, readBag, input.checkUnchecked);
  const callerBag = input.within === undefined ? null : await readCallerBag();

  /* A PERSON'S SCREEN-OUT ON A LIST ADDRESS THEY LET IN, WHOSE HELD MAIL HOLDS CLAIMS a press can
     reach, files those claims alone: anyone on the list can write as its address, so a forgery
     decides nothing about the list's own mail. No rule, contact or learning signal. At a list
     address nobody let in (`List-Post` is the sender's to write), or with every claim in a removed
     or stood-down mailbox, the press is the address's, below. */
  if (listed && decision === "no" && scope === "sender" && decidedBy === "person") {
    const claims = await listClaimsFiledAlone(tx, accountId, address, callerBag ?? await readCallerBag(), marked);
    if (claims.length > 0) {
      const filed = await rerouteHeldBag(tx, accountId, claims, appliedFolder, now);
      const away = new Set(filed.heldElsewhere.map((h) => h.mailboxId));
      return {
        createdRuleId: null, retargetedRuleIds: [], ...filed,
        claimsOnly: { elsewhere: claims.filter((r) => away.has(r.mailboxId)) },
      };
    }
  }

  // Read inside the decide's own transaction, so the priority answers the rules this write sees.
  const priority = scope === "sender" && liftOverDomain && domain !== ""
    ? addressPriorityOver(
        (await tx.select({ priority: rulesTbl.priority, destination: rulesTbl.destination }).from(rulesTbl)
          .where(and(
            eq(rulesTbl.accountId, accountId), eq(rulesTbl.enabled, true), eq(rulesTbl.kind, "domain"),
            sql`${ruleMatchKeySql(rulesTbl.match)} = ${domain}`,
          ))).map((r) => ({ priority: r.priority, destination: canonicalNewsSpelling(r.destination) })),
        canonicalNewsSpelling(appliedFolder), 0,
      ) ?? 0
    : 0;
  /* ONE RULE PER KEY: the subject's bare key converges onto its ACTING row, which takes the
     decision (the place, on, the higher priority, the person's stamp); a Screener decision keeps a
     manual or migrated row's provenance and makes anything else `promoted`, never `manual`. A key
     with no row gets the promoted rule. The backlog this decision does NOT reach is re-asked when
     the routing moved: the held bag is re-routed below, everything filed before is `rule-retro.ts`'s. */
  const kind = scope === "domain" ? "domain" : "sender";
  const match = scope === "domain" ? domain : address;
  const retro: RuleRowWrite = { retroRequestedAt: now, retroDoneAt: null, retroCursor: null, retroMoved: 0 };
  const wrote = await writeRuleUnderKey(tx, {
    accountId, now, overExisting,
    key: { kind, match: ruleMatchKey(match), subjectContains: null, bodyContains: null },
    match,
    diff: (row) => {
      const d: RuleRowWrite = {};
      if (canonicalNewsSpelling(row.destination) !== canonicalNewsSpelling(appliedFolder)) d.destination = appliedFolder;
      if (!row.enabled) d.enabled = true;
      if (priority > row.priority) d.priority = priority;
      const provenance = keptProvenance(row.provenance, "promoted");
      if (provenance !== row.provenance) d.provenance = provenance;
      if (decidedBy === "person" && row.personDecidedAt === null) d.personDecidedAt = now;
      /* A person's first yes on a domain rule is consent the hold for want of confirmation reads (mail
         0176), so its walk takes the domain's held letters as a new rule's would. */
      const consents = kind === "domain" && decision === "yes" && d.personDecidedAt !== undefined;
      if (applyRetro) return d.destination !== undefined || d.enabled === true || consents ? { ...d, ...retro } : d;
      // Moved with past mail declined: a walk still owed ends here.
      return d.destination !== undefined ? { ...d, retroDoneAt: endOwedWalk(tx, now) } : d;
    },
    insert: {
      destination: appliedFolder, provenance: "promoted", enabled: true, priority,
      // NULL when declined — "nobody asked" is a different fact from "asked and finished", and the
      // worker's owed predicate reads exactly that difference.
      retroRequestedAt: applyRetro ? now : null,
      personDecidedAt: decidedBy === "person" ? now : null,
    },
  });
  if (wrote.op === "skipped") {
    return { createdRuleId: null, retargetedRuleIds: [], rerouted: [], lastSeq: null, heldElsewhere: [], skipped: "ruled" };
  }
  // Both validators refuse a domain yes on a shared provider before here; this is the door's belt.
  if (wrote.op === "refused") throw new SharedProviderDomainError(domain);
  // Tracked and returned so an HTTP caller can re-emit it as `X-Sync-Seq` on an idempotent
  // replay — `claimIdempotencyKey`'s own `seq` field. The drain has no such replay contract and
  // simply discards it.
  let lastSeq = wrote.lastSeq;

  if (decision === "yes") {
    // A person's press is a person's contact; the act's is inferred (mail 0148), and the identity
    // fact still holds what only inference admitted.
    const source = decidedBy === "person" ? "person" : "inferred";
    await tx.insert(contacts).values({ accountId, address, source })
      .onConflictDoNothing({ target: [contacts.accountId, contacts.address] });
    if (source === "person") await upgradeContactsToPerson(tx, accountId, [address]);
  }

  const heldMail = callerBag ?? await readBag();

  /* A PRESS CHECKS WHAT IT WOULD MOVE FIRST, as the gate release does: the rows the check never
     reached get the fact through the caller's checker and are read back, so an unchecked claim at
     another address is marked before anything moves. A pass's yes refused every unchecked row above;
     a caller's bag was checked when it was read. */
  const unchecked = passAdmits || callerBag !== null ? [] : heldMail.filter((r) => r.senderCheck === null).map((r) => r.messageId);
  if (unchecked.length > 0 && input.checkUnchecked) {
    await input.checkUnchecked(tx, accountId, unchecked);
    for (let i = 0; i < unchecked.length; i += HELD_CHECK_READ_BATCH) {
      const read = await tx.select({ id: messages.id, senderCheck: messages.senderCheck, brand: messages.senderCheckBrand })
        .from(messages).where(inArray(messages.id, unchecked.slice(i, i + HELD_CHECK_READ_BATCH)));
      const checked = new Map(read.map((r) => [r.id, r]));
      for (const r of heldMail) {
        const c = checked.get(r.messageId);
        if (c) { r.senderCheck = c.senderCheck ?? null; r.senderCheckBrand = c.brand ?? null; }
      }
    }
  }

  // A claim, or a row nobody checked, moves only on a press made on its own address; a row its
  // provider failed never moves on a pass's yes.
  const movable = (r: AppliedScreenerRow): boolean =>
    passAdmits ? r.senderCheck === "none" && !r.unconfirmedHold && !storedAuthScreens(r.authVerdict)
      : heldRowMovesOnPress(r, address, marked);
  /* A SENDER AT THE DOMAIN WITH A RULE OF THEIR OWN STAYS WITH IT, waiting letters included ("ask me again" is such a
     rule): an address ranks before its domain, and the decision was not about them. The letter's own sender goes along. */
  const ruled = scope === "domain" ? await sendersWithOwnRule(tx, accountId, domain, appliedFolder) : new Set<string>();
  const follows = (r: AppliedScreenerRow): boolean =>
    ruleMatchKey(r.fromAddress) === ruleMatchKey(pressed) || !ruled.has(ruleMatchKey(r.fromAddress));
  const moved = await rerouteHeldBag(tx, accountId, heldMail.filter((r) => movable(r) && follows(r)), appliedFolder, now);
  if (moved.lastSeq !== null) lastSeq = moved.lastSeq;
  const { rerouted, heldElsewhere } = moved;

  /* …THE BRANDS OF THE CLAIMS THIS PRESS MOVED, and only those: the bag was fixed before any write (a
     caller's `within` is what its offer counted), so a claim the person was never shown is neither
     moved nor consented, and its brand cannot admit the next forgery. Another brand still waits; a
     claim that failed authentication consents nothing. */
  if (consents) {
    const brands = rerouted.filter((r) => !storedAuthScreens(r.authVerdict)).map((r) => r.senderCheckBrand ?? "");
    if (brands.some((b) => b !== "")) await consentListBrands(tx, accountId, pressed, brands);
  }

  await recordLearningSignal(tx, accountId, {
    triggeringActionId,
    kind: "screener",
    senderAddress: scope === "domain" ? null : address,
    senderDomain: scope === "domain" ? domain : null,
    destination: appliedFolder,
    label: "positive",
  });

  const representative = input.learning && rerouted.find(row => row.messageId === input.learning?.messageId);
  if (decidedBy === "person" && representative && input.learning && wrote.ruleId) {
    await recordScreenerChoice(tx, { accountId, mailboxId: representative.mailboxId }, {
      ...input.learning, decisionId: wrote.ruleId, actionId: `${triggeringActionId}:${lastSeq}`,
      chosen: appliedFolder, at: now,
    });
  }

  return { createdRuleId: wrote.ruleId, retargetedRuleIds: [], rerouted, lastSeq, heldElsewhere };
}
