import { SCREENER_WEBINAR_REASON } from "@trafficflow/core/mail";
import { drainScreenerLearning } from "./screener-learning.js";
import { and, asc, desc, eq, isNull, notInArray, sql } from "drizzle-orm";
import { dialect } from "@trafficflow/db/dialect";
import {
  AccountErasedError,
  recordAiUse,
  routingDecisions,
  SCREENER_SUGGESTION_PROVENANCE,
  SCREENER_SUGGESTION_STATUS,
  screenerSuggestionsBySender,
  folderState,
  messageInstances,
  messages,
  resolveCutline,
  onServerPool,
  senderIsActiveSql,
  heldSenderKeysSql,
  heldArrivedInsideSql,
  senderIsDecidedSql,
  senderIsOwnSql,
  heldSortKey,
  type ResolvedCutline,
  notGoneSql,
  readGoneMailboxIds,
  screenerAttemptKey,
  storeScreenerSuggestion,
  screenerSuggestedSenderExists,
  hasScreenerSuggestionForSender,
  screenerSuggestionExhausted,
  screenerSuggestionRetryDue,
  recordScreenerSuggestionRetry,
  readScreenerLearning,
  screenerLearningContext,
  learningSnapshotIsCurrent,
  screenerTopic,
  decisionCanBeApplied,
  readAccountSettings,
  readRequestEligibility,
  reverseCharge,
  suggestionConsentGate,
  ModelConsentWithdrawn,
  type AccessPort,
  type AiUsageLine,
  type RefundObligationPort,
  type RefundObligationReason,
  type ReverseChargeFact,
  type SpendPort,
  type Tx,
} from "@trafficflow/db";
import { screenerUsageHook, type UsageHook } from "./ai-usage-line.js";
import { capabilityForKind } from "@trafficflow/core/adapters/organizer-lease";
import {
  correspondentsAmong,
  heldLettersReplyingIntoAccepted,
  makeDrizzleRepo,
  readScreeningEvidence,
} from "@trafficflow/core/adapters/drizzle-repo";
import {
  askScreeningQuestion,
  BILLING_ADVISORY_REASON,
  isHeldSpamAnswer,
  prepareScreeningQuestion,
  sendScreeningQuestion,
  screenerLearnedReason,
  capSuggestion,
  ModelDeclinedError,
  screeningSignalsForQuestion,
  senderCheckAll,
  senderFacts,
  silentLogger,
  storedSuggestionReason,
  screenerAdviceSnapshot,
  screenerVerdict,
  resolveOhboxPolicy,
  type ClassifierPort,
  type Logger,
  type SenderSignals,
} from "@trafficflow/core/mail";

/* SCREENER AUTO-SUGGEST — buy the model's advice about INCOMING held senders while the account's opt-in
 * is on. Its own file, not `screener-auto.ts` (whose invariant is that it neither calls the model nor
 * spends): this is the money contract, explicit, behind its own opt-in. It DECIDES nothing — one advisory
 * `routing_decisions` row per sender (`input_provenance = 'screener_suggestion'`, `status = 'suggestion'`,
 * never `pending_approval`/`approved`), so every sender still waits for a human. Four spend bounds: ONE
 * PURCHASE PER SENDER; the WATERMARK `account_settings.auto_suggest_at` (only senders ingested after
 * opt-in); the per-cycle cap {@link AUTO_SUGGEST_BATCH}; and `spend()` (never `tryDebit`) BEFORE the
 * model. A provider fault stops the pass. Buying is shared across the app boundary
 * (`askScreeningQuestion`, `storeScreenerSuggestion`, one ledger `screenerAttemptKey`); `apps/sidecar` runs this same function from its drain tail like `bubbleUpPass`, refused unless the host declares `unmetered`. */

/** Where held first-contact senders wait — the queue this pass reads and never writes. */
const SCREENER = "ohmail/Screener";

/**
 * HOW MANY SENDERS ONE AUTOMATIC BATCH BUYS — this pass's whole spend for one account, per cycle. The
 * SAME NUMBER as `AUTO_BATCH_SIZE` in `apps/webapp/app/shell/screener-suggest.ts`, because it is the
 * same policy: an automatic path spends without a press, so its bound must be a number somebody can live
 * with being wrong about. Ten is a rounding error against the smallest tier's monthly allowance. It is a
 * second literal, not an import (neither file can see the other — this app depends only on the mail core
 * and db), so a test READS the other source and pins them equal (asserting it FOUND the literal first).
 * ON THE STANDALONE DOOR it bounds MODEL CALLS rather than credits: the cap does nothing on an ordinary
 * drain (new senders trickle in) and bounds the one crowd — the first sync after the switch turns on.
 */
export const AUTO_SUGGEST_BATCH = 10;

/**
 * THE SENDERS A MODEL DECLINED OR THE OUTBOUND SCREEN REFUSED, held out of the candidate page for
 * a while. The page is the ten OLDEST unadvised senders and neither answer stores advice, so
 * without this the same senders came back first every cycle: ten of them and nobody behind them
 * was ever asked, and every cycle paid for the same refusals again. Keyed by the representative
 * MESSAGE, so a sender who writes again is asked about the new message at once.
 */
export interface DeclineMemory {
  heldOut(accountId: string, nowMs: number): string[];
  remember(accountId: string, messageId: string, untilMs: number): void;
}

/** A day: long enough that a decliner costs one ask a day, short enough to ask a changed model. */
export const DECLINE_COOLDOWN_MS = 24 * 60 * 60_000;

