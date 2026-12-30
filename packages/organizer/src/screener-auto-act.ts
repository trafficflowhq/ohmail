import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type AnyColumn,
  type SQL,
} from "drizzle-orm";
import { dialect } from "@trafficflow/db/dialect";
import {
  accountSettings,
  accounts,
  folderState,
  messageInstances,
  messages,
  routingDecisions,
  applyScreenerDecision,
  rerouteAdvisedLetter,
  rerouteUnconfirmedHeld,
  unconfirmedSql,
  recordChanges,
  fencedAccountWrite,
  lockAccountMailboxes,
  lockAccountRuleKeys,
  AccountErasedError,
  OrganizedElsewhereError,
  MailboxErasedError,
  MailboxNotFoundError,
  SCREENER_SUGGESTION_PROVENANCE,
  type LedgerTx,
  type ScreenerActRefusal,
  pendingFilingSuggestions,
  type StoredSenderSuggestion,
  pendingAdviceAfterThreadAdmission,
  automaticThreadAdmissionRule,
  ruleMatchKeySql,
  rules as rulesTbl,
  automaticFilingAdmits,
  advisedLetterAdmits,
  type AccountRelations,
  resolveCutline,
  onServerPool,
  senderIsActiveSql,
  heldSenderKeysSql,
  heldArrivedInsideSql,
  senderIsDecidedSql,
  heldSortKey,
  notGoneSql,
  readGoneMailboxIds,
  readOwnAddresses,
  readListAddressesLetIn,
  decisionCanBeApplied,
  readRequestEligibility,
  DECIDABLE_FOLDERS,
  SCREENER_FOLDER,
  SCREENER_ACT_TRIGGER_PREFIX,
  type ResolvedCutline,
  type Tx,
} from "@trafficflow/db";
import { capabilityForKind } from "@trafficflow/core/adapters/organizer-lease";
import {
  correspondentsAmong,
  sendersAnsweringOwnWriting,
  heldLettersReplyingIntoAccepted,
  lettersRulesClaim,
  makeDrizzleRepo,
  hasHeldReplyIntoAccepted,
  readScreeningEvidence,
  readScreeningProtection,
  screeningAddress,
  sentProtection,
} from "@trafficflow/core/adapters/drizzle-repo";
import { SENDER_CHECK_BACKFILL_BATCH, writeSenderChecks } from "./sender-check-backfill.js";
import {
  CAP_CONFIDENCE,
  clearSpam,
  modelCalledSpam,
  senderCheck,
  type ScreeningEvidence,
  isAdvisoryHoldReason,
  CAMPAIGN_APPEAL_REASON,
  MODEL_IMPERSONATION_REASON,
  claimedIdentity,
  billingFilingPolicy,
  canonicalDestination,
  customMailDomain,
  isAuthenticatedOwnDomain,
  declineBlocksFiling,
  denyMayRuleTheAddress,
  effectForDestination,
  silentLogger,
  type Destination,
  type Logger,
} from "@trafficflow/core/mail";

/** Filing reads saved advice only. A confident Spam answer covers the advised letter.
 * A standing decision needs independent evidence about the confirmed sender.
 * Only a person may admit a sender. */
export const SCREENER_ACT_DENY_BAR = CAP_CONFIDENCE;

/** Senders one account may be filed for in one cycle — the reconciler's per-cycle move budget. */
export const SCREENER_ACT_SENDERS_PER_CYCLE = 50;

/**
 * A COPY ON RECORD: the server held this letter at the last read. The reaper tombstones a letter
 * left without one only after a read saw it go, or hourly, so every letter this pass reads to act
 * on asks it here.
 */
const copyOnRecord = (id: SQL | AnyColumn): SQL =>
  sql`exists (select 1 from ${messageInstances} cr where cr.message_id = ${id})`;

export interface ScreenerAutoActDeps {
  /** Scope to ONE account — the caller loops its served accounts. */
  accountId: string;
  log?: Logger;
  accountRows?: (db: Tx) => Promise<AccountRelations>;
  now?: () => Date;
  /** Test seam. Default {@link SCREENER_ACT_SENDERS_PER_CYCLE}. */
  sendersPerCycle?: number;
  /** Test seam. Default {@link SCREENER_ACT_DENY_BAR}. */
  denyBar?: number;
  /** The account_settings row the caller already read this cycle; absent ⇒ the pass reads it. */
  settings?: ScreenerAutoActSettings;
  /** The cycle clock, checked between pages and before each filing after the first. */
  until?: () => boolean;
  /**
   * The pass's OWN consent, and nothing else arms it. Never `screener_auto_apply_at`: that switch
   * says "Deterministic rules only — no AI". Every production caller passes
   * {@link screenerActConsentFrom}; the callers census holds that.
   */
  consent: ScreenerActConsent | null;
  /** Hears a sender's failure before it is swallowed — the worker's runner, which announces a
   *  database connection fault for the shard; the pass goes on to the next sender either way. */
  noteFault?: (err: unknown) => void;
}

/** A given consent to act on suggestions. Asked again per sender, under the account's row lock. */
export interface ScreenerActConsent {
  stillGiven(tx: Tx): Promise<boolean>;
}

/**
 * THE ONE CONSENT the act takes: `account_settings.screener_auto_act_at` set AND the
 * account's AI switch on, one statement. The per-account AI off switch outranks every AI consent,
 * so either one off stops the next sender.
 */
