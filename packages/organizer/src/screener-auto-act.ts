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
  screenerSuggestionsBySender,
  pendingFilingSuggestionsForSender,
  pendingAdviceAfterThreadAdmission,
  automaticThreadAdmissionRule,
  ruleMatchKeySql,
  rules as rulesTbl,
  automaticFilingAdmits,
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
} from "@trafficflow/core/adapters/drizzle-repo";
import { SENDER_CHECK_BACKFILL_BATCH, writeSenderChecks } from "./sender-check-backfill.js";
import {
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

/* SCREENER AUTO-ACT — for an account that gave THIS pass its own consent, file the waiting senders
 * whose stored advice is a confident Spam or screen-out, through the door a PRESS uses. It never lets
 * a sender in: advice for the Ohbox, News or Receipts waits for the person's press (owner ruling
 * 2026-11-02). It reads advice and never buys it (no model, no spend, no claim), and files through
 * `applyScreenerDecision` — the manual Apply's and the reader drain's one implementation — so the
 * promoted rule the person undoes, the held-bag re-route that empties the Waiting count and the
 * learning signal cannot drift from the press. One exception: a deny that may not stand as a rule
 * writes none. Advice on a letter its provider did not confirm files that letter alone only when
 * its stored reason is a positive impersonation or campaign signal (`rerouteUnconfirmedHeld`), as
 * does advice on a confirmed letter whose reason is no fact about the
 * address — the crowd's cap, or a row stored before the reason was (`rerouteAdvisedLetter`) — each
 * filing listed under Filed automatically to put back. */

/**
 * The bar a DENYING suggestion (Spam, Screened) must meet. RULED 2026-09-22: a spam verdict is
 * reversible from the rules list, so 0.9 — the number `sender-check.ts#CAP_CONFIDENCE` already
 * states for a verdict the sender's own facts force.
 */
export const SCREENER_ACT_DENY_BAR = 0.9;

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
  now?: () => Date;
  /** Test seam. Default {@link SCREENER_ACT_SENDERS_PER_CYCLE}. */
  sendersPerCycle?: number;
  /** Test seam. Default {@link SCREENER_ACT_DENY_BAR}. */
  denyBar?: number;
  /** The account_settings row the caller already read this cycle; absent ⇒ the pass reads it. */
  settings?: ScreenerAutoActSettings;
  /** The cycle tail's clock, asked before each sender this pass would file after the first. A kept
   *  sender costs no statement and a filed one leaves the Screener, so a stop loses no progress. */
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
  /** True ⇒ the page came back full, so more may be waiting; the next cycle takes them. */
  capped: boolean;
  /** True ⇒ the consent was withdrawn part-way through; the rest was NOT filed. */
  revoked: boolean;
  /** Senders left waiting because this account wrote to them — counted inside {@link kept}. */
  correspondents: number;
  /**
   * Senders whose denying advice met a letter their provider did not confirm and carried a positive
   * impersonation or campaign signal, filed with no rule — counted inside {@link kept}. Advice
   * bought on such a letter files that letter alone while it is
   * held, and nothing once it is gone or put back; advice that may stand as a rule files the
   * unconfirmed letters held beside it first, and a later pass writes the rule. Each filing is
   * listed under Filed automatically. At a mailbox whose provider's word ohmail does not read every
   * letter is unconfirmed. A sender a rule decides, or whose filing refused, is not counted here.
   */
  unconfirmedDenies: number;
  /**
   * Senders whose denying advice, on a letter their provider confirmed, may not stand as a rule:
   * it rests on other first-time senders' mail with the same subject (the crowd's cap), or was
   * stored before its reason was (`denyMayRuleTheAddress`) — counted inside {@link kept}. The
   * advised letter is filed alone while it is held and may be filed automatically, listed under
   * Filed automatically; the address's other and later mail waits for a person. A sender a rule
   * decides, or whose filing refused, is not counted here.
   */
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
  campaignAppeal?: true;
  claimedBrand?: string;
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
  advice:
    | {
        id: string;
        messageId: string;
        destination: string;
        confidence: number | null;
        rationale?: string | null;
        snapshot?: { decision: string };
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
    | undefined,
  bars: { deny: number },
  /** A list address the person let in (mail 0150): anyone on it writes as it, so one letter is all a deny may reach. */
  letInList: boolean,
  ownDomains?: ReadonlySet<string>,
): ActPlan | null {
  if (!advice || isAdvisoryHoldReason(advice.senderReason)) return null;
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
  if (confidence < bars.deny) return null;
  // Missing authentication is neutral. An automatic Quarantine move needs a positive signal that
  // survives the missing provider stamp, such as a known impersonation or a repeated phishing
  // campaign. A display-name/domain mismatch alone is deliberately excluded.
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
  const confirmed = advice.authVerdict === "pass";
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
    address,
    appliedFolder: folder as Destination,
    decision: "no",
    messageId: advice.messageId,
    suggestionId: advice.id,
    refused: advice.actRefusal != null,
    confirmed,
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

/**
 * THE PASS, for ONE account. A no-op without {@link ScreenerAutoActDeps.consent}; otherwise one page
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
  const waiting = await selectWaitingSenders(db, { accountId, limit, cutline });
  const result: ScreenerAutoActResult = { ...EMPTY(), ran: true, examined: waiting.length };
  result.capped = waiting.length === limit;

  // The ONE read path for stored advice, the one the Screener surface itself reads through:
  // newest-per-sender, decided in the database rather than in a loop here.
  const advice = await screenerSuggestionsBySender(
    db,
    accountId,
    waiting.map((w) => w.address),
    false,
    true,
  );
  // Checked FIRST, so the correspondent reads below see a claim the backfill had not reached yet.
  await checkUncheckedHeld(
    db,
    accountId,
    waiting.map((w) => w.address),
  );
  /* THE CORRESPONDENT GATE, ABOVE THE BARS: the model's 1.0 does not outrank the person having
     written to them. A sender this account wrote to is never filed by this pass, whatever the
     advice says or how sure it is; the Screener's retro admits them instead. One read per page. */
  const correspondents = await correspondentsAmong(db, {
    accountId,
    senders: waiting.map((w) => w.address),
    references: "held",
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
    waiting.map((w) => [
      w.address,
      plannedDecision(w.address, advice.get(w.address), bars, lists.has(w.address), ownDomains),
    ]),
  );
  const advisedHeld = await advisedLettersFileable(
    db,
    accountId,
    [...plans.values()].flatMap((plan) =>
      plan && !plan.standing ? [{ id: plan.messageId, confirmed: plan.confirmed }] : [],
    ),
  );
  let planned = 0;
  const outOfTime = () => planned++ > 0 && deps.until?.();
  /** Letters filed by denies that met an unconfirmed letter, for the line below. */
  let unconfirmedFiled = 0;
  /** Letters filed alone on confirmed advice that may not stand as a rule, for the line below. */
  let crowdFiled = 0;
  for (const sender of waiting) {
    if (correspondents.has(sender.address) || answering.has(sender.address)) {
      result.kept++;
      result.correspondents++;
      continue;
    }
    const plan = plans.get(sender.address) ?? null;
    const latest = advice.get(sender.address);
    if (!latest) {
      result.kept++;
      continue;
    }
    // Could a decision land on the mailbox this sender waits in — the shared question the suggest
    // pass asks before it spends — AND is THIS install the organizer? Both, because the second is
    // the half `applyScreenerDecision` actually writes under: acting as a READER would promote an
    // account-wide rule while the holder's own pass promotes another for the same sender.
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
      // THE FENCE FIRST, then the settings row: the account's erasure takes `accounts` and then
      // `account_settings`, so a pass holding the settings row while it waits on the fence inside
      // the decision is a deadlock the erasure can lose (AUTO-ACT-TAKES-SETTINGS-BEFORE-THE-FENCE).
      const outcome = await fencedAccountWrite(db, { accountId }, async (tx) => {
        // THE REVOKE CHECK, PER SENDER UNDER THE ACCOUNT'S SETTINGS ROW LOCK: a consent withdrawn
        // mid-page leaves the rest waiting. The lock also serializes a cycle tail against a failover
        // driver.
        await dialect(tx).forUpdate(
          tx
            .select({ accountId: accountSettings.accountId })
            .from(accountSettings)
            .where(eq(accountSettings.accountId, accountId))
            .limit(1),
        );
        if (!(await consent.stillGiven(tx))) return null;
        const repo = makeDrizzleRepo(tx);
        let rules: Awaited<ReturnType<typeof repo.listRules>> | undefined;
        const readRules = async () => (rules ??= await repo.listRules(accountId));
        if (await hasHeldReplyIntoAccepted(tx, accountId, sender.address, readRules)) {
          // Finish the independent filings before retro can admit the reply and retire this sender
          // from the waiting queue. Each filing has its own advice and undo.
          const pending = await pendingFilingSuggestionsForSender(tx, accountId, sender.address);
          const plans = pending.flatMap((item) => {
            const own = plannedDecision(sender.address, item, bars, lists.has(sender.address));
            return own ? [own] : [];
          });
          const eligible = await heldLettersReplyingIntoAccepted(
            tx,
            accountId,
            plans.map((p) => p.messageId),
            await readRules(),
          );
          const fileable = await advisedLettersFileable(
            tx,
            accountId,
            plans.map((p) => ({ id: p.messageId, confirmed: p.confirmed })),
          );
          const toFile = plans.filter((p) => !eligible.has(p.messageId) && fileable.has(p.messageId));
          if (toFile.length === 0) return { door: "conversation" as const };
          if (outOfTime()) return { door: "capped" as const };
          if (toFile.length > 1) {
            // Every mailbox lock precedes the first letter's change-log append.
            await lockAccountRuleKeys(tx, accountId);
            await lockAccountMailboxes(tx, accountId);
          }
          let confirmed = 0;
          let unconfirmed = 0;
          for (const own of toFile) {
            suggestionId = own.suggestionId;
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
        if (!plan) return { door: "kept" as const };
        // Already-filed, sensitive and put-back letters do not take a turn under the filing budget.
        if (!plan.standing && !advisedHeld.has(plan.messageId))
          return {
            door: "letters" as const,
            confirmed: 0,
            unconfirmed: 0,
            countConfirmed: plan.confirmed,
            countUnconfirmed: !plan.confirmed,
          };
        if (outOfTime()) return { door: "capped" as const };
        if (!plan.standing) {
          const filed = await fileOneAdvisedLetter(tx, accountId, plan, now());
          return {
            door: "letters" as const,
            confirmed: plan.confirmed ? filed.rerouted.length : 0,
            unconfirmed: plan.confirmed ? 0 : filed.rerouted.length,
            countConfirmed: filed.skipped === undefined && plan.confirmed,
            countUnconfirmed: filed.skipped === undefined && !plan.confirmed,
          };
        }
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
          // NOT A PRESS, so it does not move an account-wide cutoff — the drain's reading of
          // `ApplyScreenerDecisionInput.stampBaseline`, for the same reason.
          stampBaseline: false,
          // The press's own default: the promoted rule reaches this sender's mail that already
          // left the gate. One decision, one meaning, whoever carried it.
          applyRetro: true,
          // A pass never writes over a sender who has a rule, enabled or paused: a rule written
          // after the page was read keeps deciding, as the selection's decided-sender filter would
          // have had it, and a paused one is the person's or the demotion's word. Nor does it lift
          // over their domain rule — that lift is a person's answer about one address.
          overExisting: "skip",
          liftOverDomain: false,
          // NOT A PRESS: a filing this pass makes never licenses an unsubscribe.
          decidedBy: "pass",
          billingPolicy: billingFilingPolicy,
          advisedMessageId: plan.messageId,
        });
        if (plan.refused && (applied.skipped === undefined || applied.rerouted.length > 0))
          await clearActRefusal(tx, accountId, plan.suggestionId, now());
        return { door: "decision" as const, applied, destination: plan.appliedFolder };
      });
      if (outcome === null) {
        result.revoked = true;
        log.info("screener_auto_act_revoked", {
          accountId,
          examined: result.examined,
          applied: result.filed,
          reason: "the consent was withdrawn during this page; the remaining senders were not filed",
        });
        break;
      }
      if (outcome.door === "capped") {
        result.capped = true;
        break;
      }
      if (outcome.door !== "decision") {
        result.kept++;
        if (outcome.door === "conversation") result.correspondents++;
        if (outcome.door === "letters") {
          if (outcome.countConfirmed) result.crowdDenies++;
          if (outcome.countUnconfirmed) result.unconfirmedDenies++;
          crowdFiled += outcome.confirmed;
          unconfirmedFiled += outcome.unconfirmed;
        }
        continue;
      }
      const applied = outcome.applied;
      // A sender who has a rule under their key is not this pass's: nothing was written or filed.
      // Nor is one holding a code or a reset, under the selection's exclusion.
      if (applied.skipped !== undefined) {
        result.kept++;
        if (applied.skipped === "billing_review") {
          result.crowdDenies++;
          crowdFiled += applied.rerouted.length;
        }
        continue;
      }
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
        break;
      }
      // The sender stays waiting with their Apply button. Named by class so an operator can tell a
      // demoted organizer from a removed mailbox from a store fault.
      deps.noteFault?.(err);
      result.failed++;
      log.error("screener_auto_act_failed", {
        // `err` is a logger-owned slot and the class is derived there; a thrown STRING loses its
        // payload at every such site, so that one value is carried in `code` as well.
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

  // Thread admissions retire the sender from the waiting queue. Their independently advised
  // letters still have work of their own, while the automatic admission rule stays as it was.
  let after: string | undefined;
  let pendingFiled = 0;
  pendingLetters: while (!result.revoked) {
    const pending = await pendingAdviceAfterThreadAdmission(db, accountId, after, limit);
    for (const [address, advice] of pending) {
      const plan = plannedDecision(address, advice, bars, false);
      if (!plan) continue;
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
              await advisedLettersFileable(tx, accountId, [{ id: plan.messageId, confirmed: plan.confirmed }])
            ).has(plan.messageId)
          )
            return "kept";
          if (pendingFiled > 0 && deps.until?.()) return "capped";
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
          pendingFiled += outcome;
          if (plan.confirmed) {
            result.crowdDenies++;
            crowdFiled += outcome;
          } else {
            result.unconfirmedDenies++;
            unconfirmedFiled += outcome;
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
    after = pending.at(-1)?.[1].messageId;
  }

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
      reason:
        "these senders were not screened out by rule: their advice rests on other first-time " +
        "senders' mail with the same subject, or was stored before ohmail recorded why, so no rule " +
        "was written and only the advised letter was filed, listed under Filed automatically to put back",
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
  return result;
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
  letters: ReadonlyArray<{ id: string; confirmed: boolean }>,
): Promise<Set<string>> {
  const out = new Set<string>();
  const pageSize = 500;
  for (let at = 0; at < letters.length; at += pageSize) {
    const page = letters.slice(at, at + pageSize);
    const unconfirmed = page.filter((l) => !l.confirmed).map((l) => l.id);
    const advised = page.filter((l) => l.confirmed).map((l) => l.id);
    const bags: SQL[] = [];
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
  address: string;
  mailboxId: string;
  /** A non-deleted held message of this sender carries `sender_check = 'impersonation'`, or `unconfirmed_hold` (mail 0176). */
  identityHeld: boolean;
  /** A non-deleted held message of this sender is one its provider did not confirm (`auth_verdict` not `pass`, NULL included). */
  unconfirmedHeld: boolean;
  /** As {@link unconfirmedHeld}, of the held messages an automatic filing may move: none the person put back. */
  unconfirmedFileable: boolean;
}

/**
 * THE WAITING SENDERS, one representative each — `screener-auto-suggest.ts#selectCandidates`'s
 * window and ordering, so the act walks the queue the surface shows in the order it shows it.
 * The differences from that pass, each deliberate: NO watermark (advice that already exists is
 * owed an act whenever the consent was given) and no advice predicate here — the advice is
 * read per sender through its one read path. The sensitivity exclusion reaches every held letter of
 * the sender, not the representative alone (`automaticFilingAdmits`): the door files the whole bag, so a
 * held code or reset leaves its sender whole for the person.
 */
async function selectWaitingSenders(
  db: Tx,
  opts: { accountId: string; limit: number; cutline: ResolvedCutline },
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
      mailboxId: reps.mailboxId,
      fromAddress: reps.fromAddress,
      // ANY held message of the sender, not the representative: advice is bought on one message, and
      // the newest may be the benign one (mail 0148).
      identityHeld: sql<boolean | number>`(${repSender} in (
      select lower(im.from_address) from ${messages} im
        join ${folderState} ifs on ifs.message_id = im.id
       where im.account_id = ${opts.accountId}
         and ifs.desired_folder = ${SCREENER_FOLDER}
         and im.deleted_at is null
         and (im.sender_check = 'impersonation' or im.unconfirmed_hold is true)
    )) is true`,
      // The same reach for the provider's word, in every mailbox of the account: the decision's door
      // moves them all.
      unconfirmedHeld: sql<boolean | number>`(${repSender} in (
      select lower(um.from_address) from ${messages} um
        join ${folderState} ufs on ufs.message_id = um.id
       where um.account_id = ${opts.accountId}
         and ufs.desired_folder = ${SCREENER_FOLDER}
         and um.deleted_at is null
         and ${unconfirmedSql(sql`um.auth_verdict`)}
    )) is true`,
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
        // No sensitive held letter of the sender, with the same reach as `identityHeld`.
        // One set, hashed: a correlated probe per sender became a nested loop.
        sql`(${repSender} in (
        select lower(${messages.fromAddress}) from ${messages}
          join ${folderState} on ${folderState.messageId} = ${messages.id}
         where ${messages.accountId} = ${opts.accountId}
           and ${folderState.desiredFolder} = ${SCREENER_FOLDER}
           and ${messages.deletedAt} is null
           and not ${automaticFilingAdmits()}
      )) is not true`,
        sql`(${reps.heldArrival} = 1 or ${senderIsActiveSql(d, opts.accountId, sql`lower(${reps.fromAddress})`, opts.cutline, gone, { candidates })})`,
        sql`not ${senderIsDecidedSql(d, opts.accountId, sql`lower(${reps.fromAddress})`)}`,
      ),
    )
    .orderBy(asc(reps.createdAt), asc(reps.messageId))
    .limit(opts.limit);

  return rows.map((r) => ({
    address: r.fromAddress.toLowerCase(),
    mailboxId: r.mailboxId,
    // Both stores' spellings of true: a pg boolean, a sqlite integer.
    identityHeld: r.identityHeld === true || r.identityHeld === 1,
    unconfirmedHeld: r.unconfirmedHeld === true || r.unconfirmedHeld === 1,
    unconfirmedFileable: r.unconfirmedFileable === true || r.unconfirmedFileable === 1,
  }));
}