/** Per process and bounded: a restart forgets, which costs one more ask and never a stall. */
export function makeDeclineMemory(cap = 10_000): DeclineMemory {
  const held = new Map<string, { accountId: string; messageId: string; untilMs: number }>();
  return {
    heldOut(accountId, nowMs) {
      const out: string[] = [];
      for (const [key, v] of held) {
        if (v.untilMs <= nowMs) held.delete(key);
        else if (v.accountId === accountId) out.push(v.messageId);
      }
      return out;
    },
    remember(accountId, messageId, untilMs) {
      const key = `${accountId}:${messageId}`;
      held.delete(key);
      held.set(key, { accountId, messageId, untilMs });
      while (held.size > cap) held.delete(held.keys().next().value!);
    },
  };
}

const PROCESS_DECLINES = makeDeclineMemory();

/**
 * The pass's refund facts, as lines naming the account, the message row and the attempt. A host
 * with a gate and no store is a wiring fault (`refund-obligation-composition.test.ts` keeps the
 * hosted worker off it), named rather than passed over.
 */
function sayAutoRefund(
  log: Logger,
  f: ReverseChargeFact,
  accountId: string,
  messageId: string,
  attempt: string,
): void {
  if (f.fact === "settle_failed") {
    log.warn("screener_auto_suggest_refund_settle_failed", {
      accountId,
      messageId,
      attempt,
      err: f.err,
      reason:
        "the refund settled and its debt could not be marked paid; the drain sends it again " +
        "under the same attempt, which the program reverses once",
    });
    return;
  }
  log.warn("screener_auto_suggest_refund_unrecorded", {
    accountId,
    messageId,
    attempt,
    ...(f.fact === "unrecorded" ? { err: f.err } : {}),
    reason:
      f.fact === "unrecorded"
        ? "the refund obligation could not be written; the refund is still tried, and a lost " +
          "release would leave this charge with nothing to reverse it"
        : "a refund is owed and no obligation port was composed beside the gate, so a " +
          "lost release would leave this charge with nothing to reverse it",
  });
}

export interface ScreenerAutoSuggestDeps {
  /** Scope to ONE account — the worker loops its served accounts. */
  accountId: string;
  /** The cycle tail's clock, asked before each purchase after the first; a bought sender leaves
   *  the candidate set, so the next call goes on at the next unbought one. */
  until?: () => boolean;
  /**
   * The model, resolved for THIS cycle.
   *
   * ABSENT ⇒ the pass does not run and does not even read the opt-in. That covers both the
   * deployment with no model configured and the one whose classifier circuit is currently OPEN,
   * and in both the right answer is to do nothing: there is no user waiting on this, so a pass
   * that spent now and failed at the model would charge for an outage we already know about.
   */
  classifier?: ClassifierPort;
  /**
   * The account's AI spend gate. ABSENT ⇒ the pass does not run unless {@link unmetered} DECLARES
   * that this host has no ledger — this is the only thing in the product that spends without a
   * press, so "we did not supply one" is not a state it may operate in.
   */
  credits?: SpendPort;
  access?: AccessPort;
  /**
   * A HOST DECLARING THAT NOTHING HERE IS METERED, which is not the same as omitting the gate. `true` is
   * the standalone desktop engine and nothing else: that tier is free, its model is the installer's own
   * key or machine, and there is no ledger to read (`apps/sidecar`'s service bag declares its entitlements
   * `UNMETERED`). A DECLARATION, not an inference from `credits === undefined`, for the reason
   * `sendSurfaceMaxTotalBytes: null` is: a host that said nothing gets the STRICTER branch. Inferring
   * "unmetered" from an absent gate would turn a future wiring mistake (a `classifyGateFor` returning
   * undefined for a missing subscription row) into a pass that spends with no meter, silently and for
   * ever; here the same mistake does nothing, which is visible. A test pins both directions.
   */
  unmetered?: true;
  /** A self-hosted worker can maintain notes with its configured model. */
  unmeteredLearning?: true;
  /**
   * WHERE A REFUND THIS PASS OWES IS REMEMBERED. Composed beside {@link credits} by any host with
   * an entitlements program; absent on an unmetered one, which owes nothing.
   *
   * A refund here is a `release` like any other and can be lost like any other, and a lost one is
   * a person charged for advice they never got. The obligation is written BEFORE the reversal is
   * tried, so the debt survives the call. With a gate and no port the shortfall is LOGGED by name
   * rather than passed over; `refund-obligation-composition.test.ts` is what keeps the hosted
   * worker from reaching that line at all.
   */
  obligations?: RefundObligationPort;
  /** The account's own "who belongs in my Ohbox" words, so a bought suggestion asks the same
   *  question a user-pressed one does. Absent ⇒ omitted from the request. */
  ohboxBar?: string;
  /** Where this host records usage: each candidate's model call is attributed to the account as
   *  `screener`, and its line rides that candidate's release. Absent ⇒ nothing is recorded. */
  usageHook?: UsageHook;
  recordRewriteUsage?: (line: AiUsageLine) => void;
  noteFault?: (err: unknown) => void;
  log?: Logger;
  /** Test seam. Default {@link AUTO_SUGGEST_BATCH}. */
  batch?: number;
  /** Test seam. Default: this process's {@link DeclineMemory}. */
  declines?: DeclineMemory;
  /**
   * The clock, for the cutline (an account with no baseline slides its window from now) and for
   * the decline hold-out. The hosted pass leaves it absent and takes the real clock.
   */
  now?: () => Date;
}

export interface ScreenerAutoSuggestResult {
  /** False ⇒ nothing was bought and nothing was read past the probe: not opted in, or no model. */
  ran: boolean;
  /** Eligible senders this cycle's page held — at most `batch`. */
  examined: number;
  /** Suggestions stored. */
  bought: number;
  /**
   * Attempts this pass was CHARGED for and kept — what happened, not what it cost: the price is the
   * metering program's, which debits it. A `duplicate` is not counted, nor a refunded attempt (a
   * sender advised meanwhile, a decline).
   */
  chargedAttempts: number;
  /** Why the pass stopped early, if it did. Absent ⇒ it ran the page out. */
  stopped?: "out_of_credits" | "spend_unavailable" | "ai_disabled" | "model_unavailable";
  /** True ⇒ the page was full, so more eligible senders wait for the next cycle. */
  capped: boolean;
}