export function screenerActConsentFrom(accountId: string): ScreenerActConsent {
  return {
    async stillGiven(tx: Tx): Promise<boolean> {
      const rows = await tx
        .select({ accountId: accountSettings.accountId })
        .from(accountSettings)
        .innerJoin(accounts, eq(accounts.id, accountSettings.accountId))
        .where(
          and(
            eq(accountSettings.accountId, accountId),
            isNotNull(accountSettings.screenerAutoActAt),
            eq(accounts.aiEnabled, true),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },
  };
}

type SettingsRow = typeof accountSettings.$inferSelect;

/**
 * The cutline's three answers — the one PK row this pass starts from once it has a consent. A
 * caller that already read that row for the same drain hands it over, so the pass costs the drain
 * no extra statement (the local engine's idle-drain ratchet counts it).
 */
export interface ScreenerAutoActSettings {
  screeningBaselineAt: SettingsRow["screeningBaselineAt"];
  dormancyDays: SettingsRow["dormancyDays"];
  screeningScope: SettingsRow["screeningScope"];
  /** The act's consent column off the same row; NULL ⇒ the pass reads nothing more. */
  screenerAutoActAt: SettingsRow["screenerAutoActAt"];
}

export interface ScreenerAutoActResult {
  /** False ⇒ the consent is not given; nothing past it was read. */
  ran: boolean;
  /** Waiting senders considered. */
  examined: number;
  /** Senders filed by this pass. */
  filed: number;
  /** Senders left waiting — no advice, below the bar, advice to let them in, or a place a decision may not file to. */
  kept: number;
  /**
   * Senders whose apply REFUSED. They stay in the Screener with their suggestion and their Apply
   * button, which is the recoverable state: nothing is claimed to have happened, and the person's
   * own press still works. The class is logged per sender.
   */
  failed: number;
  /** Destination → how many senders went there. */
  destinations: Record<string, number>;
  /** True when the clock or filing budget stopped this pass. */
  capped: boolean;
  /** True ⇒ the consent was withdrawn part-way through; the rest was NOT filed. */
  revoked: boolean;
  /** Senders left waiting because this account wrote to them — counted inside {@link kept}. */
  correspondents: number;
  /** Senders with unconfirmed letters considered for individual filing, counted inside kept. */
  unconfirmedDenies: number;
  /** Senders with confirmed letters considered for individual filing, counted inside kept. */
  crowdDenies: number;
}

const EMPTY = (): ScreenerAutoActResult => ({
  ran: false,
  examined: 0,
  filed: 0,
  kept: 0,
  failed: 0,
  destinations: {},
  capped: false,
  revoked: false,
  correspondents: 0,
  unconfirmedDenies: 0,
  crowdDenies: 0,
});

/** A waiting sender and the decision their stored advice amounts to. */
interface ActPlan {
  address: string;
  appliedFolder: Destination;
  /** Always a deny: the act never lets a sender in. */
  decision: "no";
  /** The message the advice was bought about — the learning signal's dedup key. */
  messageId: string;
  /** The stored suggestion row — where a refusal is recorded, and cleared. */
  suggestionId: string;
  /** Whether that row already carries a refusal, so a filing clears it. */
  refused: boolean;
  /** The advised message's provider confirmed its sender (`pass`). NULL and every other verdict do not. */
  confirmed: boolean;
  /**
   * A deny that may stand as a rule on the address: advice on a confirmed letter whose stored reason
   * is a fact about that letter (`denyMayRuleTheAddress`), at no list address a person let in.
   */
  standing: boolean;
  purchase?: { spellings?: string[]; id: string; relations?: AccountRelations; forged?: boolean };
  campaignAppeal?: true;
  claimedBrand?: string;
}

interface Advice {
  id: string;
  messageId: string;
  destination: string;
  confidence: number | null;
  rationale?: string | null;
  snapshot?: {
    decision: string;
    holdReason?: string;
    modelSpam?: boolean;
    modelDestination?: string;
    modelConfidence?: number;
  };
  snippet?: string;
  actRefusal?: string | null;
  /** Required: an advice shape without the verdict must not read as confirmed. */
  authVerdict: string | null;
  mailboxAddress: string;
  /** Required: an advice shape without the reason must not read as one that may rule. */
  senderReason: string | null;
  fromName?: string | null;
  subject?: string;
  personalized?: boolean;
}

/**
 * THE ONE PREDICATE, read off the SAME functions the manual door validates with. A destination
 * outside `DECIDABLE_FOLDERS` (an invention, or `ohmail/Screener` itself) is refused rather than
 * coerced, and the yes/no side is `effectForDestination`, never a second table — so the act cannot
 * file where a press could not. Advice to let the sender in is no plan: only a person admits.
 * `null` ⇒ leave this sender waiting.
 */
export function plannedDecision(
  address: string,
  advice: Advice | undefined,
  bars: { deny: number },
  /** A list address the person let in (mail 0150): anyone on it writes as it, so one letter is all a deny may reach. */
  letInList: boolean,
  ownDomains?: ReadonlySet<string>,
  screening?: ScreeningEvidence,
  relations?: AccountRelations,
): ActPlan | null {
  if (!advice) return null;
  const confirmed = advice.authVerdict === "pass";
  const common = {
    address,
    decision: "no" as const,
    messageId: advice.messageId,
    suggestionId: advice.id,
    refused: advice.actRefusal != null,
    confirmed,
  };
  if (advice.snapshot) {
    const signals = senderCheck({
      fromAddress: address,
      fromName: advice.fromName,
      subject: advice.subject ?? "",
      snippet: advice.snippet ?? "",
      authVerdict: advice.authVerdict,
      screening,
    });
    const answer = clearSpam(advice.snapshot, signals);
    if (answer) {
      if (
        answer.decision === "hold" ||
        answer.confidence < bars.deny ||
        (!screening &&
          (advice.snapshot.holdReason || letInList || ownDomains?.has(customMailDomain(address))))
      )
        return null;
      return {
        ...common,
        appliedFolder: answer.destination,
        purchase: { id: advice.id, relations, forged: !!signals.excluded },
        standing:
          confirmed &&
          !signals.excluded &&
          !advice.personalized &&
          advice.destination === answer.destination &&
          (advice.confidence ?? 0) >= bars.deny &&
          denyMayRuleTheAddress(advice.senderReason) &&
          !billingFilingPolicy({
            fromAddress: address,
            fromName: advice.fromName ?? null,
            subject: advice.subject ?? "",
          }),
      };
    }
    // A stored filing score can come from a sender check. It cannot replace a missing model score.
    if (advice.destination === "ohmail/Quarantine" && advice.snapshot.modelConfidence === undefined)
      return null;
    if (modelCalledSpam(advice.snapshot) || advice.personalized) return null;
  }
  return independentDecision(common, advice, bars.deny, letInList, ownDomains);
}

function independentDecision(
  common: Pick<ActPlan, "address" | "decision" | "messageId" | "suggestionId" | "refused" | "confirmed">,
  advice: Advice,
  denyBar: number,
  letInList: boolean,
  ownDomains?: ReadonlySet<string>,
): ActPlan | null {
  const { address, confirmed } = common;
  if (isAdvisoryHoldReason(advice.senderReason)) return null;
  if (isAuthenticatedOwnDomain(address, advice.mailboxAddress, advice.authVerdict)) return null;
  const identity = {
    fromAddress: address,
    fromName: advice.fromName ?? null,
    subject: advice.subject ?? "",
    legacyImpersonation: advice.senderReason === "impersonation",
  };
  const folder = canonicalDestination(advice.destination);
  if (
    folder === "ohmail/Screened" &&
    (declineBlocksFiling(advice.rationale ?? "") || advice.snapshot?.decision === "hold")
  ) {
    return null;
  }
  const modelClaim = advice.senderReason === MODEL_IMPERSONATION_REASON;
  const claimedBrand = modelClaim ? claimedIdentity(identity)?.brand : undefined;
  if (modelClaim && (!claimedBrand || folder !== "ohmail/Quarantine")) return null;
  const billing = billingFilingPolicy(identity);
  if (billing === "advisory" && !claimedBrand) return null;
  if (!DECIDABLE_FOLDERS.has(folder)) return null;
  const admits = effectForDestination(folder as Destination) === "allow";
  if (admits) return null;
  const confidence = advice.confidence;
  if (confidence == null || !Number.isFinite(confidence)) return null;
  if (confidence < denyBar) return null;
  // Without a clear original Spam answer, the existing independent evidence still has to qualify.
  const authUnavailable =
    advice.authVerdict === null ||
    advice.authVerdict === "unavailable" ||
    advice.authVerdict === "unauthenticated";
  const campaignAppeal = advice.senderReason === CAMPAIGN_APPEAL_REASON;
  if (
    campaignAppeal &&
    (folder !== "ohmail/Quarantine" || letInList || ownDomains?.has(customMailDomain(address)))
  ) {
    return null;
  }
  const positivePattern =
    advice.senderReason === "impersonation" ||
    advice.senderReason === "campaign" ||
    campaignAppeal ||
    modelClaim;
  if (authUnavailable && !positivePattern) return null;
  /* Learned context is allowed to guide a sender-specific review, but it cannot turn one
     category choice into an automatic Spam rule. An authenticated message needs a sender fact
     from this very message before the 90% path may move it. */
  if (
    folder === "ohmail/Quarantine" &&
    advice.personalized &&
    confirmed &&
    advice.senderReason !== "impersonation" &&
    !campaignAppeal
  )
    return null;
  return {
    ...common,
    appliedFolder: folder as Destination,
    ...(campaignAppeal ? { campaignAppeal: true as const } : {}),
    ...(claimedBrand ? { claimedBrand } : {}),
    // An account-wide rule would also reach authenticated colleagues in another mailbox.
    standing:
      !campaignAppeal &&
      confirmed &&
      billing !== "urgent" &&
      denyMayRuleTheAddress(advice.senderReason) &&
      !letInList &&
      !ownDomains?.has(customMailDomain(address)),
  };
}

// A clock stop remembers the next representative, never a sender address.
const resumeAt = new Map<string, string>();

/**
 * THE PASS, for ONE account. A no-op without {@link ScreenerAutoActDeps.consent}; otherwise pages
 * of waiting senders, their stored advice, and a decision per sender through the shared door.
 *
 * Store-neutral by construction: every statement goes through the dialect seam, because this runs
 * in the Cloud worker AND in the local engine (`apps/sidecar`), which is where a standalone
 * desktop's and a standalone phone's Screener lives.
 */
export async function screenerAutoActPass(
  db: Tx,
  deps: ScreenerAutoActDeps,
  nowArg?: Date,
): Promise<ScreenerAutoActResult> {
  const log = deps.log ?? silentLogger;
  const now = (): Date => nowArg ?? deps.now?.() ?? new Date();
  const limit = deps.sendersPerCycle ?? SCREENER_ACT_SENDERS_PER_CYCLE;
  const bars = { deny: deps.denyBar ?? SCREENER_ACT_DENY_BAR };
  const accountId = deps.accountId;

  // THE CONSENT, before any other read, so no column set for another reason stands in for it.
  // Off in the row a caller handed over costs no statement; otherwise one.
  const consent = deps.consent;
  if (!consent || limit <= 0) return EMPTY();
  if (deps.settings && deps.settings.screenerAutoActAt == null) return EMPTY();
  if (!(await consent.stillGiven(db))) return EMPTY();

  // The cutline's three answers — the suggest pass's own shape. A sender the cutline has retired
  // is not a question, so acting on advice about them would file mail no surface was asking about.
  const [settings] = deps.settings
    ? [deps.settings]
    : await db
        .select({
          screeningBaselineAt: accountSettings.screeningBaselineAt,
          dormancyDays: accountSettings.dormancyDays,
          screeningScope: accountSettings.screeningScope,
        })
        .from(accountSettings)
        .where(eq(accountSettings.accountId, accountId))
        .limit(1);

  const cutline = resolveCutline({
    baselineAt: settings?.screeningBaselineAt ?? null,
    dormancyDays: settings?.dormancyDays ?? null,
    scope: settings?.screeningScope ?? null,
    now: now(),
  });
  const candidates = await selectWaitingSenders(db, { accountId, cutline });
  const start = resumeAt.get(accountId);
  const index = start
    ? Math.max(
        0,
        candidates.findIndex((row) => row.id === start),
      )
    : 0;
  const result = { ...EMPTY(), ran: true };
  let planned = 0;
  const run = {
    db,
    deps,
    now,
    consent,
    accountId,
    bars,
    limit,
    result,
    log,
    protection: await readScreeningProtection(db, accountId, true),
    relations: await deps.accountRows?.(db),
    remaining: limit,
    crowdFiled: 0,
    unconfirmedFiled: 0,
    outOfTime: () => planned++ > 0 && !!deps.until?.(),
  };
  resumeAt.delete(accountId);
  // Read the ordered keys once. Page the purchases and evidence, never the full mailbox.
  for (let at = index; at < candidates.length;) {
    if (run.remaining <= 0 || (at > index && deps.until?.())) {
      resumeAt.set(accountId, candidates[at]!.id);
      result.capped = true;
      break;
    }
    const waiting = candidates.slice(at, at + (at === index ? 50 : 250));
    at += waiting.length;
    result.examined += waiting.length;
    const page = await planPage(run, waiting);
    if (!page) {
      result.kept += waiting.length;
      continue;
    }
    const next = await filePage(run, waiting, page);
    if (next === "stop") return result;
    if (next) {
      resumeAt.set(accountId, next);
      result.capped = true;
      break;
    }
  }
  if (!result.capped) await afterAdmission(run);
  if (run.remaining <= 0) result.capped = true;
  logAct(run);
  return result;
}

interface ActRun {
  db: Tx;
  deps: ScreenerAutoActDeps;
  accountId: string;
  consent: ScreenerActConsent;
  now: () => Date;
  bars: { deny: number };
  limit: number;
  result: ScreenerAutoActResult;
  log: Logger;
  protection: Awaited<ReturnType<typeof readScreeningProtection>>;
  relations?: AccountRelations;
  remaining: number;
  crowdFiled: number;
  unconfirmedFiled: number;
  outOfTime: () => boolean;
}

function needsEvidence(row: StoredSenderSuggestion, bar: number) {
  return row.snapshot && modelCalledSpam(row.snapshot) && (row.snapshot.modelConfidence ?? 0) >= bar;
}

type ActPage = NonNullable<Awaited<ReturnType<typeof planPage>>>;
async function planPage(run: ActRun, waiting: WaitingSender[]) {
  const { db, accountId, bars, protection, relations } = run;
  // Each waiting letter gets its own most recent answer, even when a sibling represents the sender.
  const pending = (
    await pendingFilingSuggestions(
      db,
      accountId,
      waiting.map((w) => w.address),
    )
  ).filter(
    ([address, row]) => !row.snapshot || !modelCalledSpam(row.snapshot) || !protection.reason(address),
  );
  const advice = new Map<string, StoredSenderSuggestion[]>();
  for (const [address, row] of pending) {
    const bag = advice.get(address) ?? [];
    bag.push(row);
    advice.set(address, bag);
  }
  if (!pending.some(([, row]) => needsEvidence(row, bars.deny) || (row.confidence ?? 0) >= bars.deny)) {
    return null;
  }
  const evidence = await readScreeningEvidence(
    db,
    accountId,
    pending.flatMap(([, row]) => (needsEvidence(row, bars.deny) ? [row.messageId] : [])),
    // The candidate set below gets the complete Sent check once.
    { protection, relations },
  );
  await checkUncheckedHeld(
    db,
    accountId,
    pending.map(([address]) => address),
  );
  // Ask only about replies here. The Sent check below includes every recipient.
  const correspondents = await correspondentsAmong(db, {
    accountId,
    senders: waiting.map((w) => w.address),
    references: "held",
    arms: "reply",
    relations,
  });
  // An answer to this account's mail held under a newer message: any held one keeps the act off.
  const answering = await sendersAnsweringOwnWriting(
    db,
    accountId,
    waiting.map((w) => w.address).filter((a) => !correspondents.has(a)),
  );
  // `List-Post` is the sender's to write: only a list the person let in keeps a deny to one letter.
  const lists = await readListAddressesLetIn(
    db,
    accountId,
    waiting.map((w) => w.address),
  );
  const ownDomains =
    advice.size > 0
      ? new Set([...(await readOwnAddresses(db, accountId))].map(customMailDomain).filter(Boolean))
      : undefined;
  const plans = new Map(
    pending.map(([address, row]) => [
      row.messageId,
      plannedDecision(
        address,
        row,
        bars,
        lists.has(address),
        ownDomains,
        evidence.get(row.messageId),
        relations,
      ),
    ]),
  );
  for (const plan of plans.values()) {
    if (plan?.purchase) plan.purchase.spellings = protection.spellings(plan.address);
  }
  const advisedHeld = await advisedLettersFileable(
    db,
    accountId,
    [...plans.values()].flatMap((plan) =>
      plan ? [{ id: plan.messageId, confirmed: plan.confirmed, forged: plan.purchase?.forged }] : [],
    ),
  );
  const sent = await sentProtection(
    db,
    accountId,
    [...plans.values()].flatMap((plan) =>
      plan &&
      advisedHeld.has(plan.messageId) &&
      !correspondents.has(plan.address) &&
      !answering.has(plan.address)
        ? [plan.address]
        : [],
    ),
  );
  return { advice, plans, correspondents, answering, advisedHeld, sent };
}

async function nowKnown(
  tx: Tx,
  accountId: string,
  address: string,
  sent: ActPage["sent"],
  relations?: AccountRelations,
) {
  const key = screeningAddress(address);
  const senders = [...new Set([address, key])];
  if (await sent.recheck(tx, address)) return true;
  // Recheck replies to a named older copy as well as recent replies on other held letters.
  const written = await correspondentsAmong(tx, {
    accountId,
    senders,
    references: "held",
    arms: "reply",
    relations,
  });
  if (written.size) return true;
  if ((await sendersAnsweringOwnWriting(tx, accountId, senders, { relations })).size) return true;
  const rules = await makeDrizzleRepo(tx).listRules(accountId);
  return rules.some(
    (r) =>
      r.enabled &&
      !r.admittedThreadId &&
      ((r.kind === "sender" && screeningAddress(r.match) === key) ||
        (r.kind === "domain" &&
          !!customMailDomain(key) &&
          customMailDomain(screeningAddress("sender@" + r.match)) === customMailDomain(key))),
  );
}

async function filePage(run: ActRun, waiting: WaitingSender[], page: ActPage) {
  const { db, deps, accountId, consent, now, result, log } = run;
  const { advice, plans, correspondents, answering } = page;
  for (const sender of waiting) {
    if (run.remaining <= 0) return sender.id;
    if (
      correspondents.has(sender.address) ||
      answering.has(sender.address) ||
      page.sent.reason(sender.address)
    ) {
      result.kept++;
      result.correspondents++;
      continue;
    }
    const bag = advice.get(sender.address) ?? [];
    const latest = bag[0];
    if (sender.sensitive && !bag.some((row) => page.advisedHeld.has(row.messageId))) {
      result.examined--;
      continue;
    }
    if (!latest || !bag.some((row) => plans.get(row.messageId))) {
      result.kept++;
      continue;
    }
    const eligibility = await readRequestEligibility(
      db,
      accountId,
      sender.mailboxId,
      capabilityForKind("screener.decide"),
    );
    if (!decisionCanBeApplied(eligibility) || eligibility!.role !== "organizer") {
      result.kept++;
      continue;
    }

    let suggestionId = latest.id;
    try {
      const outcome = await fencedAccountWrite(db, { accountId }, async (tx) => {
        await dialect(tx).forUpdate(
          tx
            .select({ accountId: accountSettings.accountId })
            .from(accountSettings)
            .where(eq(accountSettings.accountId, accountId))
            .limit(1),
        );
        if (!(await consent.stillGiven(tx))) return null;
        await lockAccountRuleKeys(tx, accountId);
        if (await nowKnown(tx, accountId, sender.address, page.sent, run.relations))
          return { door: "conversation" as const };
        return applySender(tx, sender, bag, page, run, (id) => {
          suggestionId = id;
        });
      });
      if (outcome === null) {
        result.revoked = true;
        log.info("screener_auto_act_revoked", {
          accountId,
          examined: result.examined,
          applied: result.filed,
          reason: "the consent was withdrawn during this page; the remaining senders were not filed",
        });
        return "stop";
      }
      if (outcome.door === "capped") {
        return sender.id;
      }
      if (outcome.door !== "decision") {
        result.kept++;
        if (outcome.door === "conversation") result.correspondents++;
        if (outcome.door === "letters") {
          if (outcome.countConfirmed) result.crowdDenies++;
          if (outcome.countUnconfirmed) result.unconfirmedDenies++;
          if (outcome.confirmed + outcome.unconfirmed > 0) run.remaining--;
          run.crowdFiled += outcome.confirmed;
          run.unconfirmedFiled += outcome.unconfirmed;
        }
        continue;
      }
      const applied = outcome.applied;
      if (applied.skipped !== undefined) {
        result.kept++;
        if (applied.skipped === "billing_review") {
          result.crowdDenies++;
          if (applied.rerouted.length) run.remaining--;
          run.crowdFiled += applied.rerouted.length;
        }
        continue;
      }
      run.remaining--;
      result.filed++;
      result.destinations[outcome.destination] = (result.destinations[outcome.destination] ?? 0) + 1;
    } catch (err) {
      /* AN ERASED ACCOUNT IS ONE FACT ABOUT THE ACCOUNT, not a failure per sender: the fence refused
         before anything was written, and there is no suggestion row left to record a refusal on. */
      if (err instanceof AccountErasedError) {
        log.info("screener_auto_act_account_erased", {
          accountId,
          code: "account_erased",
          examined: result.examined,
          applied: result.filed,
          reason: "the account was erased during this page, so nothing more is filed or recorded",
        });
        return "stop";
      }
      deps.noteFault?.(err);
      result.failed++;
      log.error("screener_auto_act_failed", {
        accountId,
        err,
        ...(typeof err === "string" ? { code: err.slice(0, 64) } : {}),
        reason:
          "this sender was not filed and stays in the Screener carrying the same suggestion, " +
          "so the person's own Apply still files them and the next cycle tries again",
      });
      await recordActRefusal(db, accountId, suggestionId, actRefusalOf(err), now(), log, deps.noteFault);
    }
  }

  return undefined;
}

async function applySender(
  tx: Tx,
  sender: WaitingSender,
  bag: StoredSenderSuggestion[],
  page: ActPage,
  run: ActRun,
  attempted: (id: string) => void,
) {
  const { accountId, now } = run;
  const { plans, advisedHeld } = page;
  const plan = plans.get(bag[0]!.messageId);
  const repo = makeDrizzleRepo(tx);
  let rules: Awaited<ReturnType<typeof repo.listRules>> | undefined;
  const readRules = async () => (rules ??= await repo.listRules(accountId));
  const conversation = await hasHeldReplyIntoAccepted(
    tx,
    accountId,
    sender.address,
    readRules,
    run.relations,
  );
  if (
    conversation ||
    sender.sensitive ||
    bag.length > 1 ||
    !plan?.standing ||
    (plan.purchase && sender.unconfirmedFileable)
  ) {
    const eligible = conversation
      ? await heldLettersReplyingIntoAccepted(
          tx,
          accountId,
          bag.map((p) => p.messageId),
          await readRules(),
        )
      : new Map();
    const toFile = bag.flatMap((row) => {
      const own = plans.get(row.messageId);
      return own && !eligible.has(row.messageId) && advisedHeld.has(row.messageId) ? [own] : [];
    });
    if (toFile.length === 0) {
      if (conversation) return { door: "conversation" as const };
      return {
        door: "letters" as const,
        confirmed: 0,
        unconfirmed: 0,
        countConfirmed: plan?.confirmed === true,
        countUnconfirmed: plan?.confirmed === false,
      };
    }
    if (run.outOfTime()) return { door: "capped" as const };
    if (toFile.length > 1) {
      await lockAccountMailboxes(tx, accountId);
    }
    let confirmed = 0;
    let unconfirmed = 0;
    for (const own of toFile) {
      attempted(own.suggestionId);
      const filed = await fileOneAdvisedLetter(tx, accountId, own, now());
      if (own.confirmed) confirmed += filed.rerouted.length;
      else unconfirmed += filed.rerouted.length;
    }
    return {
      door: "letters" as const,
      confirmed,
      unconfirmed,
      countConfirmed: confirmed > 0,
      countUnconfirmed: unconfirmed > 0,
    };
  }
  if (!advisedHeld.has(plan.messageId)) return { door: "kept" as const };
  if (run.outOfTime()) return { door: "capped" as const };
  if (sender.unconfirmedFileable) {
    const filed = await rerouteUnconfirmedHeld(tx, {
      accountId,
      address: plan.address,
      appliedFolder: plan.appliedFolder,
      now: now(),
      billingPolicy: billingFilingPolicy,
    });
    if (plan.refused && filed.skipped === undefined)
      await clearActRefusal(tx, accountId, plan.suggestionId, now());
    return {
      door: "letters" as const,
      confirmed: 0,
      unconfirmed: filed.rerouted.length,
      countConfirmed: false,
      countUnconfirmed: filed.skipped === undefined,
    };
  }
  const applied = await applyScreenerDecision(tx, {
    accountId,
    scope: "sender",
    address: plan.address,
    appliedFolder: plan.appliedFolder,
    decision: plan.decision,
    triggeringActionId: `${SCREENER_ACT_TRIGGER_PREFIX}${plan.messageId}`,
    now: now(),
    stampBaseline: false,
    applyRetro: true,
    overExisting: "skip",
    liftOverDomain: false,
    decidedBy: "pass",
    billingPolicy: billingFilingPolicy,
    advisedMessageId: plan.messageId,
    purchase: plan.purchase,
  });
  if (plan.refused && (applied.skipped === undefined || applied.rerouted.length > 0))
    await clearActRefusal(tx, accountId, plan.suggestionId, now());
  return { door: "decision" as const, applied, destination: plan.appliedFolder };
}

async function afterAdmission(run: ActRun) {
  const { db, accountId, bars, limit, consent, now, result, deps, log } = run;
  // Thread admissions retire the sender from the waiting queue. Their independently advised
  // letters still have work of their own, while the automatic admission rule stays as it was.
  let after: string | undefined;

  pendingLetters: while (!result.revoked && !result.capped && run.remaining > 0) {
    const pending = await pendingAdviceAfterThreadAdmission(db, accountId, after, limit);
    const history = await readScreeningEvidence(
      db,
      accountId,
      pending.flatMap(([, row]) => (needsEvidence(row, bars.deny) ? [row.messageId] : [])),
      { protection: run.protection, relations: run.relations },
    );
    const plans = pending.map(([address, advice]) =>
      plannedDecision(address, advice, bars, false, undefined, history.get(advice.messageId), run.relations),
    );
    const sent = await sentProtection(
      db,
      accountId,
      plans.flatMap((plan) => (plan ? [plan.address] : [])),
    );
    for (const plan of plans) {
      if (!plan) continue;
      const { address } = plan;
      if (plan.purchase) plan.purchase.spellings = run.protection.spellings(address);
      try {
        const outcome = await fencedAccountWrite(db, { accountId }, async (tx) => {
          await dialect(tx).forUpdate(
            tx
              .select({ accountId: accountSettings.accountId })
              .from(accountSettings)
              .where(eq(accountSettings.accountId, accountId))
              .limit(1),
          );
          if (!(await consent.stillGiven(tx))) return "revoked";
          await lockAccountRuleKeys(tx, accountId);
          if (await nowKnown(tx, accountId, address, sent, run.relations)) return "kept";
          const [admission] = await tx
            .select({ id: rulesTbl.id })
            .from(rulesTbl)
            .where(and(automaticThreadAdmissionRule(accountId), eq(ruleMatchKeySql(rulesTbl.match), address)))
            .limit(1);
          if (!admission) return "kept";
          const others = (await makeDrizzleRepo(tx).listRules(accountId)).filter(
            (r) => r.id !== admission.id,
          );
          if (
            (await lettersRulesClaim(tx, accountId, [plan.messageId], others)).size > 0 ||
            (await heldLettersReplyingIntoAccepted(tx, accountId, [plan.messageId], others)).size > 0
          )
            return "kept";
          if (
            !(
              await advisedLettersFileable(tx, accountId, [
                { id: plan.messageId, confirmed: plan.confirmed, forged: plan.purchase?.forged },
              ])
            ).has(plan.messageId)
          )
            return "kept";
          if (run.remaining <= 0 || run.outOfTime()) return "capped";
          return (await fileOneAdvisedLetter(tx, accountId, plan, now(), admission.id)).rerouted.length;
        });
        if (outcome === "revoked") {
          result.revoked = true;
          break;
        }
        if (outcome === "capped") {
          result.capped = true;
          break pendingLetters;
        }
        if (typeof outcome === "number" && outcome > 0) {
          run.remaining--;
          if (plan.confirmed) {
            result.crowdDenies++;
            run.crowdFiled += outcome;
          } else {
            result.unconfirmedDenies++;
            run.unconfirmedFiled += outcome;
          }
        }
      } catch (err) {
        if (err instanceof AccountErasedError) return result;
        deps.noteFault?.(err);
        result.failed++;
        await recordActRefusal(
          db,
          accountId,
          plan.suggestionId,
          actRefusalOf(err),
          now(),
          log,
          deps.noteFault,
        );
      }
    }
    if (pending.length < limit) break;
    if (deps.until?.()) {
      result.capped = true;
      break;
    }
    after = pending.at(-1)?.[1].messageId;
  }
}

function logAct({ accountId, result, log, crowdFiled, unconfirmedFiled }: ActRun) {
  if (result.correspondents > 0) {
    log.info("screener_auto_act_correspondent", {
      accountId,
      skipped: result.correspondents,
      reason:
        "these senders were not filed: this account wrote to them, and no suggestion " +
        "outranks that however confident it is",
    });
  }
  // `skipped` and `moved` are names the hardened logger keeps; any other count would be dropped.
  if (result.unconfirmedDenies > 0) {
    log.info("screener_auto_act_unconfirmed_denied", {
      accountId,
      skipped: result.unconfirmedDenies,
      moved: unconfirmedFiled,
      reason:
        "these senders were not screened out by rule: their advice met a letter whose sender " +
        "neither their mail provider nor the domain's own signature confirmed, so no rule was written " +
        "and only such letters were filed, each listed under Filed automatically to put back",
    });
  }
  if (result.crowdDenies > 0) {
    log.info("screener_auto_act_crowd_denied", {
      accountId,
      skipped: result.crowdDenies,
      moved: crowdFiled,
      reason: "only the advised letters were filed, each listed under Filed automatically to put back",
    });
  }
  // FIELD NAMES THE HARDENED LOGGER KEEPS, asked of it rather than guessed: `filed`, `kept` and
  // `destinations` are dropped by `ALLOWED_FIELDS`, and a counter the sink drops is a line that
  // says nothing. The destinations live in the rules the act promoted, which is a durable record.
  if (result.filed > 0 || result.failed > 0) {
    log.info("screener_auto_act", {
      accountId,
      examined: result.examined,
      applied: result.filed,
      failed: result.failed,
      capped: result.capped,
    });
  }
}

/** The closed reason a refused act is recorded under; anything unnamed is a store fault. */
export function actRefusalOf(err: unknown): ScreenerActRefusal {
  if (err instanceof AccountErasedError) return "account_erased";
  if (err instanceof OrganizedElsewhereError) return "not_organizer";
  if (err instanceof MailboxErasedError || err instanceof MailboxNotFoundError) return "mailbox_removed";
  return "store_fault";
}

/**
 * THE REFUSAL, ON THE SUGGESTION ROW THE ACT READ — its own short, fenced transaction, riding the
 * narrow `screener_suggestion` entity so every surface can say the act failed. A failed write is
 * logged and never replaces the act's own error; the sender still carries its Apply either way.
 */
async function recordActRefusal(
  db: Tx,
  accountId: string,
  suggestionId: string,
  refusal: ScreenerActRefusal,
  at: Date,
  log: Logger,
  noteFault?: (err: unknown) => void,
): Promise<void> {
  try {
    await fencedAccountWrite(db, { accountId }, async (tx) => {
      const rows = await tx
        .update(routingDecisions)
        .set({ actRefusedAt: at, actRefusal: refusal, updatedAt: at })
        .where(
          and(
            eq(routingDecisions.id, suggestionId),
            eq(routingDecisions.accountId, accountId),
            eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
          ),
        )
        .returning({ id: routingDecisions.id });
      if (rows.length === 0) return;
      await recordChanges(tx as unknown as LedgerTx, [
        {
          accountId,
          entityType: "screener_suggestion" as const,
          entityId: suggestionId,
          op: "update" as const,
        },
      ]);
    });
  } catch (err) {
    noteFault?.(err);
    log.error("screener_auto_act_refusal_unrecorded", {
      accountId,
      err,
      reason:
        "the refused act could not be recorded on its suggestion, so the Screener says nothing " +
        "about it; the sender still carries the suggestion and its Apply",
    });
  }
}

/** A filing clears the refusal a previous attempt left, inside the filing's own transaction. */
async function clearActRefusal(tx: Tx, accountId: string, suggestionId: string, at: Date): Promise<void> {
  const rows = await tx
    .update(routingDecisions)
    .set({ actRefusedAt: null, actRefusal: null, updatedAt: at })
    .where(
      and(
        eq(routingDecisions.id, suggestionId),
        eq(routingDecisions.accountId, accountId),
        isNotNull(routingDecisions.actRefusal),
      ),
    )
    .returning({ id: routingDecisions.id });
  if (rows.length === 0) return;
  await recordChanges(tx as unknown as LedgerTx, [
    {
      accountId,
      entityType: "screener_suggestion" as const,
      entityId: suggestionId,
      op: "update" as const,
    },
  ]);
}

/**
 * THE PAGE'S HELD MAIL THE CHECK NEVER REACHED (a NULL column, older than mail 0148), checked HERE
 * before the act decides — the backfill's own write (`writeSenderChecks`), so a claim is marked on
 * its row and a `message` delta repaints every mirror: the Screener row then SAYS why the act left
 * the sender waiting. Returns the senders a row was marked for. One read per page.
 */
async function checkUncheckedHeld(
  db: Tx,
  accountId: string,
  senders: readonly string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (senders.length === 0) return out;
  // An erased account answers at the first sender's own write below, as one account-level line.
  const marked = await fencedAccountWrite(db, { accountId }, async (tx) => {
    const rows = await tx
      .select({
        id: messages.id,
        fromName: messages.fromName,
        fromAddress: messages.fromAddress,
        subject: messages.subject,
      })
      .from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .where(
        and(
          eq(messages.accountId, accountId),
          eq(folderState.desiredFolder, SCREENER_FOLDER),
          isNull(messages.deletedAt),
          copyOnRecord(messages.id),
          isNull(messages.senderCheck),
          inArray(sql`lower(${messages.fromAddress})`, [...senders]),
        ),
      )
      // The backfill's page bound: a row past it stays NULL, and the door refuses over it.
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(SENDER_CHECK_BACKFILL_BATCH);
    return rows.length === 0 ? [] : writeSenderChecks(tx, accountId, rows);
  }).catch((err: unknown) => {
    if (err instanceof AccountErasedError) return [];
    throw err;
  });
  for (const r of marked) out.add(r.fromAddress.toLowerCase());
  return out;
}

/** File exactly the letter this advice was bought about. */
async function fileOneAdvisedLetter(
  tx: Tx,
  accountId: string,
  plan: ActPlan,
  now: Date,
  admissionRuleId?: string,
) {
  const input = {
    accountId,
    address: plan.address,
    appliedFolder: plan.appliedFolder,
    purchase: plan.purchase,
    now,
    // Re-read the same identity under the filing lock. A stale claim keeps the letter held.
    billingPolicy: plan.claimedBrand
      ? (letter: Parameters<typeof billingFilingPolicy>[0]) =>
          claimedIdentity(letter)?.brand === plan.claimedBrand ? undefined : ("advisory" as const)
      : billingFilingPolicy,
    ...(admissionRuleId === undefined ? {} : { admissionRuleId }),
  };
  if (plan.campaignAppeal) {
    const repo = makeDrizzleRepo(tx);
    if (await repo.hasCampaignSenderHistory(accountId, plan.address)) {
      return { skipped: "engaged" as const, rerouted: [], heldElsewhere: [], lastSeq: null };
    }
  }
  const filed = plan.confirmed
    ? await rerouteAdvisedLetter(tx, { ...input, messageId: plan.messageId })
    : await rerouteUnconfirmedHeld(tx, { ...input, only: plan.messageId });
  if (plan.refused && filed.skipped === undefined)
    await clearActRefusal(tx, accountId, plan.suggestionId, now);
  return filed;
}

/**
 * Which of these advised letters a one-letter deny's door would still file: held, not deleted, not
 * put back, and not confirmed (`rerouteUnconfirmedHeld`'s bag for one letter) or, on confirmed
 * advice, a letter eligible for automatic filing (`rerouteAdvisedLetter`'s). Read once per page; each door
 * asks again in its own transaction.
 */
async function advisedLettersFileable(
  db: Tx,
  accountId: string,
  letters: ReadonlyArray<{ id: string; confirmed: boolean; forged?: boolean }>,
): Promise<Set<string>> {
  const out = new Set<string>();
  const pageSize = 500;
  for (let at = 0; at < letters.length; at += pageSize) {
    const page = letters.slice(at, at + pageSize);
    const forged = page.filter((l) => l.forged).map((l) => l.id);
    const unconfirmed = page.filter((l) => !l.forged && !l.confirmed).map((l) => l.id);
    const advised = page.filter((l) => !l.forged && l.confirmed).map((l) => l.id);
    const bags: SQL[] = [];
    if (forged.length) bags.push(and(inArray(messages.id, forged), advisedLetterAdmits(true))!);
    if (unconfirmed.length > 0)
      bags.push(and(inArray(messages.id, unconfirmed), unconfirmedSql(sql`${messages.authVerdict}`))!);
    if (advised.length > 0) bags.push(and(inArray(messages.id, advised), automaticFilingAdmits())!);
    const rows = await db
      .select({ id: messages.id })
      .from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .where(
        and(
          eq(messages.accountId, accountId),
          inArray(
            messages.id,
            page.map((l) => l.id),
          ),
          eq(folderState.desiredFolder, SCREENER_FOLDER),
          isNull(messages.deletedAt),
          copyOnRecord(messages.id),
          isNull(folderState.autoFilingUndoneAt),
          or(...bags),
        ),
      );
    for (const row of rows) out.add(row.id);
  }
  return out;
}

interface WaitingSender {
  id: string;
  sensitive: boolean;
  address: string;
  mailboxId: string;
  /** An unconfirmed letter still waits and the person has never put it back. */
  unconfirmedFileable: boolean;
}

/**
 * THE WAITING SENDERS, one representative each — `screener-auto-suggest.ts#selectCandidates`'s
 * window and ordering, so the act walks the queue the surface shows in the order it shows it.
 * The differences from that pass, each deliberate: NO watermark (advice that already exists is
 * owed an act whenever the consent was given) and no advice predicate here — the advice is
 * read per sender through its one read path. A code or reset limits the pass to individual letters.
 */
async function selectWaitingSenders(
  db: Tx,
  opts: { accountId: string; cutline: ResolvedCutline },
): Promise<WaitingSender[]> {
  const d = dialect(db);
  const sender = sql`lower(${messages.fromAddress})`;
  // The queue's own sort key (`heldSortKey`): the act walks the order the surface shows.
  const sortKey = heldSortKey(d, { date: sql`${messages.date}`, arrivedAt: sql`${messages.createdAt}` });
  // A removed mailbox's mail is the queue's no more; the identity and provider probes below still read it.
  const gone = await readGoneMailboxIds(db, opts.accountId);

  const held = db
    .select({
      messageId: messages.id,
      mailboxId: messages.mailboxId,
      fromAddress: messages.fromAddress,
      createdAt: messages.createdAt,
      rank: sql<number>`row_number() over (
      partition by ${sender} order by ${sortKey} desc, ${messages.id} desc
    )`.as("rank"),
      // A held letter that arrived inside the cutline, over the sender's held rows: the page's mark.
      sensitive: sql<number>`max(case when ${automaticFilingAdmits()} then 0 else 1 end)
        over (partition by ${sender})`.as("sensitive"),
      heldArrival: sql<number>`max(case when ${heldArrivedInsideSql(
        d,
        {
          folder: sql`${folderState.desiredFolder}`,
          deletedAt: sql`${messages.deletedAt}`,
          date: sql`${messages.date}`,
          arrivedAt: sql`${messages.arrivedAt}`,
          recordedAt: sql`${messages.createdAt}`,
          mailboxId: sql`${messages.mailboxId}`,
        },
        opts.cutline,
      )} then 1 else 0 end) over (partition by ${sender})`.as("held_arrival"),
    })
    .from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(
      and(
        eq(messages.accountId, opts.accountId),
        eq(folderState.desiredFolder, SCREENER_FOLDER),
        // The apply door reads its bag with this filter, so a sender whose only held mail is a
        // tombstone is not decidable by a press and must not be decidable by the act either — the
        // rule would be promoted over an empty re-route.
        isNull(messages.deletedAt),
        notGoneSql(d, messages.mailboxId, gone),
      ),
    );
  const reps = held.as("reps");
  const candidates = onServerPool(db) ? heldSenderKeysSql(d, opts.accountId, gone) : undefined;

  /* THE OUTER ROW'S ADDRESS, NAMED WITH ITS TABLE, for the two subqueries below. This select reads
     one table, and there the query builder writes a column inside a selected `sql` field without
     its table (`"from_address"`): inside a subquery that name binds to the INNER row, so the
     predicate compared each held letter with itself and asked the whole account instead of the
     sender — one held letter of anyone held everyone. Two identifiers are never rewritten: the
     subquery's own alias, above, and the schema column's name. */
  const repSender = sql`lower(${sql.identifier("reps")}.${sql.identifier(messages.fromAddress.name)})`;

  const rows = await db
    .select({
      id: reps.messageId,
      sensitive: reps.sensitive,
      mailboxId: reps.mailboxId,
      fromAddress: reps.fromAddress,
      // The deny's reach: only letters an automatic filing may move, so a put-back one neither takes a
      // turn to file nothing nor holds back the rule of advice on a confirmed letter.
      unconfirmedFileable: sql<boolean | number>`(${repSender} in (
      select lower(pm.from_address) from ${messages} pm
        join ${folderState} pfs on pfs.message_id = pm.id
       where pm.account_id = ${opts.accountId}
         and pfs.desired_folder = ${SCREENER_FOLDER}
         and pm.deleted_at is null
         and pfs.auto_filing_undone_at is null
         and ${unconfirmedSql(sql`pm.auth_verdict`)}
    )) is true`,
    })
    .from(reps)
    .where(
      and(
        eq(reps.rank, 1),
        // The row on screen has a copy on record: outside the window, so a sender whose newest
        // letter's copy is gone waits for the reaper, as the suggest pass does.
        // Asked per representative by its id (`is true` keeps it from becoming a join the planner
        // runs as a scan of every copy per representative).
        sql`${copyOnRecord(sql`${sql.identifier("reps")}.${sql.identifier(messages.id.name)}`)} is true`,
        sql`(${reps.heldArrival} = 1 or ${senderIsActiveSql(d, opts.accountId, sql`lower(${reps.fromAddress})`, opts.cutline, gone, { candidates })})`,
        sql`not ${senderIsDecidedSql(d, opts.accountId, sql`lower(${reps.fromAddress})`)}`,
      ),
    )
    .orderBy(asc(reps.createdAt), asc(reps.messageId));

  return rows.map((r) => ({
    address: r.fromAddress.toLowerCase(),
    mailboxId: r.mailboxId,
    id: r.id,
    sensitive: !!r.sensitive,
    // Both stores' spellings of true: a pg boolean, a sqlite integer.
    unconfirmedFileable: r.unconfirmedFileable === true || r.unconfirmedFileable === 1,
  }));
}