/** One candidate: the sender's representative held message, and what the question needs. */
interface Candidate {
  legacyId: string | null;
  superseded: boolean;
  messageId: string;
  /** WHICH MAILBOX — the unit `decisionCanBeApplied` is asked about, exactly as the manual route
   *  asks it: two mailboxes on one account can have different organizers. */
  mailboxId: string;
  fromAddress: string;
  fromName: string | null;
  subject: string;
  snippet: string;
  /** `messages.auth_verdict` — NULL on every row until the column is wired; permissive there. */
  authVerdict: string | null;
  /** The conversation the letter belongs to: several of one in a set are people answering one another. */
  threadId: string | null;
}

/** Reuse only the exact old purchase, while its letter still waits for this account. */
async function stillHeld(db: Tx, accountId: string, c: Candidate): Promise<boolean> {
  const advice = (await screenerSuggestionsBySender(db, accountId, [c.fromAddress])).get(c.fromAddress);
  if (
    !advice ||
    advice.id !== c.legacyId ||
    !advice.snapshot ||
    advice.snapshot.modelSpam !== undefined ||
    advice.snapshot.modelConfidence !== undefined ||
    !isHeldSpamAnswer(advice.snapshot, advice.senderReason)
  )
    return false;
  const [held] = await db
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(
      and(
        eq(messages.accountId, accountId),
        eq(messages.id, c.messageId),
        isNull(messages.deletedAt),
        eq(folderState.desiredFolder, SCREENER),
        sql`not ${senderIsDecidedSql(dialect(db), accountId, sql`lower(${messages.fromAddress})`)}`,
      ),
    );
  return !!held;
}

const EMPTY = (): ScreenerAutoSuggestResult => ({
  ran: false,
  examined: 0,
  bought: 0,
  chargedAttempts: 0,
  capped: false,
});

/**
 * THE PASS, for ONE account. A no-op — one PK read — for every account that has not opted in.
 *
 * Pure and hermetic: a database handle, a classifier port, a gate and a logger, so a test drives it
 * with no worker, no lease and no network.
 */
export async function screenerAutoSuggestPass(
  db: Tx,
  deps: ScreenerAutoSuggestDeps,
): Promise<ScreenerAutoSuggestResult> {
  const log = deps.log ?? silentLogger;
  const batch = deps.batch ?? AUTO_SUGGEST_BATCH;
  const { accountId, classifier, credits: gate } = deps;
  const rewriteCall =
    deps.usageHook && deps.recordRewriteUsage
      ? screenerUsageHook(deps.usageHook, accountId, deps.recordRewriteUsage)
      : undefined;
  if (deps.access || deps.unmetered || deps.unmeteredLearning) {
    await drainScreenerLearning(db, accountId, classifier, deps.now, deps.access, rewriteCall);
  }

  // MODEL AND METER FIRST, BEFORE THE OPT-IN IS EVEN READ. Neither is a refusal to report: a host
  // with no classifier does not sell this, and a pass with no gate must not spend. Checking them
  // ahead of the probe also makes the common no-model case free.
  //
  // `!gate && !deps.unmetered` and NOT `!gate`: a host with no ledger has to SAY so — see
  // {@link ScreenerAutoSuggestDeps.unmetered} for why an absent gate alone may never be read as
  // permission. The hosted worker passes a gate and no declaration, so this line is byte-for-byte
  // the refusal it always was for it.
  if (!classifier) return EMPTY();
  if (!gate && !deps.unmetered) return EMPTY();

  // Read the stored watermark and cutline together. The caller reports a read failure before any model work.
  const settings = await readAccountSettings(db, accountId);
  const watermark = settings?.autoSuggestAt;
  if (!(watermark instanceof Date) || !Number.isFinite(watermark.getTime())) return EMPTY();

  const consent = suggestionConsentGate(db, accountId, watermark, deps.access);

  const now = deps.now?.() ?? new Date();
  const cutline = resolveCutline({
    baselineAt: settings?.screeningBaselineAt ?? null,
    dormancyDays: settings?.dormancyDays ?? null,
    scope: settings?.screeningScope ?? null,
    now,
  });
  const declines = deps.declines ?? PROCESS_DECLINES;
  const page = await selectCandidates(db, {
    accountId,
    watermark,
    limit: batch,
    cutline,
    exclude: declines.heldOut(accountId, now.getTime()),
  });

  /* ── NO ORGANIZER, NO SPEND ────────────────────────────────────────────────────────────────
   *
   * The gate the MANUAL purchase route has had since 0.14.1, applied at the automatic caller
   * through the SAME function. Stop the sole organizer and Cloud keeps the connected reader in
   * its served list: this pass went on buying the model's advice about held senders every cycle,
   * advice whose only use is a decision that mailbox may no longer make. Nobody pressed anything,
   * so nobody was told — the charge just kept happening.
   *
   * ONE READ PER DISTINCT MAILBOX, not per sender: forty senders in one mailbox ask once. Asked
   * BEFORE the loop, so an ineligible mailbox costs one indexed PK read per cycle and no spend at
   * all; asked AGAIN inside the exclusive region below, because a stand-down landing between this
   * read and the claim is the race this filter cannot see, and that charge is refunded.
   */
  const appliable = await appliableMailboxes(db, accountId, page);
  const organized = page.filter((c) => appliable.get(c.mailboxId) === true);
  if (organized.length < page.length) {
    log.info("screener_auto_suggest_no_organizer", {
      accountId,
      dropped: page.length - organized.length,
      reason:
        "no install can apply a Screener decision on these mailboxes, so their advice is " +
        "not bought — the condition the manual purchase route refuses",
    });
  }
  /* NOBODY THIS ACCOUNT WROTE TO IS BOUGHT A SUGGESTION: they are not a first contact, and the
     Screener's retro lets them through. Asked once for the page, before the money question. */
  const written =
    organized.length === 0
      ? new Map()
      : await correspondentsAmong(db, {
          accountId,
          senders: organized.map((c) => c.fromAddress),
          references: "held",
        });
  /* …NOR A LETTER THE GATE'S THREAD ARM WOULD LET IN (owner, 7 Dec 2026): judged letter by letter, the
     representative's own evidence, so a sender's other held mail never hides this one from advice; the
     thread-admission pass lets such a letter in. */
  const threaded = organized.filter((c) => c.threadId !== null);
  const conversations =
    threaded.length === 0
      ? new Map()
      : await heldLettersReplyingIntoAccepted(
          db,
          accountId,
          threaded.map((c) => c.messageId),
          await makeDrizzleRepo(db as unknown as Parameters<typeof makeDrizzleRepo>[0]).listRules(accountId),
        );
  const candidates = organized.filter(
    (c) => !written.has(c.fromAddress.trim().toLowerCase()) && !conversations.has(c.messageId),
  );
  if (candidates.length < organized.length) {
    log.info("screener_auto_suggest_correspondent", {
      accountId,
      skipped: organized.length - candidates.length,
      reason: "these senders are people this account wrote to, so no advice about them is bought",
    });
  }

  const result: ScreenerAutoSuggestResult = {
    // `capped` reads the PAGE, which is what the query answered; `examined` reads the eligible
    // set, which is what this field has always meant.
    ...EMPTY(),
    ran: true,
    examined: candidates.length,
    capped: page.length >= batch,
  };

  // WHO THESE SENDERS REALLY ARE, BEFORE ANY OF THEM IS ASKED ABOUT. Deterministic, free, and
  // over the WHOLE candidate set at once because `campaign` is a fact about the set: one subject
  // arriving from unrelated strangers is invisible to a check that sees one message. The answer
  // is used twice below — as facts in the request, and as the cap on what comes back.
  const evidence = await readScreeningEvidence(
    db,
    accountId,
    candidates.map((c) => c.messageId),
    {
      includeWriting: true,
    },
  );
  const signals = senderCheckAll(
    candidates.map((c) => ({
      fromAddress: c.fromAddress,
      fromName: c.fromName,
      subject: c.subject,
      snippet: c.snippet,
      authVerdict: c.authVerdict,
      conversation: c.threadId,
      screening: evidence.get(c.messageId),
    })),
  );

  const exhaustIfNeeded = async (c: Candidate): Promise<boolean> => {
    if (
      (await recordScreenerSuggestionRetry(db, accountId, c.messageId, {
        grant: watermark,
        advance: true,
      })) !== "exhausted"
    )
      return false;
    await storeScreenerSuggestion(db, {
      accountId,
      messageId: c.messageId,
      destination: SCREENER,
      confidence: 0,
      rationale: "",
      spam: false,
      senderReason: "none",
      failed: true,
    });
    return true;
  };

  for (const [index, c] of candidates.entries()) {
    if (index > 0 && deps.until?.()) {
      result.capped = true;
      break;
    }
    // The set-wide check above, for this candidate. Never undefined — `senderCheckAll` answers one
    // per input, in order — and an empty one would silently disarm the cap, so it is asserted.
    const measured: SenderSignals = signals[index] ?? { senderDomain: "", urgency: false };
    // The message key lets a press and the worker share the same spend claim. A failed attempt
    // returns its debit. An unmetered host skips the gate.
    if (
      c.legacyId &&
      (measured.billingImpersonation ||
        (measured.impersonation && (!settings.screenerAutoActAt || measured.urgentBrandImpersonation)) ||
        measured.brandMention ||
        measured.brandMismatch)
    ) {
      declines.remember(accountId, c.messageId, now.getTime() + DECLINE_COOLDOWN_MS);
      continue;
    }
    const attemptKey = screenerAttemptKey(c.messageId);
    let chargedAttempt: string | undefined;
    let previousAttempt: string | undefined;
    let countedCharge = false;
    // Only a stored answer keeps the charge. Eligibility exits give back any new debit.
    let refundOnRelease: RefundObligationReason | null = "drafter_failed";
    let claimed = false;
    let released = false;
    /** This candidate's model call, once made, for the one release to carry. */
    const usageLines: AiUsageLine[] = [];
    /**
     * Give the claim back, once; reverse the charge only when told to — through `reverseCharge`,
     * the pressed Screener's and the drafting route's door. The debt is written before the
     * reversal is tried, a write that throws is named and the reversal still tried, and only a
     * written debt is settled on a `settled` receipt. `owe` is idempotent per (account, attempt),
     * so a pass that dies after writing and before releasing owes the same one debt next cycle.
     */
    const releaseClaim = async (reason: RefundObligationReason | null): Promise<void> => {
      if (!gate || !claimed || released) return;
      released = true;
      const meta = { messageId: c.messageId };
      const usage = usageLines.length ? { usage: usageLines } : {};
      if (reason === null || chargedAttempt === undefined) {
        await gate.release(accountId, { action: "screener", attemptKey, refund: false, meta, ...usage });
        return;
      }
      const attempt = chargedAttempt;
      const { receipt } = await reverseCharge(
        gate,
        deps.obligations,
        {
          accountId,
          action: "screener",
          attemptKey,
          attempt,
          reason,
          meta,
          ...usage,
        },
        (f) => sayAutoRefund(log, f, accountId, c.messageId, attempt),
      );
      if (countedCharge && receipt === "settled") result.chargedAttempts--;
    };
    const learned = await readScreenerLearning(db, { accountId, mailboxId: c.mailboxId }, now);
    const lessons = c.legacyId
      ? {}
      : screenerLearningContext(learned, {
          fromAddress: c.fromAddress,
          authVerdict: c.authVerdict,
          topic: screenerTopic(c.subject),
        });
    const checked = screeningSignalsForQuestion(measured, deps.ohboxBar, lessons);
    const facts = senderFacts(checked);
    const letter = {
      language: settings.locale === "de" ? ("de" as const) : ("en" as const),
      fromAddress: c.fromAddress,
      fromName: c.fromName,
      subject: c.subject,
      snippet: c.snippet,
      headerFacts: evidence.get(c.messageId)?.headers,
      ...(deps.ohboxBar ? { ohboxBar: deps.ohboxBar } : {}),
      ...(facts ? { senderFacts: facts } : {}),
    };
    const input = prepareScreeningQuestion({ ...letter, ...lessons });
    if (!input) {
      declines.remember(accountId, c.messageId, now.getTime() + DECLINE_COOLDOWN_MS);
      continue;
    }
    const personalized = Boolean(input.learnedWords || input.recentCorrections);
    try {
      if (gate) {
        const outcome = await gate.spend(accountId, "screener", attemptKey, {
          messageId: c.messageId,
          ...(personalized ? { learning: true } : {}),
        });
        // SOMEBODY IS ALREADY BUYING THIS ONE: SKIP THE CANDIDATE, NOT THE PASS. `continue`, where every
        // other refusal `break`s — the others are properties of the ACCOUNT (empty balance, a subscription
        // that may not spend, an unwell ledger), so every remaining candidate would refuse the same way and
        // continuing is N useless round trips. This is a property of ONE MESSAGE: the user is pressing
        // Suggest for that sender right now (SEC3-MONEY-1), which needs no unusual behaviour since this pass
        // and that surface select the same representative. Nothing is lost — the request path stores the
        // verdict and `selectCandidates` filters it out next cycle — and it is NOT counted in `stopped`,
        // which would make a healthy cycle read as a refusal.
        if (outcome.verdict === "inflight") {
          log.info("screener_auto_suggest_inflight", { accountId, messageId: c.messageId });
          continue;
        }
        if (outcome.verdict !== "ok" && outcome.verdict !== "duplicate") {
          // FIRST REFUSAL STOPS THE ACCOUNT'S PASS FOR THIS CYCLE. Every remaining candidate would be
          // refused for the same reason — the balance, the subscription state, or the ledger — so
          // continuing would be N useless round trips per cycle, for ever, on every empty account.
          // One refused call per opted-in account per cycle is the bound this gives.
          result.stopped =
            outcome.verdict === "insufficient"
              ? "out_of_credits"
              : outcome.verdict === "refused" && outcome.reason === "ai_disabled"
                ? "ai_disabled"
                : "spend_unavailable";
          break;
        }
        // THE CLAIM IS THIS PASS'S FROM HERE, and only from here: `ok` and `duplicate` are the two
        // verdicts that hand it over, and the door below gives back nothing without this line.
        claimed = true;
        // Recorded, not yet counted: `result.chargedAttempts` moves below, once this candidate is past
        // the entitlement re-check, because a charge that is handed straight back moved nothing.
        if (outcome.verdict === "ok") {
          chargedAttempt = outcome.attempt;
          if (personalized && outcome.chargedCredits !== 1 && outcome.chargedCredits !== 2) {
            result.stopped = "spend_unavailable";
            break;
          }
        } else {
          previousAttempt = outcome.attempt;
          if (personalized && outcome.chargedCredits !== 0) {
            result.stopped = "spend_unavailable";
            break;
          }
        }
      }

      // THE ORGANIZER, RE-ASKED INSIDE THE EXCLUSIVE REGION. The filter above ran once for the
      // whole page; a stand-down, a removal or a takeover by an older build landing between that
      // read and this claim leaves a charge for advice that can no longer be applied. Asked again
      // where it sees every earlier commit, and the charge comes back through the obligation row
      // rather than being written off — this is the same "a spend that bought nothing" class as a
      // drafter that threw, and the same door reverses it.
      if (
        !decisionCanBeApplied(
          await readRequestEligibility(db, accountId, c.mailboxId, capabilityForKind("screener.decide")),
        )
      ) {
        log.info("screener_auto_suggest_organizer_left", {
          accountId,
          messageId: c.messageId,
          ...(chargedAttempt !== undefined ? { refunding: chargedAttempt } : {}),
        });
        refundOnRelease = "no_organizer";
        continue;
      }

      // THE ENTITLEMENT, RE-ASKED INSIDE THE EXCLUSIVE REGION (SEC3-MONEY-1, SEC3-MONEY-3). `selectCandidates`
      // ran once at the top, so a caller that advised this SENDER since (a press, the client's batch, another
      // host) leaves a candidate list that predates the answer; the question is asked again here where it sees
      // every earlier holder's commit. BY SENDER, and UNCONDITIONALLY — both corrections: it used to ask about
      // the MESSAGE and only on `duplicate`, which is right for the pressed path and wrong here, where two
      // hosts picking DIFFERENT representatives for one sender hold two ledger sources and both charge. THE
      // CHARGE COMES BACK via `refundAttempt` (not `refund`, whose marker any non-charging decision clears);
      // it holds the attempt id this pass was told it charged. Exactly-once is the ledger's (`UNIQUE
      // (account_id, refund:<attempt>)` plus the refund-origin trigger), so a retry cannot pay twice.
      // A repair must reuse the existing debit. Return an unexpected fresh charge immediately.
      if (
        c.legacyId
          ? chargedAttempt !== undefined || !(await stillHeld(db, accountId, c))
          : await hasScreenerSuggestionForSender(db, accountId, c.fromAddress)
      ) {
        if (c.legacyId) declines.remember(accountId, c.messageId, now.getTime() + DECLINE_COOLDOWN_MS);
        if (chargedAttempt !== undefined) {
          log.info("screener_auto_suggest_sender_already_advised", {
            accountId,
            messageId: c.messageId,
            refunded: chargedAttempt,
          });
        }
        // THE ONE EXIT THAT REVERSES THE CHARGE. The door below names the attempt this pass was
        // told it charged, which is the stronger claim than any in-process marker: exactly-once is
        // the ledger's, so a retry cannot pay twice.
        refundOnRelease = "already_advised";
        continue;
      }
      // A `charged: false` is a free retry of an attempt already on record — counting it would say
      // the account paid twice for one message. Attempts, not credits: the program prices them.
      countedCharge = chargedAttempt !== undefined;
      if (countedCharge) result.chargedAttempts++;
      const beforeDispatch = async () => {
        await consent.beforeDispatch();
        if (
          personalized &&
          !(await learningSnapshotIsCurrent(
            db,
            { accountId, mailboxId: c.mailboxId },
            learned,
            deps.now?.() ?? new Date(),
          ))
        ) {
          throw new ModelConsentWithdrawn();
        }
      };
      let verdict;
      let filing: ReturnType<typeof capSuggestion> | undefined;
      try {
        const call = {
          beforeDispatch,
          ...(deps.usageHook
            ? screenerUsageHook(deps.usageHook, accountId, (line) => {
                usageLines.push(line);
              })
            : {}),
        };
        verdict = await sendScreeningQuestion(classifier, input, call);
        if (personalized && settings.screenerAutoActAt && verdict.destination === "ohmail/Screened") {
          try {
            filing = capSuggestion(
              await askScreeningQuestion(classifier, letter, {
                ...call,
                beforeDispatch: consent.beforeDispatch,
              }),
              checked,
              undefined,
              true,
            );
          } catch (err) {
            // The personalized answer is already bought. Automatic filing can wait for ordinary advice.
            deps.noteFault?.(err);
          }
        }
      } catch (err) {
        if (err instanceof ModelConsentWithdrawn) break;
        if (c.legacyId) {
          // Keep the paid answer on failure. Never exhaust or refund its original purchase.
          declines.remember(accountId, c.messageId, now.getTime() + DECLINE_COOLDOWN_MS);
          if (err instanceof ModelDeclinedError) continue;
          result.stopped = "model_unavailable";
          break;
        }
        if (err instanceof ModelDeclinedError) {
          log.info("screener_auto_suggest_declined", {
            accountId,
            messageId: c.messageId,
            stopReason: err.stopReason,
            refusalCategory: err.refusalCategory,
          });
          if (err.stopReason === "max_tokens") {
            if (await exhaustIfNeeded(c)) chargedAttempt ??= previousAttempt;
          } else {
            declines.remember(accountId, c.messageId, now.getTime() + DECLINE_COOLDOWN_MS);
          }
          continue;
        }
        // Stop after a provider fault so an outage cannot consume the rest of the page.
        log.warn("screener_auto_suggest_model_failed", { accountId, messageId: c.messageId, err });
        if (await exhaustIfNeeded(c)) chargedAttempt ??= previousAttempt;
        result.stopped = "model_unavailable";
        break;
      }

      // Store the recommendation after applying the shared sender checks.
      const capped = screenerVerdict(verdict, checked, !personalized && !!settings.screenerAutoActAt);
      if (c.legacyId && !(await stillHeld(db, accountId, c))) continue;
      // A repair of older advice must never decide the newer letter beside it.
      const reasonFor = (answer: typeof capped) =>
        storedSuggestionReason(c.superseded && answer.spam ? { ...answer, letterOnly: true } : answer);
      if (capped !== verdict || verdict.spam) {
        log.info("screener_auto_suggest_sender_check", {
          accountId,
          messageId: c.messageId,
          reason: reasonFor(capped),
          modelDestination: verdict.destination,
          modelSpam: verdict.spam,
          modelConfidence: verdict.confidence,
        });
      }
      const reason =
        personalized && !capped.reasonCode
          ? screenerLearnedReason(
              input.learnedWords ?? "",
              verdict.topic ?? screenerTopic(c.subject),
              capped.destination,
            )
          : undefined;
      const rationale = reason
        ? SCREENER_WEBINAR_REASON
        : capped.rationale === SCREENER_WEBINAR_REASON
          ? ""
          : capped.rationale;
      await storeScreenerSuggestion(db, {
        accountId,
        messageId: c.messageId,
        destination: capped.destination,
        confidence: capped.confidence,
        rationale,
        spam: capped.spam,
        // Which fact capped it: the act writes no rule on the address from the crowd's cap.
        senderReason: reasonFor(capped),
        snapshot: screenerAdviceSnapshot(
          { ...capped, rationale },
          checked,
          resolveOhboxPolicy(settings?.ohboxPolicy ?? null),
          verdict,
        ),
        personalized,
        ...(verdict.topic ? { topic: verdict.topic } : {}),
        ...(filing ? { filing: { ...filing, senderReason: reasonFor(filing) } } : {}),
      });
      refundOnRelease = null;
      result.bought++;
      if (!gate) await recordAiUse(db, accountId, "screener");
    } catch (err) {
      // The account was deleted while the model answered: nothing is stored, and there is nobody left to ask for.
      if (!(err instanceof AccountErasedError)) throw err;
      break;
    } finally {
      // ONE DOOR, AND AFTER THE STORE. Every exit from this candidate leaves through here — the
      // `continue`s, the two `break`s, a throw from the entitlement re-check or the store,
      // and any exit added later — because a release written on the exits somebody had in mind is
      // not a release the next exit has, and a claim left behind answers the next cycle
      // `inflight` on a message nobody worked on until the TTL runs out. Never earlier than the
      // store: between a release and the insert there is a window with no suggestion on record
      // and nothing holding the source, where a request is told `duplicate` — already paid for,
      // proceed — and buys the model a second time. A release that faults is reported once and
      // never retried, and it never replaces the error this candidate is already carrying.
      try {
        await releaseClaim(refundOnRelease);
      } catch (err) {
        log.warn("screener_auto_suggest_release_failed", { accountId, messageId: c.messageId, err });
      }
    }
  }

  if (result.bought > 0 || result.stopped) {
    log.info("screener_auto_suggest", {
      accountId,
      examined: result.examined,
      bought: result.bought,
      chargedAttempts: result.chargedAttempts,
      ...(result.stopped ? { stopped: result.stopped } : {}),
      capped: result.capped,
    });
  }
  return result;
}

/**
 * WHICH OF THIS PAGE'S MAILBOXES COULD APPLY A DECISION — one read per DISTINCT mailbox.
 *
 * Its own function rather than a loop in the pass, and not only for length: the pass's candidate
 * loop is held to ONE DOOR by a census that reads its body, and a second `for` beside it is a
 * second thing that census has to tell apart from the one it means.
 */
async function appliableMailboxes(
  db: Tx,
  accountId: string,
  page: readonly Candidate[],
): Promise<Map<string, boolean>> {
  const appliable = new Map<string, boolean>();
  for (const mailboxId of new Set(page.map((c) => c.mailboxId))) {
    appliable.set(
      mailboxId,
      decisionCanBeApplied(
        await readRequestEligibility(db, accountId, mailboxId, capabilityForKind("screener.decide")),
      ),
    );
  }
  return appliable;
}

/**
 * THE ELIGIBLE SENDERS — one representative per held sender, watermarked, unadvised, oldest first. The
 * representative is chosen by the SAME rule the Screener page and purchase use
 * (`DISTINCT ON (lower(from_address)) … ORDER BY lower(from_address), sort_key DESC, id DESC`, character
 * for character `ScreenerReadService.heldSenderPage`), which keeps the money safe: stored suggestion and
 * ledger source are both MESSAGE-keyed. The representative is the unit of WORK but no longer of
 * ENTITLEMENT (SEC3-MONEY-3): predicate 2 names the SENDER. The three outer predicates sit OUTSIDE the
 * `DISTINCT ON` so they filter a set already one row per sender — a flagged newest would else promote an
 * OLDER message and buy against different mail than the row on screen. The watermark clock is `created_at`
 * (ours), never `messages.date` (the sender's, removed from `pipeline.ts`); `ORDER BY created_at ASC`. */
async function selectCandidates(
  db: Tx,
  opts: {
    accountId: string;
    watermark: Date;
    limit: number;
    cutline?: ResolvedCutline;
    /** Representatives a model declined lately ({@link DeclineMemory}), left out BEFORE the limit. */
    exclude?: readonly string[];
  },
): Promise<Candidate[]> {
  const d = dialect(db);
  // The queue's own sort key (`heldSortKey`), so the pass buys advice about the row on screen.
  const sortKey = heldSortKey(d, { date: sql`${messages.date}`, arrivedAt: sql`${messages.createdAt}` });
  const sender = sql`lower(${messages.fromAddress})`;
  // A removed mailbox's mail is the queue's no more: never a representative, never activity.
  const gone = await readGoneMailboxIds(db, opts.accountId);

  /* ONE HELD MESSAGE PER SENDER, AS A WINDOW — the same row `distinct on (k) … order by k, o`
     picks, chosen by `row_number() over (partition by k order by o) = 1`, which both stores have
     and only the server has the first of. The ordering moves inside the window, where the leading
     `k` was never about ordering the answer. Nothing about WHICH message represents a sender
     changes, which is what the paragraph below depends on. */
  // `account_id` LEADS the predicate rather than filtering a cross-account result.
  const held = db
    .select({
      messageId: messages.id,
      mailboxId: messages.mailboxId,
      fromAddress: messages.fromAddress,
      threadId: messages.threadId,
      // THE TWO THE SENDER CHECK READS BESIDE THE SUBJECT. `from_name` is the identity the sender
      // asserted; `auth_verdict` is the one fact here nobody outside could write — NULL on every
      // row until that column is wired, and NULL is permissive, so reading it changes nothing today
      // and needs no second pass the day it is computed.
      fromName: messages.fromName,
      authVerdict: messages.authVerdict,
      subject: messages.subject,
      snippet: messages.snippet,
      createdAt: messages.createdAt,
      // CARRIED SO THE OUTER PREDICATE CAN READ THEM, and read there rather than here — see the
      // sensitivity paragraph below for why filtering inside this `DISTINCT ON` would be a defect.
      sortKey: sortKey.as("sort_key"),
      rank: sql<number>`row_number() over (
      partition by ${sender} order by ${sortKey} desc, ${messages.id} desc
    )`.as("rank"),
      // A held letter that arrived inside the cutline, over the sender's held rows: the page's mark.
      heldArrival: (opts.cutline
        ? sql<number>`max(case when ${heldArrivedInsideSql(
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
          )} then 1 else 0 end) over (partition by ${sender})`
        : sql<number>`0`
      ).as("held_arrival"),
    })
    .from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(
      and(
        eq(messages.accountId, opts.accountId),
        eq(folderState.desiredFolder, SCREENER),
        // A letter gone from the server (mail 0065) is in no list and its words are scrubbed: left out
        // where the representative is chosen, as the queue's window does (`heldSenderReps`).
        isNull(messages.deletedAt),
        notGoneSql(d, messages.mailboxId, gone),
      ),
    );
  const reps = held.as("reps");
  // Both query shapes include retries the person already approved before automatic suggestions began.
  const afterWatermark = sql`(${reps.createdAt} > ${d.ts(opts.watermark)}
    or ${screenerSuggestionRetryDue(opts.accountId, sql`${reps.messageId}`)})`;
  const candidates = onServerPool(db) ? heldSenderKeysSql(d, opts.accountId, gone) : undefined;

  const rows = await db
    .select({
      legacyId: sql<string | null>`${routingDecisions.id}`.as("legacy_id"),
      rank: reps.rank,
      messageId: reps.messageId,
      mailboxId: reps.mailboxId,
      fromAddress: reps.fromAddress,
      fromName: reps.fromName,
      authVerdict: reps.authVerdict,
      subject: reps.subject,
      snippet: reps.snippet,
      threadId: reps.threadId,
    })
    .from(reps)
    // The old guard discarded the answer. Only its zero-confidence holds since introduction
    // can re-enter this bounded queue. A fresh snapshot records the answer even on another hold.
    .leftJoin(
      routingDecisions,
      and(
        eq(routingDecisions.accountId, opts.accountId),
        eq(routingDecisions.messageId, reps.messageId),
        eq(routingDecisions.inputProvenance, SCREENER_SUGGESTION_PROVENANCE),
        eq(routingDecisions.status, SCREENER_SUGGESTION_STATUS),
        eq(routingDecisions.destination, SCREENER),
        eq(routingDecisions.confidence, 0),
        eq(routingDecisions.spam, false),
        eq(routingDecisions.rationale, ""),
        sql`${routingDecisions.createdAt} >= ${d.ts(new Date(Date.UTC(2026, 11, 10)))}`,
        sql`substr(${routingDecisions.senderReason}, 1, ${BILLING_ADVISORY_REASON.length + 1}) = ${BILLING_ADVISORY_REASON + "\n"}`,
        sql`${routingDecisions.senderReason} not like '%"modelSpam"%'`,
        sql`${routingDecisions.senderReason} not like '%"modelConfidence"%'`,
      ),
    )
    .where(
      and(
        // Only buy the representative. A paid hold still belongs to its original letter.
        sql`(${reps.rank} = 1 or ${routingDecisions.id} is not null)`,
        // (1) THE WATERMARK — consent began before this message did, or a retry is due.
        afterWatermark,
        // (2) THE PROGRESS MARKER AND PER-SENDER ENTITLEMENT, IN ONE PREDICATE: a SENDER this account holds
        // advice about (bought by this pass earlier, the client's on-open batch, or the manual ladder) is
        // not re-bought or re-asked. THIS ARM READ `rd.message_id = reps.messageId` AND THAT WAS THE DRAIN
        // (SEC3-MONEY-3): the defect lived in the COMPOSITION, not the line — the representative is the
        // sender's NEWEST held message, so a sender sending again promoted a message with no suggestion row,
        // satisfied this predicate and the watermark, and was charged under a brand-new ledger source. No
        // aliases, no user action after opt-in — ten senders a cycle until the balance was gone, at the
        // choosing of anyone who can email the account.
        sql`(${routingDecisions.id} is not null or not ${screenerSuggestedSenderExists(dialect(db), opts.accountId, sql`lower(${reps.fromAddress})`)})`,
        // (3) A representative that exhausted its retries is not bought again.
        sql`not ${screenerSuggestionExhausted(opts.accountId, sql`${reps.messageId}`)}`,
        // (4) THE CUTLINE — the same expression `GET /consent` counts through and `GET /screener`
        // now lists through. Without it this pass bought advice about senders no surface shows,
        // which is money spent on a question nobody is being asked. Absent ⇒ inert, so a caller
        // that reads no settings gets the query it always had.
        // A letter at the gate that arrived inside the cutline counts whatever its Date, as on the page.
        opts.cutline
          ? sql`(${reps.heldArrival} = 1 or ${senderIsActiveSql(d, opts.accountId, sql`lower(${reps.fromAddress})`, opts.cutline, gone, { candidates })})`
          : undefined,
        // (5) THE DECIDED PREDICATE — the same expression the queue's page excludes through, and
        // UNCONDITIONAL for that page's reason. This pass builds its own candidate set, so arm (4)'s
        // argument reaches it twice: a sender the Screener no longer lists is a sender no surface
        // shows, and buying advice about them is money spent on a question nobody is asked.
        sql`not ${senderIsDecidedSql(d, opts.accountId, sql`lower(${reps.fromAddress})`)}`,
        // (6) THE ACCOUNT ITSELF — its own mail at the gate is no decision, so no advice is bought on it.
        sql`not ${senderIsOwnSql(d, opts.accountId, sql`lower(${reps.fromAddress})`)}`,
        // (7) A RECENT DECLINE — held out before the limit, so the page reaches the senders behind it.
        opts.exclude && opts.exclude.length > 0 ? notInArray(reps.messageId, [...opts.exclude]) : undefined,
        // (8) A COPY ON RECORD — the server held the letter at the last read. The reaper tombstones one
        // left without only after a read saw it go, or hourly; the row on screen is still this letter,
        // so the test sits outside the window and its sender waits for the reaper.
        // Asked per representative by its id (`is true` keeps it from becoming a join the planner
        // runs as a scan of every copy per representative).
        sql`exists (select 1 from ${messageInstances} cr
        where cr.message_id = ${sql.identifier("reps")}.${sql.identifier(messages.id.name)}) is true`,
      ),
    )
    .orderBy(
      asc(sql`case when ${routingDecisions.id} is null then 0 else 1 end`),
      asc(reps.createdAt),
      asc(reps.messageId),
    )
    .limit(opts.limit);

  return rows.map((r) => ({
    legacyId: r.legacyId,
    superseded: Number(r.rank) !== 1,
    messageId: r.messageId,
    mailboxId: r.mailboxId,
    fromAddress: r.fromAddress.toLowerCase(),
    fromName: r.fromName,
    authVerdict: r.authVerdict,
    subject: r.subject,
    snippet: r.snippet,
    threadId: r.threadId ?? null,
  }));
}
