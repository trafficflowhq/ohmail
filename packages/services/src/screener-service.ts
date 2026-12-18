import { senderWaits } from "@trafficflow/core/consent-placement";
import { cleanDisplayName } from "@trafficflow/core/mailbox-address";
import { relaySenderSql, relayShareOfRowSql, relayShareSql, shareNotices } from "./relay-share.js";
import { sharePairMatch, SCREENER_WEBINAR_REASON } from "@trafficflow/core/mail";
import type { ScreenerTopic } from "@ohmail/wire";
import { and, desc, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { ScreenerQuoteGrant } from "@ohmail/wire";
import {
  recordAiUse, reconcileRuleCreate, ruleCreatePayload,
  messages,
  mailboxes,
  messageInstances,
  folderState,
  routingDecisions,
  claimIdempotencyKey, settleIdempotencyKey, releasePendingIdempotencyKey,
  IDEMPOTENCY_PENDING_STATUS, IDEMPOTENCY_PENDING_BODY,
  screenerAttemptKey,
  hasScreenerReview, SCREENER_REVIEW_STATUS, storeScreenerSuggestion, readScreenerAdvice, type ScreenerAdviceSnapshot, screenerMessageRef, readScreenerLearning, screenerLearningContext, learningSnapshotIsCurrent, screenerTopic, type ScreenerLearningState,
  screenerSuggestionsBySender,
  SCREENER_SUGGESTION_PROVENANCE, SCREENER_SUGGESTION_FAILED, screenerSuggestionExhausted, recordScreenerSuggestionRetry,
  UNPRICED,
  readAccountSettings, readSuggestionGrant, resolveCutline, reverseCharge, suggestionConsentGate, ModelConsentWithdrawn, type ReverseChargeFact,
  // 0.14.1, 0.14.1 — the request path. See `screener-apply.ts` and `organizer-role.ts` in
  // `@trafficflow/db` for why the transactional core and the eligibility read live there.
  senderIsActiveSql, activeSenderKeysSql, activeSenderMessageSql, cutlineInstant, senderIsDecidedSql, senderIsOwnSql, heldSortKey, type CutlineSet, notGoneSql, readGoneMailboxIds,
  senderHasHeldArrivalSql, screenerSuggestedSenderExists,
  senderHasHeldClaimSql, heldClaimKeysSql, heldClaimInsideSql, heldForIdentitySql, heldArrivedInsideSql, heldRowById, applyScreenerDecision, parseDecisionScope, confirmedScreenerRows, AccountErasedError, readAccountErasedAt, domainOf, ruleNamesSenderSql, ruleSetNamesSenderSql,
  readRequestEligibility, decisionCanBeApplied, readListAddresses, readListAddressesLetIn, mailboxTakesPressSql,
  readListClaimsFiledAlone, listOutstandingForAccount, inTransactionHandle, onServerPool,
  OrganizedElsewhereError, MailboxNotFoundError, ringFilingDoorbell,
  type AppliedScreenerRow, type RequestEligibility, type OrganizedBy,
  type Tx,
} from "@trafficflow/db";
// Values from the root barrel's pure leaf, the GATE as a type only — see `drafting-service.ts`.
/* The PORT, from the root barrel — not `@trafficflow/db/cloud`, which is the half that
 * answers. This service names a gate it may be handed; it never builds one, and it must
 * compile in a deployment where no gate and no ledger exist. */
import type {
  AccessPort, ActionPricing, AiCreditGate, AiRefusalReason, AiUsageHost, RefundObligationPort, SpendPort,
} from "@trafficflow/db";
import { carryDialect, dialect } from "@trafficflow/db/dialect";
import { usageLines } from "./ai-usage-lines.js";
import type {
  AdapterPort, ClassifierInput, ClassifierPort, ScreeningAsk, Destination, NativeLocator, OhboxPolicy,
  KeyProvider, SenderSignals,
} from "@trafficflow/core/mail";
import {
  applyReconcileAction, askScreeningQuestion, prepareScreeningQuestion, sendScreeningQuestion, screenerLearnedReason, canonicalDestination, capSuggestion, createLogger,
  DESTINATIONS, effectForDestination, isDecidedDestination, ModelDeclinedError,
  resolveOhboxPolicy, screeningSignalsForQuestion, senderCheckAll, senderDomainOf, senderFacts, storedSuggestionReason, SCREENING_AUTH_VERDICTS,
  isRelayShare, asAuthVerdict, ownedSenderName, isHeldSpamAnswer, recheckScreenerSnapshot, screenerAdviceSnapshot, displayedScreenerAdvice, suggestionAdvice, type ScreeningEvidence,
} from "@trafficflow/core/mail";
/* The verdict derivation moved to its own leaf when `materializeScreenerSuggestion` became its
   third reader — one reading for the page, the purchase and the `/sync` entity. */
import {
  checkUncheckedById, correspondentsAmong, heldLettersReplyingIntoAccepted, makeDrizzleRepo, readScreeningEvidence, type ThreadAdmissionEvidence,
} from "@trafficflow/core/adapters/drizzle-repo";
/* `capabilityForKind` — the ONE map from a request kind to the capability its holder must
   advertise (mail 0094). Imported rather than spelled as a constant here so that this door and
   the record it writes cannot disagree about what `screener.decide` requires. */
import { capabilityForKind } from "@trafficflow/core/adapters/organizer-lease";
import { requestRefusalReason } from "@trafficflow/core/reader-refusal";
import {
  moveDestinationWord, planAccountFanOut, writeReaderRequest, writeReaderRequestSet, type AccountFanOut, type FanOutTarget,
} from "./reader-request.js";
import type { AccountRelations } from "@trafficflow/db";
import { bridgeDb, bridgeTx, type Db, type ServiceContext } from "./context.js";
import { materializeRules } from "./dto/materialize.js";
import { ServiceError, IdempotencyRaceLost } from "./errors.js";
import { refuseAiSpend, type AiRefusalClass } from "./ai-refusal.js";
import { getScreeningPreference } from "./screening-preference.js";
import { cutlinesOf, effectiveScreeningWindows } from "./screening-window.js";
import { LearningService } from "./learning-service.js";
import { refuseOwnAddressRule, SHARED_PROVIDER_REFUSAL_SENTENCE } from "./rules-service.js";
import { isSharedProviderDomain, sharedProviderAllowRefusal } from "@trafficflow/core/rule-order";
import { clampLimit, decodeKeysetCursor, encodeListCursor } from "./pagination.js";
import type {
  Folder,
  Page,
  RuleDTO,
  ScreenBody,
  ScreenDecisionResult,
  ScreenerItem,
  ScreenerPendingDecision,
  ScreenRequestedMailbox,
  ScreenRequestResult,
  SenderReasonCode,
} from "@ohmail/wire";

/**
 * ONE SENDER'S REFUSAL, KEPT WHOLE UNTIL THE STATUS IS DECIDED.
 *
 * `verdict` is the gate's own word — or this service's, for the two refusals it makes before the
 * gate is asked (`no_slot`, `inflight`) — and it exists because the log line is the only record
 * of WHY: a refusal nobody logged is a refusal nobody can attribute, which is what left an
 * account's "no AI credits remain" unexplainable on a four-figure balance.
 */
type GateRefusal = { refusal: AiRefusalClass; verdict: string; reason?: AiRefusalReason };

/**
 * Where a best-effort filing doorbell reports a throw. Module scope and not injected: it is a
 * single warn line on a path whose failure costs one rotation, and nothing reads it back.
 */
const doorbellLog = createLogger({ service: "filing" });

/** Where the suggest path names what it swallowed: `err` is class and code, never its message. */
const suggestLog = createLogger({ service: "screener" });

/** A purchase's refund facts, as lines naming the account and the attempt — never an address. */
function saySuggestRefund(f: ReverseChargeFact, accountId: string, attempt: string): void {
  if (f.fact === "settle_failed") {
    suggestLog.warn("screener_suggest_refund_settle_failed", {
      accountId, attempt, err: f.err,
      reason: "the refund settled and its debt could not be marked paid; the drain sends it again "
        + "under the same attempt, which the program reverses once",
    });
    return;
  }
  suggestLog.warn("screener_suggest_refund_unrecorded", {
    accountId, attempt, ...(f.fact === "unrecorded" ? { err: f.err } : {}),
    reason: f.fact === "unrecorded"
      ? "the refund obligation could not be written; the refund is still tried, and a lost "
        + "release would leave this charge with nothing to reverse it"
      : "a refund is owed and no obligation store was composed beside the gate, so a lost "
        + "release would leave this charge with nothing to reverse it",
  });
}

/** Where unknown first-contact senders are held (core routing, `source:"screener"`). */
export const SCREENER_FOLDER: Destination = "ohmail/Screener";
const YES_FOLDER: Destination = "INBOX";               // Imbox
const NO_FOLDER: Destination = "ohmail/Screened";

/**
 * THE FIVE PLACES A DECISION MAY FILE MAIL, AND THE SIXTH THAT IS NOT ONE. The DecisionBar has
 * five buttons; the wire used to carry two folders, so three buttons wrote a rule naming a place
 * the user had not chosen. `Destination`, not a screener-only vocabulary: `move` takes `{folder}`
 * and `POST /rules` takes `{destination}` — a second spelling is drift. `ohmail/Screener` IS
 * ABSENT ON PURPOSE: it is where mail is HELD, never a place consent files to — a promoted rule
 * pointing at it holds the sender at the gate for ever. Membership FIRST, agreement second:
 * `effectForDestination("ohmail/Screener")` is `"deny"`, so the agreement check alone would wave
 * it through on any `no`.
 */
const DECIDABLE_FOLDERS: ReadonlySet<string> = new Set<Destination>(DESTINATIONS.filter(isDecidedDestination));

/**
 * What the READ half is allowed to hold. No `classifier`, no `credits` — the absences ARE the
 * gate: `ScreenerReadService` is constructed with exactly this bag, so inside `list`/`decide` the
 * expressions `this.deps.classifier` and `this.deps.credits` DO NOT COMPILE. `ScreenerService`
 * destructures both out before `super`, so they are unreachable at runtime too. The alternative
 * is a `limit` constant guarding a call the read path can still make — the someone-remembers
 * form. Nobody has to remember this one.
 */
export interface ScreenerDeps {
  /**
   * The IMAP write-path adapter for the inline re-route (OUTSIDE the tx).
   * OPTIONAL: the serverless API constructs the service WITHOUT one — the DB
   * tx still sets folder_state `pending` + emits the move change, and the always-on
   * worker performs the physical IMAP move on its next reconcile cycle. The unit
   * tests inject a FakeAdapter, so the inline move still runs there.
   */
  adapter?: AdapterPort;
  learning?: LearningService;
  accountRelations?: (db: Db) => Promise<AccountRelations>;
  /**
   * Auto-unsubscribe. OPTIONAL, and absent means the feature is simply off: the
   * screen-out still happens, nothing is sent. It is called AFTER the transaction commits
   * and it never throws, because the user's filing decision is the product and the
   * unsubscribe is a courtesy on top of it.
   */
  unsubscribe?: {
    /**
     * Returns what it LOOKED AT, structurally rather than by importing the service's own type:
     * this port exists so the Screener does not depend on that module, and `considered` is the
     * one number a decision has to report — the difference between it and the target count is
     * what the hourly drain still owes.
     */
    onScreenOut(ctx: ServiceContext, messageIds: string[]): Promise<{ considered: number }>;
  };
}

/**
 * What the SUGGEST half additionally holds — the model and the money, together, one level
 * down from every read.
 */
export interface ScreenerSuggestDeps extends ScreenerDeps {
  /** The model. Absent ⇒ `POST /screener/suggest` answers 503; no read path is affected. */
  classifier?: ClassifierPort;
  /** Stable across processes serving the same deployment. */
  quoteKeys?: Pick<KeyProvider, "deriveSubkey">;
  /**
   * The AI spend gate FACTORY, per account like every other gate. Absent ⇒ unmetered. A factory
   * rather than a gate because this service is constructed ONCE per host bag and serves every
   * account, while a gate is per account by construction — it holds the account's refund markers.
   * It moved OUT of `ScreenerDeps` with the classifier, for the same reason: a read path that can
   * build a gate is a read path that can charge, and the two capabilities are only useful
   * together.
   */
  credits?: SpendPort;
  /**
   * The managed account's AI access is rechecked before dispatch. A spend refusal also uses it
   * to corroborate a payment demand.
   */
  access?: AccessPort;
  /**
   * THE WALL-CLOCK CEILING THIS HOST KILLS A REQUEST AT — declared by the composition root,
   * ABSENT for a host that has none. `suggest` admits lanes only while there is time left for the
   * work about to start (`admissionDeadline`): this − the spend call's budget − the model call's
   * ceiling − the store after it. Three hosts compose this service and ONE is killed by a
   * platform: the serverless API (`maxDuration = 60`); the desktop deliberately permits a sixty
   * second model call, so a window sized for serverless would refuse every sender after the first
   * round there. Absent means "nothing kills a request here" — a claim a deployment makes about
   * itself, stated and never inferred.
   */
  invocationBudgetMs?: number;
  /**
   * WHICH HOST THIS IS, for the usage line each release carries: the model call's tokens,
   * attributed to the account and `screener`, priced by the entitlements program. Stated by the
   * composition root; ABSENT, no line is made and a release carries what it always carried.
   */
  usageHost?: AiUsageHost;
  /**
   * THE BALANCE READ that answers "how much is left", beside the gate that spends it. A separate
   * dep, not a method on `SpendPort`: the gate is the permission question, this is a read with no
   * decision — widening the port would make every implementation (the one-line test doubles
   * included) owe an answer about a ledger they do not have. A factory taking `(db, accountId)`
   * for `credits`' reason: constructed once per host, serves every account. ABSENT ⇒
   * `remainingCredits` is omitted and the surface says nothing — the correct answer for the local
   * install and any unwired window: silence, never `0`. Also why `balanceOf` is not imported
   * here: it lives in `@trafficflow/db/cloud`, the half this module must compile without.
   */
  remaining?: (db: Tx, accountId: string) => Promise<number>;
  /**
   * WHAT ONE SUGGESTION COSTS, asked of whoever meters this host — never a figure held here.
   * Read only when a gate is composed: an unmetered host charges nothing, so it quotes nothing.
   * ABSENT ⇒ {@link UNPRICED}, and a metered host with no price withholds the quote and refuses
   * the purchase before the gate is asked — nobody is charged a figure they were not shown.
   */
  pricing?: ActionPricing;
}

/** A Screener decision's body: declared with the wire's vocabulary. */

/** Idempotency handle threaded in by the route; the row is written IN the decide tx. */
export interface ScreenIdempotency {
  key: string;
  requestHash: string;
}


/** What a decision answers, applied or queued, and where it landed per mailbox: declared with the wire's vocabulary. */

/* ── The explicit suggestion purchase ───────────────────────────────────────────────────── */

/**
 * Where a bought suggestion is STORED — a `routing_decisions` row: the table already holds "what
 * was decided about this message" — per account, FK'd to `messages`, dropped on account deletion,
 * granted to NO staff role. The two vocabulary values are NEW, matching no existing reader: the
 * pipeline's `'screener'` means "routed to the gate", not "the model advised"; reusing it merges
 * the two in every count. No `UNIQUE (account_id, message_id)`: the write deletes-then-inserts
 * and two concurrent suggests can leave two rows; the read takes the newest — untidiness, not
 * ambiguity. The value and write moved to `@trafficflow/db` (`storeScreenerSuggestion`); this
 * file keeps the name because the WHERE below is what makes a suggestion readable.
 */
const SUGGESTION_PROVENANCE = SCREENER_SUGGESTION_PROVENANCE;

/**
 * The most senders ONE `POST /screener/suggest` may cover — the PER-REQUEST cap. A cap, not a
 * truncation: over it the request is REFUSED (413) — a control that quotes a price and silently
 * buys up to the cap has priced something the user did not do. Every sender is spend-gated
 * INDIVIDUALLY, so a larger N costs proportionally more. Not a size chosen to fit one invocation:
 * fifty senders measured 100.8 s serial, 20.2 s in lanes — but the size that fits the deadline is
 * the CLIENT's (`SUGGEST_CHUNK_SIZE`, 40, deliberately below this). The run is RESUMABLE per
 * message, so a cut-short request bills only what it finished and a re-press resumes free
 * (`duplicate` re-asks nothing stored). A DRY RUN makes no model call.
 */
export const MAX_SUGGEST_SENDERS = 50;

/**
 * How long ONE `POST /screener/suggest` waits, in total, for verdicts another caller is already
 * buying. The gate refuses a second caller on a source being worked on; waiting is what makes a
 * correct system look correct — the verdict is arriving within seconds (the worker's auto-suggest
 * pass or another tab is paying), and a skip sends the person back to press again for something
 * already on its way. 2.5 s, both bounds real: below it a typical classification (~1 s, the
 * client gives it 10 s with one retry) reads as unavailable while merely in progress; above it
 * the wait eats the 60 s invocation the rest of the set must classify inside. Per REQUEST, not
 * per sender. Exceeding it costs one honest "retry", and the retry is free.
 */
const INFLIGHT_WAIT_MS = 2_500;

/**
 * How often that wait re-reads the store. Small enough to return promptly once the holder commits,
 * large enough that a full budget is ~20 indexed point reads and not a spin.
 */
const INFLIGHT_POLL_MS = 120;

/**
 * HOW MANY SENDERS OF ONE REQUEST ARE BOUGHT AT THE SAME TIME. The serial loop's wall clock was a
 * model round trip spent idle (~2 s per sender). Nothing about the money requires serial: `spend`
 * serializes on the balance row anyway, and one request's sources are distinct, so lanes never
 * contend for a claim. Five, not `Promise.all` — the smallest of three ceilings decides: the
 * provider's per-account rate limit; the pooled connection (`max: 1` — lanes queue, fine while
 * transactions are short and none spans a model call); the invocation deadline (five lanes bring
 * fifty senders to ~20 s inside 60 s). Owned here, not configuration: a tunable would be tuned
 * into a rate-limit failure, and the binding ceiling is the provider's.
 */
const SUGGEST_LANES = 5;

/**
 * THE ADMISSION WINDOW — DERIVED, NOT CHOSEN. A request killed by the platform has no error
 * handling: no response, no `finally`, no idempotency row — a sender charged and claimed before
 * that is money moved for a verdict nobody sees, and the next attempt is told `duplicate`. So the
 * window is what is left after the worst case a lane is about to start: invocation − the SPEND
 * CALL's budget − the model call's ceiling − the store after it. A round 45 s was wrong by
 * construction. Measured from the TOP of `suggest` with `Date.now()`, not `ctx.now()` — a frozen
 * test clock would switch it off silently. The release AFTER the store is left out on purpose: a
 * kill there loses nothing, since the suggestion is durable and the claim expires on its own.
 */
/** `maxDuration` on the catch-all route this service is served from. */
const SUGGEST_INVOCATION_BUDGET_MS = 60_000;

/**
 * THE WORST CASE OF ONE `askScreeningQuestion`, in wall time.
 *
 * `callCeilingMs({ timeoutMs: 10_000, maxRetries: 1 })` — the hosted API's own classifier
 * configuration — which is `timeoutMs × (maxRetries + 1) + maxRetries × MAX_RETRY_AFTER_MS`,
 * because a `Retry-After` is honoured up to that cap between attempts. A test recomputes this from
 * the real function rather than trusting the arithmetic here, so a change to either the function or
 * the deployment's numbers reddens rather than silently shrinking the margin.
 */
const SUGGEST_MODEL_CALL_CEILING_MS = 40_000;

/** The verdict's own transaction and the response after it. */
const SUGGEST_STORE_MARGIN_MS = 3_000;

/**
 * THE SPEND CALL'S OWN BUDGET — the first thing an admitted lane does, and on a metered host it is
 * a network call to another program. It was never subtracted here, which put the worst case 3 s
 * past the invocation on its own. Restated rather than imported, because `src` may not name the
 * Cloud barrel: `suggest-lane-gate.test.ts` pins it to the client's `ENTITLEMENTS_CALL_BUDGET_MS`.
 */
const SUGGEST_SPEND_CALL_CEILING_MS = 5_000;

/** What is left to admit lanes in, on a host whose ceiling is {@link SUGGEST_INVOCATION_BUDGET_MS}. */
const SUGGEST_ADMISSION_WINDOW_MS =
  SUGGEST_INVOCATION_BUDGET_MS - SUGGEST_SPEND_CALL_CEILING_MS
  - SUGGEST_MODEL_CALL_CEILING_MS - SUGGEST_STORE_MARGIN_MS;

/**
 * THE WINDOW FOR A HOST THAT STATES ITS OWN CEILING — a dependency, not the constant above. Three
 * hosts compose `ScreenerService` and only the serverless API is killed by a platform. The
 * self-hosted server and the desktop engine run in ordinary processes, and the desktop
 * deliberately permits a SIXTY SECOND call because a local model is slow — the serverless window
 * there would refuse every sender after the first round, enforcing a ceiling that host does not
 * have. So the ceiling is DECLARED by the host that has one; absent means "nothing kills a
 * request here" — the `trustedAuthservIds`/`storageCap` shape: a fact about the deployment,
 * stated by the composition root, never inferred.
 */
export function admissionDeadline(invocationBudgetMs: number | undefined): number {
  if (invocationBudgetMs === undefined) return Number.POSITIVE_INFINITY;
  return Date.now()
    + Math.max(0, invocationBudgetMs - SUGGEST_SPEND_CALL_CEILING_MS
      - SUGGEST_MODEL_CALL_CEILING_MS - SUGGEST_STORE_MARGIN_MS);
}

/**
 * HOW LONG A PENDING KEY WAITS FOR ITS ANSWER before a retry may take it over. A run the platform
 * kills has no `finally`, so its claim must free itself: the host's own ceiling plus the store
 * margin, or a quarter hour where nothing kills a request (the desktop's slow local model
 * included). A run that outlives it is answered by whichever run settles first.
 */
export function pendingKeyTtlMs(invocationBudgetMs: number | undefined): number {
  return (invocationBudgetMs ?? 15 * 60_000) + SUGGEST_STORE_MARGIN_MS;
}

/**
 * The per-sender wall time this build sizes a request against — the measured ~2 s of model round
 * trip with a third on top, so an ordinary slow answer does not push a request past its own
 * admission window.
 */
const SUGGEST_PER_SENDER_BUDGET_MS = 3_000;

/**
 * WHAT THIS SERVER TELLS A CLIENT TO PUT IN ONE REQUEST — published as
 * `suggestable.recommendedPerRequest`, a fact about THIS BUILD. DERIVED like the window: lanes
 * admit in rounds of `SUGGEST_LANES`, each round one sender's wall time, so the largest request
 * that reliably finishes is lanes × floor(window / per-sender) = 5 × floor(12 s / 3 s) = 20. It
 * was 25 while the spend call cost the window nothing, which was never true. Deliberately BELOW
 * `MAX_SUGGEST_SENDERS`: that cap is the 413 boundary, this is the latency budget — equal would
 * leave no reserve.
 */
export const SUGGEST_RECOMMENDED_PER_REQUEST =
  SUGGEST_LANES * Math.floor(SUGGEST_ADMISSION_WINDOW_MS / SUGGEST_PER_SENDER_BUDGET_MS);

/**
 * The admission arithmetic, exported so a test can recompute it from the real
 * `callCeilingMs` and the deployment's own numbers rather than trusting the constants here.
 * Nothing in the product imports it.
 */
export const SUGGEST_ADMISSION = {
  invocationMs: SUGGEST_INVOCATION_BUDGET_MS,
  spendCallCeilingMs: SUGGEST_SPEND_CALL_CEILING_MS,
  modelCallCeilingMs: SUGGEST_MODEL_CALL_CEILING_MS,
  storeMarginMs: SUGGEST_STORE_MARGIN_MS,
  windowMs: SUGGEST_ADMISSION_WINDOW_MS,
  lanes: SUGGEST_LANES,
  perSenderBudgetMs: SUGGEST_PER_SENDER_BUDGET_MS,
} as const;

/**
 * …AND THE CEILING IS PER PROCESS, NOT PER REQUEST. A bound local to one `suggest` bounds nothing
 * a rate limit cares about: ten concurrent requests would each start five lanes — fifty calls in
 * flight, the fan-out `SUGGEST_LANES` exists to prevent. This is the admission control and it
 * wraps the MODEL CALL alone: a waiting lane holds no transaction and no connection, and the wait
 * is bounded by one round trip. One process: on a container that is the whole deployment; on
 * serverless it is one instance, so the fleet-wide ceiling is the platform's invocation
 * concurrency × this number. A provider rate limit leaves the sender with `model_unavailable`.
 * If neither call saves an answer, the release refunds the debit.
 */
/** Exported for its own unit test — the mechanism, driven directly. Not part of the service API. */
export class LaneGate {
  private live = 0;
  private readonly waiting: Array<{ resolve(ok: boolean): void }> = [];
  constructor(private readonly ceiling: number) {}

  /**
   * A slot, or FALSE because `deadline` passed first. THE DEADLINE IS THE HALF THAT KEEPS THIS
   * FROM BEING A NEW BUG: a queue with no deadline turns "too many requests at once" into "a
   * request that never answers" — four multiplexed forty-sender calls are 160 two-second model
   * calls through five slots, over two minutes against a sixty-second kill. Combined with
   * charging BEFORE the wait (the first version), that left senders debited and claimed with no
   * response and no idempotency row. Both halves fixed: the slot is taken BEFORE `gate.spend()`,
   * and a slot the budget cannot buy is a REFUSAL, per sender, that spent nothing.
   */
  async acquire(deadline: number): Promise<boolean> {
    // A NON-FINITE DEADLINE IS "THIS HOST HAS NO INVOCATION CEILING" — see
    // `ScreenerDeps.invocationBudgetMs`. It waits, and it waits without a timer: `setTimeout`
    // refuses a non-finite delay (it warns and fires on the next tick), which would turn "no
    // deadline" into "every deadline has already passed".
    const bounded = Number.isFinite(deadline);
    // THE DEADLINE IS CHECKED FIRST, and the order is the whole point. It used to test capacity
    // first, so once a run passed its budget the very next lane to finish handed its slot
    // straight to another sender — admitted, debited and started AFTER the window that exists to
    // stop exactly that. A free slot is not a reason to begin work there is no time to finish.
    const left = deadline - Date.now();
    if (bounded && left <= 0) return false;
    if (this.live < this.ceiling) { this.live++; return true; }
    if (!bounded) return new Promise<boolean>((resolve) => { this.waiting.push({ resolve }); });
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const entry = {
        resolve: (ok: boolean): void => { clearTimeout(timer); resolve(ok); },
      };
      timer = setTimeout(() => {
        // REMOVED FROM THE QUEUE, and this is the leak the timeout would otherwise create: a
        // `release` that handed its slot to a waiter which has already given up would decrement
        // nothing and admit nobody, shrinking the ceiling by one for the life of the process.
        const i = this.waiting.indexOf(entry);
        if (i >= 0) this.waiting.splice(i, 1);
        resolve(false);
      }, left);
      timer.unref?.();
      this.waiting.push(entry);
    });
  }

  /** FIFO, so a request that arrived first is not starved by one that arrived later. */
  release(): void {
    const next = this.waiting.shift();
    if (next) { next.resolve(true); return; }   // the slot is handed over, never returned and re-taken
    this.live--;
  }
}

/**
 * MODULE SCOPE, deliberately — see {@link LaneGate}. One per process, shared by every request.
 *
 * EXPORTED for one reason and it is a money reason: the property that a sender is never charged
 * for a queue position can only be driven by a test that can occupy the gate, and the gate a
 * purchase actually uses is this instance. Nothing in the product imports it.
 */
export const suggestLaneGate = new LaneGate(SUGGEST_LANES);
const laneGate = suggestLaneGate;

export interface ScreenerSuggestBody {
  /** The explicit sender set. Absent, empty or unparseable ⇒ 400; never "all". */
  senders?: unknown;
  /**
   * Price this set and stop — no model call, no debit, no write.
   *
   * It exists for the client that did NOT get its senders from `GET /screener`, which today is
   * every client that matters: the webapp derives its Screener rows from `/sync` deltas
   * (`packages/client-engine/src/selectors.ts`), so the quote carried on
   * {@link ScreenerPage.suggestable} never reaches it. Rather than have that surface
   * re-implement the eligibility rule and drift from this file, it asks — once, before showing
   * the confirmation — and the answer comes from the same code path that will do the work.
   */
  dryRun?: unknown;
  /**
   * THE CEILING THE PERSON CONFIRMED, in credits — the figure the control showed beside the
   * button, handed back so the run cannot cost more than it. Ruled 2026-09-22: a confirmed run is
   * bounded by the QUOTE, with {@link MAX_SUGGEST_SENDERS} as the second and lower bound. The
   * quote and the confirm are two requests, and a stored suggestion can lapse between them — so a
   * set priced at 30 can price at 40 by the time somebody presses, and the press would buy ten
   * nobody was quoted for. ABSENT means unbounded by any quote: an older client, or a caller that
   * showed no figure. A present value that is not a non-negative integer is a 400 rather than an
   * ignored field — a money bound that silently disappears is worse than none claimed.
   */
  maxCredits?: unknown;
  quoteGrant?: unknown;
  /** Whether this request uses the account’s automatic suggestion consent. */
  automatic?: unknown;
}

export interface ScreenerSuggestion {
  sender: string;
  messageId: string;
  id?: string;
  learnedReason?: "webinar";
  /**
   * `hold` is the model declining to place this sender — see `screener-advice.ts`'s
   * `SCREEN_DISPOSITION`. It is
   * advice a surface may show and a BULK control may never act on.
   *
   * It stays three-valued now that {@link ScreenerSuggestion.destination} sits beside it, and that
   * is the point of the pair: this field is what a BULK control reads, so widening it would have
   * widened what one press of "Apply all" can do. The finer answer is carried, not acted on.
   */
  decision: "yes" | "no" | "hold";
  /**
   * The pile the model actually named, unreduced. `decision` answers "may a bulk control act, and
   * which way"; three values cannot also say WHICH of five piles — `ohmail/Receipts`,
   * `ohmail/Reads` and `ohmail/Quarantine` all reached the surface as "Screened out", so the
   * product looked as though it never suggested any of the three. `POST /screener/:id` already
   * accepts each as a `dest`, so a surface can offer the suggestion as a one-press filing. It
   * must not act WITHOUT a press — that is `decision`'s job, and `decision` still says `hold`
   * wherever the model declined.
   */
  destination: Destination;
  /**
   * The model's own hard "no", carried rather than folded into the destination.
   *
   * `ohmail/Quarantine` and "screened out" are different verdicts about a stranger — one says the
   * mail is junk, the other says the person is unwanted — and collapsing them left the Screener
   * unable to say "spam" at all.
   */
  spam: boolean;
  confidence: number;
  rationale: string;
  /**
   * WHICH FACT OHMAIL CHECKED DECIDED THIS — see `ScreenerItem.aiSuggestion.reasonCode`, the same
   * closed set for the same reason. Absent wherever the model's own answer stands, which is
   * nearly every sender; a client that ignores it behaves exactly as before.
   */
  reasonCode?: SenderReasonCode;
  /** The brand the mail claimed to be, for `impersonation` — ohmail's dictionary word, not the
   *  sender's. Absent for every other code. */
  reasonBrand?: string;
  /** How many unrelated senders carried this subject, for `campaign`. Absent otherwise. */
  reasonCount?: number;
}

/** Why a requested sender produced no answer. Failed attempts refund any new debit. */
export type ScreenerSuggestSkip =
  | "not_held"            // no mail from this sender is at the gate
  | "out_of_credits"      // the balance ran out part-way through the set
  | "over_quote"          // the run reached the number the person confirmed — see `maxCredits`
  | "spend_unavailable"   // see below — every "not now, ask again" the gate can produce
  | "model_unavailable"   // the provider failed before an answer was saved
  | "attempts_exhausted" // automatic retries are exhausted for this representative
  | "model_declined";     // the model declined this sender (a refusal, a cut-off); refunded
/**
 * `spend_unavailable` COVERS ONE MORE THING since the double-buy fix, deliberately not a new wire
 * value: another caller holds the exclusive claim on this sender's message and did not finish
 * inside this request's wait budget. The cause differs from a subscription state or a gate fault;
 * the INSTRUCTION to the client is identical and is the whole content of the value — nothing
 * owed, nothing broken, ask again. A fourth reason would add a branch to every consumer to say
 * the same sentence in a rarer case. The one thing it must never be is `out_of_credits`: the
 * account is funded, and answering a concurrency overlap with a demand for money is the error
 * that would matter.
 */
// `"withheld"` was here — a sender skipped because their mail looked like it carried a credential.
// It is GONE rather than retained-and-never-emitted, and the compile errors that removal caused at
// every consumer were the point: a value nothing can produce is a branch every reader has to keep
// reasoning about, and the UI's copy for it ("This one is never sent to AI") is a promise the
// product no longer makes on this path. See the AI-OPEN ruling on `ScreenerService.suggest`.

export interface ScreenerSuggestResult {
  /** Whether this was a price check. `true` ⇒ nothing ran, nothing moved, nothing was stored. */
  dryRun: boolean;
  /** How many distinct senders the body named, after normalisation. */
  requested: number;
  /**
   * How many of them a control would have PRICED — held, AI-eligible, and not already bought.
   * The credits actually moved can only be ≤ this, never more, which is the property that makes
   * the quote safe: a control that shows this number can promise it is a ceiling.
   */
  quoted: number;
  /**
   * What `quoted` COSTS, in credits — `quoted ×` the price the metering program states for one
   * Screener suggestion ({@link ScreenerSuggestDeps.pricing}); 0 on a host that meters nothing.
   * ABSENT when a metered host has no price: the client then offers no purchase, because a figure
   * nobody could state is not one anybody can consent to. Count and price are different numbers;
   * only the price is what a control names before it spends, which is why the client never
   * multiplies.
   */
  quotedCredits?: number;
  quoteGrant?: ScreenerQuoteGrant;
  /** New debits from this request, less the refunds confirmed before it replied. */
  charged: number;
  /**
   * Set when the spend gate stopped the run PART-WAY. Absent when everything asked for was
   * served. An empty run returns a gate error unless the worker took every stopped sender.
   */
  stopped?: "out_of_credits" | "over_quote" | "spend_unavailable";
  /** The only stopped items were left for the worker. The next approved chunk can proceed. */
  deferred?: true;
  /**
   * WHAT IS LEFT ON THE ACCOUNT AFTER THIS REQUEST — read from the ledger, never inferred. The
   * summary states what the run cost; "how much is left?" had no answer on this path, and a
   * client subtracting `charged` from a remembered figure keeps a shadow ledger: wrong after a
   * renewal, a refund, a second tab, an expiry — and wrong in the direction that claims credits
   * that are not there. Money is named by the side that moves it. OPTIONAL, and the optionality
   * is the contract: a deployment with no ledger supplies no reader, the field is ABSENT and the
   * client omits the clause — never `0` for "we do not know"; zero is a real balance with its own
   * sentence. Read AFTER the loop: the balance the run left behind.
   */
  remainingCredits?: number;
  suggestions: ScreenerSuggestion[];
  skipped: Array<{ sender: string; reason: ScreenerSuggestSkip }>;
}

/**
 * What `GET /screener` answers — a page, plus the PRICE of suggesting for it.
 *
 * The quote travels with the page so a control can say "suggest for these 40 senders —
 * 40 credits" from the response it already has: no quote endpoint, no second round trip, and
 * no client-side re-derivation of the eligibility rule that could drift from this one.
 *
 * `senders` is exactly the set the control should POST back, so the thing that was priced and
 * the thing that is bought are the same list rather than two computations that agree today.
 */
/**
 * A PAGE CAN COME BACK EMPTY WITH A CURSOR STILL SET, AND THAT MEANS "KEEP GOING". `nextCursor`
 * is anchored to the last row the QUERY consumed, never the last row RETURNED — anchoring to
 * returned rows would re-offer or skip rows the next call already passed. The returned rows are
 * the query's rows MINUS every sender with a decision in flight, so a whole page's worth decided
 * on another door leaves `items` empty with plenty of queue behind it. Stop on `nextCursor ===
 * null`, never on `items.length === 0`: a client that stops on empty shows an empty Screener to
 * somebody whose queue is not.
 */
export interface ScreenerPage extends Page<ScreenerItem> {
  suggestable: {
    /** Page senders that are held, AI-eligible, and have no stored suggestion yet. No price: the
     *  figure a person consents to is the dry run's `quotedCredits` over the set they press. */
    senders: string[];
    /**
     * How many senders one `POST /screener/suggest` will accept — `MAX_SUGGEST_SENDERS`,
     * published so the client learns the PER-REQUEST cap by READING it rather than hardcoding a
     * constant that drifts. The webapp does not batch by the page — its queue derives from the
     * `/sync` mirror — and may offer a purchase LARGER than this cap, splitting it into requests
     * of at most this many, priced and bought each on its own (`screener-suggest.ts`). Not the
     * ladder's top: the CEILING on one chunk, and the only thing keeping a chunk under the 413.
     */
    maxPerRequest: number;
    /**
     * HOW MANY SENDERS THIS SERVER RECOMMENDS PER REQUEST — the latency budget, distinct from the
     * 413 cap above; a CAPABILITY SIGNAL, not a second limit. Server and clients release
     * separately, so during a rollout (or rollback) a new client can talk to an old server that
     * bought senders SERIALLY — a chunk sized for lanes would run past the deadline there and
     * leave a partly debited purchase with no response; `maxPerRequest` cannot reveal that, both
     * versions publish 50. ABSENT ⇒ the client keeps its own conservative fallback — an old
     * server omits the field, exactly as one deployed before the field existed.
     */
    recommendedPerRequest: number;
  };
  /**
   * SENDERS THIS INSTALL HAS ALREADY DECIDED ON, WAITING FOR THE ORGANIZER. A sender with a
   * `pending` or `sent` request in `organizer_requests` is EXCLUDED from `items` the instant the
   * decision is made — the sender leaves the reader's queue immediately — and named here instead,
   * so the client renders "Decided — <holder> files it on its next pass" rather than the same
   * sender twice under two states. Visible only on the door that made the decision:
   * `organizer_requests` is per-install bookkeeping, and another install's `GET /screener` reads
   * a different database with no row — that install truthfully shows the sender as held until the
   * organizer applies.
   */
  pendingDecisions: ScreenerPendingDecision[];
  /**
   * HOW MANY SENDERS ARE WAITING, across every page — present on the FIRST page only (no cursor).
   * The same predicate as `items` with no keyset, minus the senders `pendingDecisions` names, so
   * a walk of every page yields exactly this many rows.
   */
  total?: number;
  /**
   * THE MAILBOXES THIS PAGE LEAVES OUT (`readGoneMailboxIds`: removed with the copy kept, or erased),
   * present only on a page asked with `live`: their mail makes nobody waiting, so the page's silence
   * says nothing about it. A client that reads it presents that mail itself; one that asks without
   * `live` gets a page that lists their senders as before.
   */
  gone?: string[];
}

/** One entry of {@link ScreenerPage.pendingDecisions}: declared with the wire's vocabulary. */

interface ScreenerRow {
  /**
   * WHICH MAILBOX THIS MESSAGE IS IN. The role is asked per mailbox, never per account (an
   * account may hold an organized mailbox and a read-only one at once), so anything that has to
   * know whether a decision on this message could ever be APPLIED needs the mailbox it belongs
   * to. `suggest` is the caller that does.
   */
  mailboxId: string;
  messageId: string;
  threadId: string | null;
  fromAddress: string;
  /** The display name the sender chose, when the mirror parsed one. Read by the sender check. */
  fromName: string | null;
  /** `messages.auth_verdict` — NULL until that column is wired, and NULL is permissive. */
  authVerdict: string | null;
  subject: string;
  snippet: string;
  date: Date | null;
  observedFolder: string;
  nativeLocator: NativeLocator;
  updatedAt: Date;
  /**
   * The server's current `\Seen` as the mirror last recorded it, `!unread`. A decision leaves it
   * as it is. Not surfaced to any list; the DTO does not carry it.
   */
  unread: boolean;
  /** The instant the queue sorted this row by (`heldSortKey`) — what the page's cursor carries. */
  sortAt: Date;
  /**
   * The sender's identity fact over every held message (mail 0148), the brand the newest marked
   * one names; `null` when none is marked. A representative the ingest never checked is computed
   * on the page instead (`claimedIdentity`, through the sender check).
   */
  markedBrand: string | null;
  /** The page may still display a held claim for a sender whose address was already decided. */
  decided: boolean;
  /** A held letter of the sender waits for want of confirmation (`unconfirmed_hold`, mail 0176). */
  held: boolean;
}

/**
 * The columns a `ScreenerRow` is built from — named ONCE. ONE query produces this row:
 * `heldSenderReps`, the representative-per-sender window that `list` pages and `suggest` narrows
 * to the senders a person named. It and `toScreenerRow` are why nothing can drift about what a
 * held row IS. (`decide` reads one row by id through `@trafficflow/db#heldRowById`.) `no_ai` and `sensitivity_category` used to be selected to compute an `aiEligible` flag;
 * both are gone under AI-OPEN, and the field was deleted rather than left unread: an unread
 * eligibility boolean is an invitation to gate on it again — `screener-ai-open.test.ts` plants
 * the old gate and watches it go red. The COLUMNS stay in the database and still drive stored
 * redaction; this is about what the suggestion path reads.
 */
const HELD_COLUMNS = {
  messageId: messages.id, threadId: messages.threadId, fromAddress: messages.fromAddress,
  // THE TWO THE SENDER CHECK READS. `from_name` is the identity the sender asserted and
  // `auth_verdict` the one fact on the row nobody outside could write; both are read by
  // `sender-check.ts` so the reason this page RENDERS is derived from the same inputs the
  // worker's pass capped the stored row with. Selecting fewer here would show a capped
  // suggestion with no sentence under it.
  fromName: messages.fromName, authVerdict: messages.authVerdict,
  subject: messages.subject, snippet: messages.snippet, date: messages.date,
  nativeLocator: messages.nativeLocator, observedFolder: folderState.observedFolder,
  updatedAt: messages.updatedAt, unread: messages.unread, mailboxId: messages.mailboxId,
} as const;

function toScreenerRow(r: {
  messageId: string; threadId: string | null; fromAddress: string; subject: string;
  snippet: string; date: Date | null; nativeLocator: unknown; observedFolder: string;
  updatedAt: Date; unread: boolean; mailboxId: string;
  fromName?: string | null; authVerdict?: string | null; sortKey: Date;
  senderMarked?: number | boolean | null; senderMarkedBrand?: string | null; senderHeld?: number | boolean | null;
  decided?: boolean | number;
}): ScreenerRow {
  const marked = r.senderMarked === true || Number(r.senderMarked ?? 0) === 1;
  return {
    sortAt: r.sortKey,
    markedBrand: marked ? r.senderMarkedBrand ?? null : null,
    decided: r.decided === true || r.decided === 1,
    held: r.senderHeld === true || Number(r.senderHeld ?? 0) === 1,
    mailboxId: r.mailboxId,
    messageId: r.messageId,
    threadId: r.threadId ?? null,
    fromAddress: r.fromAddress,
    fromName: r.fromName ?? null,
    authVerdict: r.authVerdict ?? null,
    subject: r.subject,
    snippet: r.snippet,
    date: r.date,
    observedFolder: r.observedFolder,
    nativeLocator: (r.nativeLocator as NativeLocator | null) ?? { folder: r.observedFolder, ref: "0:0" },
    updatedAt: r.updatedAt,
    unread: r.unread,
  };
}

const asTx = (ctx: ServiceContext): Tx => bridgeTx(ctx.db);

function pairRule(match: string) {
  const key = { kind: "share", match, subjectContains: null, bodyContains: null };
  return { op: "create" as const, key, destination: "INBOX", enabled: true, applyRetro: false };
}

async function requestPair(tx: Tx, ctx: ServiceContext, plan: AccountFanOut, match: string) {
  const payload = ruleCreatePayload({ ...pairRule(match), destination: "inbox" });
  for (const target of plan.requestTo) {
    await writeReaderRequest(tx, ctx, {
      mailboxId: target.mailboxId, kind: "rule.create", holder: target.holder, decidedAt: ctx.now(), payload,
    });
  }
}

/**
 * The `(sortAt, messageId)` keyset for the Screener's `sort key desc, messageId desc` order — the
 * encoding `MessageService` uses. The tuple, not the id alone: senders share instants (an ESP
 * sends a batch in one second), so an instant-only cursor would skip every sender after the first.
 * `sortAt` is the key the page sorted by, read back from the query, so an undated message pages
 * at its arrival exactly where the ORDER BY put it.
 */
function encodeScreenerCursor(r: { sortAt: Date; messageId: string }): string {
  return encodeListCursor(`${r.sortAt.getTime()}:${r.messageId}`);
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The cursor tuple, VALIDATED — because the comparison now happens in Postgres.
 *
 * While the keyset was applied in JavaScript a corrupt cursor was harmless: a non-numeric time
 * compared false and an arbitrary string compared as a string. The predicate now binds
 * `::timestamptz` and `::uuid` parameters, where the same garbage is a database error and
 * therefore a 500 on a request the caller malformed. It is a 400 instead, decided here, in the
 * one place the cursor is read.
 */
function decodeScreenerCursor(cursor: string): { time: number; messageId: string } {
  // The shape checks this used to make itself now live in `decodeKeysetCursor`, which every
  // (date, id) family shares — including the epoch RANGE, which none of them checked.
  const { millis, id } = decodeKeysetCursor(cursor);
  return { time: millis, messageId: id };
}

/**
 * The READ half of the Screener — the queue and the decision, NOTHING that spends. `list` used to
 * call the model per held sender per page: a read that charged, cost scaling with scrolling,
 * first-contact subjects shipped to a third party by LOOKING. Generation is now a purchase
 * (`suggest`); this class returns what is stored — `ScreenerDeps` has no classifier and no gate
 * factory, so a model call or debit does not compile here. The queue is DERIVED: every message
 * whose desired folder is `ohmail/Screener`, one entry per distinct sender. `decide` re-routes
 * ALL the sender's held mail and creates a `provenance:'promoted'` rule; yes marks the sender
 * known, no arms auto-unsubscribe. The IMAP move runs outside the tx.
 */
export class ScreenerReadService {
  private readonly learning: LearningService;
  constructor(protected readonly deps: ScreenerDeps) {
    this.learning = deps.learning ?? new LearningService();
  }

  /**
   * The queue, and the price of suggesting for it. **Reads only.**
   *
   * The mutation that would have reintroduced the read-path model call is `await something.classify(...)` in this
   * method or in {@link toItem} below it. It does not typecheck: the only bag either of them
   * can see is {@link ScreenerDeps}.
   */
  async list(ctx: ServiceContext, opts: { cursor?: string; limit?: number; live?: boolean } = {}): Promise<ScreenerPage> {
    const limit = clampLimit(opts.limit);
    const after = opts.cursor ? decodeScreenerCursor(opts.cursor) : null;
    // ONE bounded query: the representative per sender, the order, the keyset and the LIMIT are
    // all decided by Postgres. See {@link heldSenderPage} for why none of it is done here.
    /* ── THE ACCOUNT'S POSTURE AND ITS CUTLINE, ON ONE READ, BEFORE THE QUEUE QUERY ──────────
     *
     * This read used to sit BELOW the queue query, because nothing in the query needed it. The
     * cutline does: a sender the cutline has retired is not a row of this page. Read once here so
     * the queue and `GET /consent`'s count cannot be measured from different fetches — the rule
     * `screeningBaselineAt`'s own comment states about the two halves of the cutoff, applied to
     * the two surfaces that show the same number.
     */
    const preference = await getScreeningPreference(ctx);
    // EACH MAILBOX BY ITS ORGANIZER'S WINDOW (RULING-026): the one resolver `GET /consent` reads too.
    const cutline = cutlinesOf(await effectiveScreeningWindows(ctx), ctx.now());
    // A removed mailbox's mail asks nothing, but only a client that says so presents it itself.
    const gone = opts.live === true ? await readGoneMailboxIds(asTx(ctx), ctx.accountId) : [];
    // The whole queue's size, stated where the keyset starts, from the same statement; an onward page states none.
    const { rows: windowed, total } = await this.heldSenderPage(ctx, { after, limit: limit + 1, cutline, withTotal: after === null, gone });
    const unfiltered = windowed.slice(0, limit);

    // ── A SENDER THIS INSTALL HAS ALREADY DECIDED ON LEAVES THE QUEUE (0.14.1) ────
    //
    // ONE extra query for the whole page, on `list`'s own established rule beside it. Small by
    // construction: `organizer_requests` holds at most a handful of in-flight decisions per
    // account, drained within a cycle or two of being written. A `scope:"domain"` decision
    // excludes every held sender AT that domain, not only the one address the decision named —
    // the same "the whole bag follows the scope" rule `decide` itself enforces.
    const outstanding = await listOutstandingForAccount(asTx(ctx), ctx.accountId, ctx.now());
    // ── A REFUSAL DOES NOT EXCLUDE, AND THAT IS THE WHOLE DIFFERENCE ────────────────────────
    //
    // `pending` and `sent` mean "the person has answered for this sender and we are carrying it
    // out", so the sender leaves the queue. `refused` means the organizer said NO — the decision
    // did not happen, so the sender must come BACK and be answerable again. Excluding it would
    // hide a sender the person still has to deal with, which is the same class of lie as
    // reporting a refusal as applied.
    const stillWaiting = outstanding.filter((o) => o.state !== "refused");
    const outstandingSenders = new Set(stillWaiting.filter((o) => o.scope === "sender").map((o) => o.match));
    const outstandingDomains = new Set(stillWaiting.filter((o) => o.scope === "domain").map((o) => o.match));
    const isDecided = (address: string): boolean => {
      const lower = address.toLowerCase();
      return outstandingSenders.has(lower) || outstandingDomains.has(domainOf(lower));
    };
    const pageRows = unfiltered.filter((r) => !isDecided(r.fromAddress));
    /**
     * ONE ENTRY PER SUBJECT (0.20): an account-wide decision queues one request PER MAILBOX, and
     * mapping rows 1:1 rendered the same sender N times — the exact double this field's contract
     * forbids. While ANY of a subject's requests is still in flight the decision IS in flight
     * (`pending` until every one has travelled, then `sent`), and a refusal is shown only once no
     * sibling is carrying the decision — beside an excluded sender it would read as a
     * contradiction; when the last one refuses, the sender is back and the reason shows.
     */
    const bySubject = new Map<string, typeof outstanding>();
    for (const o of outstanding) {
      const key = `${o.scope}:${o.match}`;
      const bag = bySubject.get(key);
      if (bag) bag.push(o); else bySubject.set(key, [o]);
    }
    const pendingDecisions: ScreenerPendingDecision[] = [...bySubject.values()].map((bag) => {
      const inFlight = bag.filter((o) => o.state !== "refused");
      const rows = inFlight.length > 0 ? inFlight : bag;
      const o = rows.reduce((a, b) => (a.decidedAt <= b.decidedAt ? a : b));
      const state = inFlight.length === 0 ? "refused"
        : inFlight.every((r) => r.state === "sent") ? "sent" : "pending";
      return {
        subject: o.match, scope: o.scope, decidedAt: o.decidedAt.toISOString(),
        // KEPT, and kept meaning exactly what it always meant, so a client written against the
        // 0.14.1 shape does not change behaviour: "this install has handed the decision over".
        sent: state === "sent",
        state,
        refusedReason: state === "refused" ? o.refusedReason : null,
      };
    });

    // The account's posture, resolved the same way the worker and the API read it — NULL/absent ⇒
    // {@link resolveOhboxPolicy}'s lenient default. It changes only how a STORED verdict reads as
    // Yes/No ({@link screenedOut}), never what was bought: a sender the model filed under Reads is
    // "yes" while the posture is lenient and "no" once it is `people_only`, with no re-purchase.
    const posture = resolveOhboxPolicy(preference.ohboxPolicy);

    // ONE extra query for the whole page, none for an empty one. BY SENDER, NOT BY
    // REPRESENTATIVE: the row on screen is a SENDER and the advice bought is about that sender,
    // so the page asks "does this account hold advice about them" — whichever message the verdict
    // was generated from. Asking about the representative alone (the sender's NEWEST held
    // message) meant one more message from them hid paid-for advice: no chip, no "Apply all", and
    // the automatic on-open batch — whose buy list is "senders with no answer" — bought them
    // again. One sender, re-sending, priced once per Screener open. The verdict may come from
    // mail older than the row on screen; a person who wants the newer mail read has the re-ask
    // ladder, priced per message.
    const stored = await this.senderSuggestions(
      ctx, pageRows, posture,
    );

    // WHO THESE SENDERS REALLY ARE, over the page the person is reading — see
    // Recheck the letter the advice used, even when a newer message represents the sender.
    const advisedRows = pageRows.flatMap(row => {
      const letter = stored.get(row.fromAddress.toLowerCase())?.letter;
      return letter ? [{ ...letter, markedBrand: row.markedBrand }] : [];
    });
    const evidenceRows = [...pageRows, ...advisedRows];
    const advisedIds = pageRows.flatMap(row => {
      const advice = stored.get(row.fromAddress.toLowerCase());
      return advice && !advice.failed ? [advice.letter?.messageId ?? row.messageId] : [];
    });
    // The same Sent history the purchase read, so stored advice is rechecked on the inputs it was bought on.
    const evidence = await readScreeningEvidence(asTx(ctx), ctx.accountId, advisedIds, { includeWriting: true });
    const checked = senderSignalsByMessage(evidenceRows, await conversationsOf(asTx(ctx), ctx.accountId, evidenceRows), evidence);
    const lists = await markCorrespondents(asTx(ctx), ctx.accountId, evidenceRows, checked);
    const alone = await claimsAloneAmong(ctx, pageRows, checked, lists);
    const shares = await shareNotices(ctx, pageRows, true);
    const items = pageRows.map((r) => {
      const signals = checked.get(r.messageId);
      const sender = r.fromAddress.trim().toLowerCase();
      const fact = checkedOfSender(r, signals, lists.has(sender), alone.has(sender));
      const suggestion = stored.get(sender);
      const advice = !r.decided || suggestion?.review ? suggestion ?? null : null;
      const adviceSignals = advice?.letter ? checked.get(advice.letter.messageId) : signals;
      const item = toItem(r, withSenderCheck(advice, adviceSignals, posture), fact);
      const share = shares.get(r.messageId);
      return share ? { ...item, share } : item;
    });

    // The quote. A sender is priced when not already paid for (`!stored`) — the WHOLE rule; the
    // fact is in hand, so this costs no query. It used to also require `r.aiEligible`, and the
    // halves had to agree with `suggest`'s own loop or the page priced a set the purchase would
    // not buy; they still agree, by both having one clause. Under AI-OPEN every held sender is
    // suggestable, so a quote that subtracted credential-bearing ones would under-price a
    // purchase that then charged for them. A SENDER WHOSE STORED VERDICT BELONGS TO AN OLDER
    // REPRESENTATIVE IS NO LONGER PRICED HERE: this field is what an UNPRESSED batch reads as its
    // buy list, so pricing them made a re-sending stranger a recurring charge — they appear in
    // the re-ask ladder instead, where the price is seen before it is spent.
    const suggestable = pageRows
      .filter((r) => {
        const advice = stored.get(r.fromAddress.toLowerCase());
        return !r.decided && (!advice || advice.failed);
      })
      .map((r) => r.fromAddress.toLowerCase());

    // The CURSOR is anchored to the last row the QUERY consumed (`unfiltered`), never to the
    // last row this page actually RETURNS (`pageRows`, which can be shorter once a decided
    // sender is filtered out) — anchoring it to `pageRows` would re-offer or skip rows the next
    // call already passed, exactly the failure the keyset exists to avoid.
    const last = unfiltered[unfiltered.length - 1];
    const nextCursor = windowed.length > limit && last ? encodeScreenerCursor(last) : null;
    return {
      items,
      nextCursor,
      suggestable: {
        senders: suggestable,
        maxPerRequest: MAX_SUGGEST_SENDERS,
        recommendedPerRequest: SUGGEST_RECOMMENDED_PER_REQUEST,
      },
      pendingDecisions,
      ...(total !== undefined ? { total } : {}),
      ...(opts.live === true ? { gone } : {}),
    };
  }

  /**
   * HOW MANY SENDERS WAIT WITH MAIL IN THIS MAILBOX — the first-run decide step's count (R20-03).
   * The queue's own statement narrowed to held mail in the mailbox: the first page's `total`, so
   * activity in any mailbox, decided and own excluded, in-flight decisions subtracted. A sender
   * held in two mailboxes counts in each. 404 for a mailbox not the caller's or removed.
   */
  async waitingCount(ctx: ServiceContext, mailboxId: string): Promise<{ senders: number }> {
    const [mb] = await bridgeTx(ctx.db).select({ status: mailboxes.status }).from(mailboxes)
      .where(and(eq(mailboxes.id, mailboxId), eq(mailboxes.accountId, ctx.accountId))).limit(1);
    if (!mb || mb.status === "disabled") throw new ServiceError("not_found", 404, "mailbox not found");
    const cutline = cutlinesOf(await effectiveScreeningWindows(ctx), ctx.now());
    const gone = await readGoneMailboxIds(asTx(ctx), ctx.accountId);
    const held = this.heldSenderKeys(ctx, mailboxId, cutline, gone);
    const { d, reps, sets } = held;
    const withSets = await this.waitingSets(ctx, held, sets, gone);
    // scoped-by: the representatives come from heldWindow, which filters by account and mailbox.
    const counts = ctx.db.select({ total: sql`count(*)` }).from(reps).where(and(
      ...this.waitingFilters(ctx, held, cutline, gone, sets !== undefined),
      sql`not ${this.decisionInFlightSql(ctx, d, sql`lower(${reps.fromAddress})`)}`,
    ));
    const [[total = 0] = []] = await this.readWaiting(ctx, sets, (db) => d.exec(db, sql`${withSets} ${counts.getSQL()}`));
    return { senders: Number(total) };
  }

  /**
   * ══════════════════════════════════════════════════════════════════════════════════════════
   *  VALIDATE — pure input-format checks, shared by the organizer's direct write and the
   *  reader's request. 0.14.1: extracted so the SAME function refuses a malformed
   *  decision whichever door it arrives through, rather than one door's checks drifting from
   *  the other's.
   * ══════════════════════════════════════════════════════════════════════════════════════════
   */
  private screenerRequestPayload(v: {
    scope: "sender" | "domain"; address: string; domain: string; decision: "yes" | "no";
    appliedFolder: Destination; applyRetro: boolean; target: AppliedScreenerRow; confirmedIds?: string[]; unsubscribeIds?: string[]; shownSuggestionId?: string;
  }) {
    const { scope, address, domain, decision, appliedFolder, applyRetro, confirmedIds } = v;
    return {
      scope: confirmedIds ? (scope === "sender" ? "confirmed_sender" : "confirmed_domain") : scope,
      address, appliedFolder, decision, match: scope === "sender" ? address : domain, applyRetro,
      learningMessage: screenerMessageRef(v.target.dedupKey),
      ...(v.shownSuggestionId ? { shownSuggestionId: v.shownSuggestionId } : {}),
      ...(confirmedIds ? { confirmedIds } : {}),
    };
  }

  private async validateScreenerDecision(ctx: ServiceContext, id: string, b: ScreenBody): Promise<{
    scope: "sender" | "domain"; decision: "yes" | "no"; dest: Destination | undefined;
    target: AppliedScreenerRow; shareOnly: boolean; pair?: string; address: string; domain: string; appliedFolder: Destination;
    applyRetro: boolean; confirmedIds?: string[]; unsubscribeIds?: string[]; shownSuggestionId?: string;
  }> {
    // ── THE ROUTE HANDS THIS BODY OVER UNVALIDATED ──────────────────────────────────────────
    //
    // `routes/screener.ts` does `readBody<ScreenBody>(req)`, which is a CAST and not a check, so
    // `scope` arrives as whatever JSON was posted. Earlier an unknown string fell through
    // `scope === "domain" ? … : …` and quietly produced a SENDER rule — wrong, but narrow. Now
    // that the same word also decides how much mail moves and how many strangers get an
    // unsubscribe request, a typo silently selecting a branch is no longer survivable. Named
    // here rather than in the route because this is the only reader of the field.
    const parsed = parseDecisionScope(b.scope ?? "sender", b.confirmedIds, b.unsubscribeIds);
    if (!parsed) {
      throw new ServiceError("validation_failed", 400, "scope must be sender or domain with a valid confirmed message set when required");
    }
    if (parsed.confirmedIds && !parsed.confirmedIds.includes(id)) {
      throw new ServiceError("validation_failed", 400, "the confirmed set must contain the screener item");
    }
    const { confirmedIds } = parsed;
    // ── `decision` IS CHECKED NOW, AND IT WAS NOT ───────────────────────────────────────────
    //
    // This used to be a bare `b.decision === "yes" ? … : …`, so EVERY other value — `"Yes"`, a
    // number, a missing field — fell through to the reject branch. That is the wider action
    // selected by absent evidence, and here the wider action files a stranger's mail to
    // `ohmail/Screened` AND hands their messages to auto-unsubscribe, which sends real requests
    // to a third party. Same reasoning as `scope` above; it is checked here for the same reason.
    const decision = b.decision;
    if (decision !== "yes" && decision !== "no") {
      throw new ServiceError("validation_failed", 400, "decision must be 'yes' or 'no'");
    }
    // AND SO IS `dest`, TWICE, IN THIS ORDER — two refusals, two mistakes. A folder outside
    // `DECIDABLE_FOLDERS` is a client naming a place a decision may not file to — an invented
    // string, or `ohmail/Screener`, which would promote a rule holding the sender at the gate for
    // ever. A DECIDABLE folder on the wrong side of the gate (`{decision:"yes",
    // dest:"ohmail/Quarantine"}`) is the second: coercing either way files mail under a consent
    // the user did not give, and which half to trust is a coin toss. MEMBERSHIP FIRST:
    // `effectForDestination("ohmail/Screener")` is `"deny"`, so the agreement check alone accepts
    // it for any `no`.
    // The past-mail answer — checked, never coerced, on `decision`'s reasoning one paragraph up:
    // this decides whether a whole backlog is re-filed, and `"false"` is truthy.
    if (b.applyRetro !== undefined && typeof b.applyRetro !== "boolean") {
      throw new ServiceError("validation_failed", 400, "applyRetro must be a boolean");
    }
    const applyRetro = confirmedIds === undefined && (b.applyRetro ?? true);
    // A pre-0.22 client's decision still names the News pile `ohmail/Reads` — the same pile.
    const destRaw = typeof b.dest === "string" ? canonicalDestination(b.dest) : b.dest;
    if (destRaw !== undefined) {
      if (typeof destRaw !== "string" || !DECIDABLE_FOLDERS.has(destRaw)) {
        throw new ServiceError(
          "validation_failed", 400,
          `dest must be one of ${[...DECIDABLE_FOLDERS].join(", ")}`,
        );
      }
      // `effectForDestination` and not a second hand-written table: it is exhaustive over
      // `Destination`, so a seventh folder is a compile error there until somebody decides
      // which side of the consent gate it is on.
      const admits = effectForDestination(destRaw as Destination) === "allow";
      if (admits !== (decision === "yes")) {
        throw new ServiceError(
          "validation_failed", 400,
          `dest '${destRaw}' does not belong to decision '${decision}'`,
        );
      }
    }
    // Validated as a member of the canonical set above, or absent.
    const dest = destRaw as Destination | undefined;
    // ONE INDEXED READ, NOT THE WHOLE QUEUE. This used to be `heldRows(ctx)` — every held
    // message, thousands of rows each carrying `subject` and `snippet`, pulled into a serverless
    // function before the decision did any work; a delay scaling with the backlog is
    // unpredictable by construction, and an action landing at an unpredictable time is
    // indistinguishable from one that failed. The lookup stays HELD-ONLY, so the 404 still means
    // "not in the Screener" — deciding on mail not at the gate would promote a rule for a sender
    // nobody was asked about. `@trafficflow/db#heldRowById`, the ONE implementation the drain
    // also reads through, and the one that carries `mailboxId`, which the role branch needs.
    const target = await heldRowById(asTx(ctx), ctx.accountId, id);
    if (!target) throw new ServiceError("not_found", 404, "screener item not found");

    const relay = isRelayShare(target.fromAddress, target.fromName, target.subject, target.snippet);
    const scope = relay ? "sender" : parsed.scope;
    const address = target.fromAddress.toLowerCase();
    const domain = domainOf(address);
    // ONE expression, read by the promoted rule, by every `folder_state` upsert and by the
    // learning signal, so the three cannot disagree about where a decision filed mail. `dest`
    // when the client named one; otherwise the two-folder default that was the whole of this
    // line before.
    const appliedFolder: Destination = dest ?? (decision === "yes" ? YES_FOLDER : NO_FOLDER);

    // ── A DOMAIN DECISION NEEDS A DOMAIN ────────────────────────────────────────────────────
    //
    // `domainOf` answers `""` for an address with no `@`, and an empty `match` on a
    // `kind: 'domain'` row is not an inert rule — every reader compares it against
    // `split_part(lower(from_address), '@', 2)`, which is ALSO `''` for any other malformed
    // address, so one such rule would silently rule on all of them. Refused rather than
    // narrowed to `sender`: falling back would file mail under a decision the user did not
    // make, and this is the branch where absent evidence must not select the wider action.
    if (scope === "domain" && domain === "") {
      throw new ServiceError(
        "unprocessable", 422,
        "this sender has no domain to rule on — decide on the address instead",
      );
    }

    // Not a decision about the account itself: refused as `POST /rules` refuses it.
    if (scope === "sender") await refuseOwnAddressRule(asTx(ctx), ctx.accountId, { kind: "sender", match: address });
    // Never everyone at a shared provider: a domain yes there would admit nobody, so it is refused.
    if (scope === "domain" && sharedProviderAllowRefusal({ kind: "domain", match: domain, destination: appliedFolder }) !== null) {
      throw new ServiceError("shared_provider_domain", 422, SHARED_PROVIDER_REFUSAL_SENTENCE);
    }

    const shownSuggestionId = typeof b.shownSuggestionId === "string" && UUID_RE.test(b.shownSuggestionId)
      ? b.shownSuggestionId : null;
    let pair: string | undefined;
    if (b.alwaysFrom !== undefined) {
      const notice = relay ? (await shareNotices(ctx, [target])).get(id) : undefined;
      if (!notice?.address || b.alwaysFrom !== notice.address || decision !== "yes" ||
          appliedFolder !== YES_FOLDER || parsed.scope !== "sender" || confirmedIds) {
        throw new ServiceError("validation_failed", 400, "This letter cannot create that sharing rule.");
      }
      pair = sharePairMatch(notice.service, notice.address);
    }
    return { ...parsed, scope, decision, dest, target, address, domain, appliedFolder, pair, applyRetro: !relay && applyRetro,
      shareOnly: relay,
      ...(shownSuggestionId ? { shownSuggestionId } : {}) };
  }

  /**
   * DECIDE — a decision is about the SENDER and applies ACCOUNT-WIDE (owner ruling, 0.20). The
   * roles are still asked PER MAILBOX, but the branch is the account's: `planAccountFanOut` splits
   * every live mailbox into organized-here / request-a-holder, and the write path runs whenever
   * ANYTHING is organized here — the representative message's own mailbox no longer decides,
   * because on a mixed account it is whichever mailbox got the sender's newest mail. Where this
   * install may not write, the decision travels the request road (`organizer_requests` →
   * `ohmail/_meta` → the holder's drain) and the response names both halves per mailbox.
   */
  async decide(
    ctx: ServiceContext, id: string, b: ScreenBody,
    opts: { idempotency?: ScreenIdempotency | null } = {},
  ): Promise<ScreenDecisionResult | ScreenRequestResult> {
    return (await this.decideAnswered(ctx, id, b, opts)).result;
  }

  /**
   * {@link decide}, with the seq its writes ended at: the route answers it as `X-Sync-Seq`, so the
   * live 200 and its idempotent replay (which re-emits the stored seq) carry the same header.
   * `null` for a queued decision, which writes no `change_log` row.
   */
  async decideAnswered(
    ctx: ServiceContext, id: string, b: ScreenBody,
    opts: { idempotency?: ScreenIdempotency | null } = {},
  ): Promise<{ result: ScreenDecisionResult | ScreenRequestResult; seq: number | null }> {
    const v = await this.validateScreenerDecision(ctx, id, b);

    /* THE CAPABILITY THIS DOOR NEEDS, NAMED (mail 0094). A Screener decision is `screener.decide`,
       whose capability is `requests` — the spelling every organizer in the field already
       advertises, so nothing about this door's answer moves. It is passed through
       `capabilityForKind` rather than written as the constant so that the door and the record it
       writes can never disagree about which capability that kind requires. */
    const eligibility = await readRequestEligibility(
      asTx(ctx), ctx.accountId, v.target.mailboxId, capabilityForKind("screener.decide"),
    );
    if (!eligibility) throw new MailboxNotFoundError(v.target.mailboxId);
    // A TOMBSTONE IS NOT A READER. A removed mailbox keeps whatever `organizer_role` it had, so
    // it reads `capable: false` and would fall to the reader branch — which refuses with "another
    // install is organizing this mailbox", names whoever held it before the removal, and offers a
    // takeover of something that no longer exists. Every clause of that is false. Not-found is
    // what the row actually says.
    if (eligibility.status === "disabled") throw new MailboxNotFoundError(v.target.mailboxId);

    /**
     * THE ACCOUNT'S ROLES DECIDE THIS BRANCH — `capable` of the target MUST NOT APPEAR HERE.
     * `capable` answers a READER's question about the install HOLDING its mailbox; it says
     * nothing about whether THIS install may write to a mailbox it organizes, and reading it that
     * way puts a header an ATTACKER can write in front of the organizer's own press. The plan is
     * a PLAIN read, right for choosing a branch; every write below re-reads the role it needs
     * under a `FOR SHARE` lock (`applyScreenerDecision`, per mailbox). `planAccountFanOut` throws
     * `OrganizedElsewhereError` itself when nothing anywhere could take this decision.
     */
    /* A TAKEOVER THIS INSTALL WAS ASKED FOR COUNTS AS ORGANIZING HERE: the decision is a rule the
       moment it is made, and a request to the holder the claim displaces would never be applied. */
    const fanOut = await planAccountFanOut(
      asTx(ctx), ctx.accountId, v.pair ? "rule.create" : "screener.decide",
      { admitTakeover: true, ...(v.pair ? { ruleKind: "share" } : {}) },
    );
    if (fanOut.organized.length > 0 || fanOut.awaiting.length > 0) {
      return this.applyAsOrganizer(ctx, id, v, fanOut, opts);
    }
    return { result: await this.requestAsReader(ctx, id, v, eligibility, fanOut, opts), seq: null };
  }

  /**
   * THE ORGANIZER'S DIRECT WRITE — `decide`'s pre-0.14.1 transaction, its core moved to
   * `@trafficflow/db#applyScreenerDecision` (contacts, the screening baseline, the promoted
   * rule, the held-bag re-route guarded on `desired_folder = 'ohmail/Screener'`,
   * the learning signal) so the organizer's own door and its request drain
   * are ONE implementation. Everything that stays HERE is either HTTP-specific (the idempotency
   * claim-and-replay) or needs a dependency the drain does not have (the injected IMAP adapter,
   * the unsubscribe courtesy).
   */
  private async applyAsOrganizer(
    ctx: ServiceContext, id: string,
    v: {
      scope: "sender" | "domain"; decision: "yes" | "no"; address: string; domain: string;
      appliedFolder: Destination; target: AppliedScreenerRow; shareOnly: boolean; pair?: string; applyRetro: boolean; confirmedIds?: string[]; unsubscribeIds?: string[]; shownSuggestionId?: string;
    },
    fanOut: AccountFanOut,
    opts: { idempotency?: ScreenIdempotency | null },
  ): Promise<{ result: ScreenDecisionResult; seq: number | null }> {
    const { scope, decision, address, domain, appliedFolder, target, applyRetro, confirmedIds, unsubscribeIds } = v;
    let rerouted: AppliedScreenerRow[] = [];
    let filed: string[] = [];
    // `null` when the decision wrote no change: the key already held it and nothing moved.
    let lastSeq: bigint | null = null;
    // A screen-out of a list's claims filed them alone: no rule, so no address decision (`applyScreenerDecision`).
    let claimsOnly = false;

    const result = await asTx(ctx).transaction(async (tx) => {
      // THE ERASURE FENCE FIRST — `applyScreenerDecision` takes `accounts FOR SHARE` first and
      // `deleteAccount` takes the same row first: this transaction must reach `accounts` before
      // `mailboxes` or the orders cross and deadlock. The single-mailbox role assert that stood
      // here moved INTO `applyScreenerDecision`, which now locks every held mailbox's role
      // `FOR SHARE` and writes only where it reads `organizer` — the same demotion interleaving
      // `assertOrganizerRole`'s header records, closed per mailbox instead of once.
      const erasedAt = await readAccountErasedAt(tx, dialect(ctx.db), ctx.accountId);
      if (erasedAt != null) {
        throw new ServiceError("account_erased", 410,
          "this account has been deleted; its settings cannot be changed");
      }

      let applied;
      try {
        applied = await applyScreenerDecision(carryDialect(ctx.db, tx) as typeof tx, {
          accountId: ctx.accountId, scope, address, appliedFolder, decision,
          triggeringActionId: `screener:${id}`, now: ctx.now(), applyRetro,
          learning: { messageId: id, ...(v.shownSuggestionId ? { shownSuggestionId: v.shownSuggestionId } : {}),
            ...(ctx.pressFloor === undefined || ctx.pressFloor === null ? {} : { pressedAt: ctx.pressFloor }) },
          ...(v.shareOnly ? { onlyMessageId: id } : {}),
          isRelayShare,
          ...(confirmedIds ? { within: confirmedScreenerRows(confirmedIds) } : {}),
          // A press: the decision is the person's, so a `no` licenses the unsubscribe pass, and it
          // converges the sender's existing rule rather than adding one beside it.
          decidedBy: "person", overExisting: "converge",
          // An unchecked row it would move is checked first, so another address's claim stays.
          checkUnchecked: checkUncheckedById,
        });
      } catch (err) {
        // `applyScreenerDecision` fences the account itself, first — see its own header. Its
        // `AccountErasedError` is a db-layer type; the HTTP contract here has always been this
        // exact `ServiceError`, so it is translated rather than let escape as an unrecognised 500.
        if (err instanceof AccountErasedError) {
          throw new ServiceError("account_erased", 410,
            "this account has been deleted; its settings cannot be changed");
        }
        throw err;
      }
      rerouted = applied.rerouted;
      filed = [...new Set(applied.rerouted.map((m) => m.mailboxId))];
      lastSeq = applied.lastSeq;
      claimsOnly = applied.claimsOnly !== undefined;

      /**
       * THE REQUEST HALF, IN THE SAME TRANSACTION (0.20): the decision travels to every capable
       * holder — mailboxes with held mail AND mailboxes with none, because the promoted rule is
       * account-wide and a holder that never hears of it screens this sender again tomorrow. The
       * plan's `requestTo` is a plain read, so a mailbox the plan called ours that the apply's
       * lock read as somebody's (demoted mid-flight) is re-asked here rather than silently
       * covered by nobody. The drain NEVER queues (see `applyScreenerDecision`'s result doc);
       * only this door does, which bounds the mesh at one hop.
       */
      const payload = this.screenerRequestPayload(v);
      const awaiting: string[] = [];
      const requested: ScreenRequestedMailbox[] = [];
      if (applied.claimsOnly) {
        /* CLAIMS FILED ALONE TRAVEL LETTER BY LETTER: an address decision would reach a holder whose
           own store holds no claim, and screen out the list's whole mail there. */
        requested.push(...await this.requestClaimMoves(tx, ctx, id, applied.claimsOnly.elsewhere, appliedFolder));
      } else {
        const holders = new Map<string, OrganizedBy>(
          fanOut.requestTo.map((t: FanOutTarget) => [t.mailboxId, t.holder]),
        );
        for (const h of applied.heldElsewhere) {
          if (holders.has(h.mailboxId)) continue;
          const e = await readRequestEligibility(
            tx, ctx.accountId, h.mailboxId, capabilityForKind("screener.decide"),
          );
          /* Read under the role lock `applyScreenerDecision` took on this row, so the gate cannot
             spend the stamp before this commits: the bag waits here for the pass after the claim. */
          if (e?.takeoverPending) { awaiting.push(h.mailboxId); continue; }
          if (decisionCanBeApplied(e) && e!.role !== "organizer") holders.set(h.mailboxId, e!.by);
        }
        for (const [mailboxId, holder] of holders) {
          const r = await writeReaderRequest(tx, ctx, {
            mailboxId, kind: "screener.decide", payload, holder, decidedAt: ctx.now(),
          });
          requested.push({ mailboxId, requestId: r.requestId, holder });
        }
      }

      // NOTHING FILED AND NOTHING QUEUED while the sender's mail is held elsewhere: every
      // organized mailbox was demoted between the plan and the locks and no holder can take a
      // request. The old single-mailbox refusal, kept — the throw rolls the promoted rule back,
      // so a 409 never leaves dead configuration behind.
      if (filed.length === 0 && requested.length === 0 && awaiting.length === 0
        && applied.heldElsewhere.length > 0) {
        throw await refusalAt(tx, ctx.accountId, applied.heldElsewhere[0]!.mailboxId, claimsOnly ? "message.move" : "screener.decide");
      }

      // Read INSIDE the tx, so the stored replay and the live answer carry the rows as written.
      // A press converges, never skips: the id is the one rule under the sender's key afterwards,
      // or none where a screen-out on a list address filed its claims alone.
      let ruleId = applied.createdRuleId;
      if (v.pair) {
        if (!rerouted.length && !requested.length) throw new ServiceError("not_found", 404, "screener item not found");
        // The press holds the account and its rule lock through the letter move and this write.
        const saved = await reconcileRuleCreate(tx, {
          accountId: ctx.accountId, create: pairRule(v.pair), now: ctx.now(),
        });
        await requestPair(tx, ctx, fanOut, v.pair);
        ruleId = saved.ruleId;
        lastSeq = saved.lastSeq ?? lastSeq;
      }
      const written = await materializeRules(
        bridgeDb(tx), ctx.accountId, [...(ruleId === null ? [] : [ruleId]), ...applied.retargetedRuleIds],
      );
      const dto: ScreenDecisionResult = {
        messageId: id, appliedFolder, createdRuleId: ruleId,
        createdRule: ruleId === null ? null : written.get(ruleId) ?? null,
        retargetedRules: applied.retargetedRuleIds.flatMap((r) => written.get(r) ?? []),
        mailboxes: { filed, requested, ...(awaiting.length > 0 ? { awaiting } : {}) },
      };

      // Store the verbatim response IN this tx so a commit-then-crash retry
      // replays the SAME 200 — never re-creating the promoted rule (the dup-rule
      // side effect the idempotency test guards against). Inserted directly since
      // services cannot import packages/api (copied from PushService/MessageService).
      if (opts.idempotency) {
        const claimed = await claimIdempotencyKey(tx, {
          accountId: ctx.accountId,
          key: opts.idempotency.key,
          requestHash: opts.idempotency.requestHash,
          responseStatus: 200,
          responseJson: dto,
          seq: lastSeq === null ? null : Number(lastSeq),
          now: ctx.now(),
        });
        // A LOST claim = a concurrent same-key request committed first. Throwing rolls THIS
        // transaction back (effect included) and the caller replays the winner's response.
        if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
      }

      return dto;
    });

    /**
     * RING THE WORKER'S DOORBELL FOR WHAT THIS VERDICT NOW OWES — OUTSIDE THE TX. A Screener
     * press waited for the ROTATION like any filing decision — the rail said "Filing 1 message…"
     * for minutes at the product's front door. OUTSIDE, because inside the tx
     * `applyScreenerDecision` holds row locks on `rules`, every rerouted `folder_state` and the
     * settings — a `mailboxes` lock at the end closed a cycle: real Postgres answered `40P01` for
     * two concurrent domain decisions on one mailbox; PGlite saw none of it. ONCE, not per
     * message; GUARDED ON `rerouted`, so a verdict that moved nothing wakes nobody; BEST-EFFORT —
     * the verdict has committed and the poll is the floor.
     */
    // ONE RING PER FILED MAILBOX — an account-wide verdict owes each mailbox its own
    // ask-the-organizer-sooner stamp, and `filed` is exactly the set that moved.
    for (const mailboxId of filed) {
      try {
        await ringFilingDoorbell(bridgeTx(ctx.db), mailboxId, ctx.now());
      } catch (err) {
        /* Swallowed for the caller, never for the log — `MessageService.ringFiledMailbox` carries
           the argument in full. The verdict has committed; a throw here costs one rotation and
           must still be visible, or a doorbell that threw and one that was never rung read the
           same from outside. */
        doorbellLog.warn("filing_doorbell_failed", {
          accountId: ctx.accountId,
          mailboxId,
          err,
          reason: "the Screener's verdict COMMITTED; only the ask-the-organizer-sooner stamp "
            + "failed, so the reroute lands on the next rotation instead of within seconds",
        });
      }
    }

    // ── Physical IMAP move via the reconciler write-path, OUTSIDE the tx (step 3, idempotent) ──
    // Only when an adapter is injected. The serverless API path has none — the
    // folder_state row is left `pending` and the always-on worker drains it later.
    if (this.deps.adapter) {
      const adapter = this.deps.adapter;
      const repo = makeDrizzleRepo(bridgeTx(ctx.db));
      // `rerouted`, never `heldMail`: a row the guard skipped belongs to whoever wrote it, and
      // moving it on IMAP would make the mailbox disagree with the database that declined to
      // claim it — the one place a stale read could still reach the user's server. A STALE SOURCE
      // LOCATOR DOES NOT END THIS LOOP, and the verdict does not become an error: the transaction
      // has committed the decision AND `desired_folder` with `reconcile_status: 'pending'`, so
      // the physical move is owed by the organizer whether or not this opportunistic pass lands
      // it. Until `applyReconcileAction` learned to defer, one recycled folder threw and the
      // reader saw a 500 for a decision that had committed and was converging.
      for (const m of rerouted) {
        // TARGET MAILBOX ONLY: the injected adapter dials the ONE mailbox this door was opened
        // for. Another mailbox's rows keep `reconcile_status: 'pending'` and the install that
        // organizes THAT mailbox moves them on its own rotation — the pre-account-wide behaviour,
        // per mailbox.
        if (m.mailboxId !== target.mailboxId) continue;
        await applyReconcileAction(
          { repo, adapter, accountId: ctx.accountId, mailboxId: "" },
          { messageId: m.messageId, locator: m.nativeLocator as NativeLocator, state: { desiredFolder: appliedFolder, observedFolder: m.observedFolder, lastSetBy: "us" } },
          { type: "move", to: appliedFolder },
        );
      }
    }

    // Only this press can grant a send, and only for messages it filed in this account.
    // Reader handoffs and filing-only decisions have no grant.
    if (this.deps.unsubscribe && decision === "no" && !claimsOnly && unsubscribeIds?.length) {
      const granted = new Set(unsubscribeIds);
      const targets = rerouted.map((m) => m.messageId).filter((id) => granted.has(id));
      if (targets.length > 0) {
        const sweep = await this.deps.unsubscribe.onScreenOut(ctx, targets);
        result.unsubscribed = { done: sweep.considered, of: targets.length };
      }
    }

    return { result, seq: lastSeq === null ? null : Number(lastSeq) };
  }

  /**
   * THE CLAIMS A LIST'S SCREEN-OUT FILED ALONE, HELD WHERE ANOTHER INSTALL ORGANIZES: one
   * `message.move` per letter to each holder that takes moves, in the press's transaction. A holder
   * that takes none is left; the press's refusal says so when nothing was filed or asked anywhere.
   */
  private async requestClaimMoves(
    tx: Tx, ctx: ServiceContext, pressId: string, claims: readonly AppliedScreenerRow[], appliedFolder: Destination,
  ): Promise<ScreenRequestedMailbox[]> {
    if (claims.length === 0) return [];
    const destination = moveDestinationWord(appliedFolder);
    const requested: ScreenRequestedMailbox[] = [];
    for (const mailboxId of [...new Set(claims.map((r) => r.mailboxId))].sort()) {
      const e = await readRequestEligibility(tx, ctx.accountId, mailboxId, capabilityForKind("message.move"));
      if (!decisionCanBeApplied(e) || e!.role === "organizer") continue;
      const sent = await writeReaderRequestSet(tx, ctx, {
        mailboxId, kind: "message.move", holder: e!.by, batchKey: `screener:${pressId}`, decidedAt: ctx.now(),
        members: claims.filter((r) => r.mailboxId === mailboxId).map((r) => ({
          key: r.messageId,
          payload: { dedupKey: r.dedupKey, destination, ...(ctx.pressFloor ? { pressedAt: ctx.pressFloor.toISOString() } : {}) },
        })),
      });
      requested.push({ mailboxId, requestId: sent.requestIds[0]!, holder: e!.by });
    }
    return requested;
  }

  /**
   * THE READER'S DECISION — a REQUEST, waiting for the organizer to apply it. Offered only while
   * `eligibility.capable` — the holder's claim advertises `CAPABILITY_REQUESTS` AND
   * `organizer_state = 'held'`; otherwise `409 organized_elsewhere`, naming which of the two is
   * missing so the client renders the right sentence and the claim CTA — never a silent queue
   * nobody drains. `match` — `address` for a sender-scope decision, `domain` for domain — is what
   * `listOutstandingForAccount` keys the list's exclusion on and what the drain's validator
   * re-checks before applying: the payload is untrusted the instant it leaves this process,
   * travelling through an RFC822 header another install wrote. A screen-out that files a list's
   * claims alone asks each claim's holder to move it and nothing else, refused only when no holder
   * of one takes moves.
   */
  private async requestAsReader(
    ctx: ServiceContext, id: string,
    v: {
      scope: "sender" | "domain"; decision: "yes" | "no"; address: string; domain: string;
      appliedFolder: Destination; target: AppliedScreenerRow; shareOnly: boolean; pair?: string; applyRetro: boolean; confirmedIds?: string[]; unsubscribeIds?: string[];
    },
    eligibility: RequestEligibility,
    fanOut: AccountFanOut,
    opts: { idempotency?: ScreenIdempotency | null },
  ): Promise<ScreenRequestResult> {
    const { scope, decision, address, appliedFolder, confirmedIds } = v;
    const requestId = randomUUID();
    const decidedAt = ctx.now();

    const dto: ScreenRequestResult = {
      pending: true,
      requestId,
      holder: eligibility.by,
    };

    try {
      await asTx(ctx).transaction(async (tx) => {
        /* A LIST'S CLAIMS A SCREEN-OUT FILES ALONE (mail 0150) never travel as a decision about the
           address, which the holder's store would apply to the whole list (its rule, its News, the
           unsubscribe): one `message.move` per claim goes to the install holding it, as from the
           organizer's door, and nothing else is asked. Fenced first, as their check writes. */
        let claims: AppliedScreenerRow[] = [];
        if (v.shareOnly) {
          if (await readAccountErasedAt(tx, dialect(ctx.db), ctx.accountId) != null) throw new AccountErasedError(ctx.accountId);
          claims = [v.target];
        } else if (decision === "no" && scope === "sender") {
          if (await readAccountErasedAt(tx, dialect(ctx.db), ctx.accountId) != null) throw new AccountErasedError(ctx.accountId);
          claims = await readListClaimsFiledAlone(tx, ctx.accountId, address, checkUncheckedById,
            confirmedIds ? confirmedScreenerRows(confirmedIds) : undefined);
        }
        if (claims.length > 0) {
          const requested = await this.requestClaimMoves(tx, ctx, id, claims, appliedFolder);
          const primary = requested.find((r) => r.mailboxId === v.target.mailboxId) ?? requested[0];
          // No holder of a claim takes moves: refused as the organizer's door refuses, naming one.
          if (primary === undefined) throw await refusalAt(tx, ctx.accountId, claims[0]!.mailboxId, "message.move");
          if (v.pair) await requestPair(tx, ctx, fanOut, v.pair);
          Object.assign(dto, { requestId: primary.requestId, holder: primary.holder, mailboxes: { filed: [], requested } });
        } else {
          if (!eligibility.capable) {
            throw new OrganizedElsewhereError(
              v.target.mailboxId, eligibility.by, requestRefusalReason(eligibility),
            );
          }
          /* THE ERASURE FENCE AND THE INSERT NOW BELONG TO `reader-request.ts` (mail 0094).
           *
           * They were written here first, for the one kind that existed in 0.14.1. The three new
           * families need the identical sequence, and four copies of "fence the account, then write
           * the row" is how one of them ends up without the fence — so the sequence moved to the one
           * helper every door calls and this door became its first caller rather than its only
           * implementation. What is still HERE is what is genuinely the Screener's: the payload's
           * shape, and the idempotency claim below.
           */
          await writeReaderRequest(tx, ctx, {
            mailboxId: v.target.mailboxId,
            kind: "screener.decide",
            // Exactly what the drain needs to call `applyScreenerDecision` again, unchanged — see
            // that function's `ApplyScreenerDecisionInput`. `match` rides along for
            // `listOutstandingForAccount`'s own read; the drain does not use it.
            payload: this.screenerRequestPayload(v),
            holder: eligibility.by,
            requestId,
            decidedAt,
          });

          // EVERY OTHER CAPABLE HOLDER GETS THE SAME REQUEST (0.20): the decision is about the
          // sender, account-wide, and each holder's drain files its own mailbox's bag and learns
          // the promoted rule. The primary `requestId`/`holder` above stay the target's, so a
          // client written against the 0.14.1 shape reads exactly what it always did.
          const requested: ScreenRequestedMailbox[] = [
            { mailboxId: v.target.mailboxId, requestId, holder: eligibility.by },
          ];
          for (const t of fanOut.requestTo) {
            if (t.mailboxId === v.target.mailboxId) continue;
            const r = await writeReaderRequest(tx, ctx, {
              mailboxId: t.mailboxId, kind: "screener.decide",
              payload: this.screenerRequestPayload(v),
              holder: t.holder, decidedAt,
            });
            requested.push({ mailboxId: t.mailboxId, requestId: r.requestId, holder: t.holder });
          }
          // Set BEFORE the idempotency claim below stores `dto` verbatim — a replay must carry the
          // same per-mailbox answer the live call did.
          dto.mailboxes = { filed: [], requested };
        }

        // Same replay contract as the organizer's own door — a lost response must not queue a
        // second request for the same press.
        if (opts.idempotency) {
          const claimed = await claimIdempotencyKey(tx, {
            accountId: ctx.accountId,
            key: opts.idempotency.key,
            requestHash: opts.idempotency.requestHash,
            responseStatus: 202,
            responseJson: dto,
            seq: null,
            now: ctx.now(),
          });
          if (!claimed) throw new IdempotencyRaceLost(ctx.accountId, opts.idempotency.key);
        }
      });
    } catch (err) {
      // Same translation as `applyAsOrganizer`'s own catch, and for the same reason: a db-layer
      // type must not escape as an unrecognised 500.
      if (err instanceof AccountErasedError) {
        throw new ServiceError("account_erased", 410,
          "this account has been deleted; its settings cannot be changed");
      }
      throw err;
    }

    return dto;
  }

  /**
   * ONE HELD MESSAGE PER SENDER, AS A WINDOW ({@link heldWindow}) — what both the page and the
   * purchase read, which is what makes them name the same message rather than merely agree about it.
   *
   * `row_number() over (partition by k order by o) = 1` rather than `distinct on`: the second
   * exists only on the server, and the representative must be chosen the same way on both stores.
   * The ordering lives INSIDE the window — a leading `k` in an outer ORDER BY satisfies the
   * clause, not the answer. `extra` narrows which senders are considered and cannot change WHICH
   * row represents one: the partition is per sender, so a subset leaves every partition intact.
   */
  // `account_id` LEADS the predicate rather than filtering a cross-account result (no cross-account disclosure).
  // The return type is INFERRED: the subquery's row type is what makes `reps.fromAddress` and
  // `reps.rank` typed at the two call sites, and any annotation wide enough to write by hand
  // erases it to `{ [x: string]: any }`.
  protected heldSenderReps(ctx: ServiceContext, extra: SQL | undefined, gone: readonly string[], cutline: CutlineSet | undefined) {
    const { d, sortKey, filters, window } = this.heldWindow(ctx, extra, cutline, gone);
    // scoped-by: `filters` leads with eq(messages.accountId, ctx.accountId)
    const reps = ctx.db.select({
      ...HELD_COLUMNS, ...window,
    }).from(messages)
      .innerJoin(folderState, eq(folderState.messageId, messages.id))
      .leftJoin(mailboxes, and(eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, ctx.accountId)))
      .where(and(...filters))
      .as("reps");
    return { reps, sortKey, d };
  }

  /**
   * THE SAME WINDOW, CARRYING ONLY WHAT THE QUEUE'S FILTERS AND ORDER READ — the page joins its own
   * rows back by id. The window sorts every held message of the account; carried whole (subject,
   * snippet, locator) that sort left memory for disk on a large mailbox (74k: 12k held rows, 6 MB).
   */
  private heldSenderKeys(ctx: ServiceContext, mailboxId: string | undefined, cutline: CutlineSet | undefined, gone: readonly string[]) {
    // A mailbox narrows the held rows only; activity, decided and own stay account-wide.
    const { d, filters, window } = this.heldWindow(ctx, mailboxId === undefined ? undefined : eq(messages.mailboxId, mailboxId), cutline, gone);
    // scoped-by: `filters` leads with eq(messages.accountId, ctx.accountId)
    const held = ctx.db.select({ messageId: messages.id, fromAddress: messages.fromAddress, ...window })
      .from(messages).innerJoin(folderState, eq(folderState.messageId, messages.id));
    const dated = cutline ? held.leftJoin(mailboxes, and(
      eq(mailboxes.id, messages.mailboxId), eq(mailboxes.accountId, ctx.accountId),
    )) : held;
    const rows = dated.where(and(...filters));
    // The CTE reference supplies typed columns; the page spells out its materialized body below.
    // scoped-by: `rows` inherits heldWindow's messages.accountId filter for ctx.accountId.
    // Server roles use the materialized sets. The device store can seek by sender and date.
    const sets = d.name === "pg" && onServerPool(ctx.db) ? cutline : undefined;
    const reps = sets ? ctx.db.$with("reps").as(ctx.db.select().from(rows.as("ranked"))) : rows.as("reps");
    return { reps, rows, d, sets };
  }

  /**
   * The window's predicate and its four columns, ONE definition for both projections above. A
   * `gone` mailbox's held rows are not in it: no representative, mark, arrival or total of theirs.
   */
  private heldWindow(ctx: ServiceContext, extra: SQL | undefined, cutline: CutlineSet | undefined, gone: readonly string[]) {
    const d = dialect(ctx.db);
    // The one sort key (`@trafficflow/db#heldSortKey`): the header, else the mailbox's arrival —
    // the two worker passes choose the same representative by it.
    const sortKey = heldSortKey(d, { date: sql`${messages.date}`, arrivedAt: sql`${messages.createdAt}` });
    const sender = sql`lower(${messages.fromAddress})`;
    const filters: SQL[] = [
      eq(messages.accountId, ctx.accountId),
      eq(folderState.desiredFolder, SCREENER_FOLDER),
      // Mail 0065: a held message whose every watched copy was expunged is tombstoned by the
      // reaper, applied where the representative is CHOSEN — a tombstoned newest message must not
      // stand in for a sender whose older mail is live.
      isNull(messages.deletedAt),
    ];
    // The Postgres placement has the message's account; older device rows can have no account.
    if (d.name === "pg") filters.push(eq(folderState.accountId, ctx.accountId));
    const live = notGoneSql(d, messages.mailboxId, gone);
    if (live) filters.push(live);
    if (extra) filters.push(extra);
    // Moves into the Screener also stamp ordinary holds. Only a stamped
    // relay needs the account's share history to retire its letter.
    const mixed = relaySenderSql(d, ctx.accountId, sql`${messages.fromAddress}`, gone);
    filters.push(sql`case when ${folderState.decidedAt} is null then true else not ${mixed} end`);
    const relay = relayShareOfRowSql(d, sql`${messages.id}`, sql`${messages.fromAddress}`);
    const review = hasScreenerReview(messages.accountId, messages.id);
    const row = {
      folder: sql`${folderState.desiredFolder}`, deletedAt: sql`${messages.deletedAt}`, date: sql`${messages.date}`,
      arrivedAt: sql`${messages.arrivedAt}`, recordedAt: sql`${messages.createdAt}`, mailboxId: sql`${messages.mailboxId}`,
      importDone: sql`${mailboxes.initialImportCompletedAt}`,
    };
    const arrival = cutline && heldArrivedInsideSql(d, row, cutline);
    const active = cutline && activeSenderMessageSql(d, cutline, {
      at: cutlineInstant({ date: row.date, arrivedAt: row.recordedAt }),
      unread: sql`${messages.unread}`, mailboxId: row.mailboxId,
    });
    // Without a provider arrival or an ingest check, only a letter recorded
    // strictly after the first import finished can use the store's clock.
    const recorded = cutline ? activeSenderMessageSql(d, cutline, {
      at: row.recordedAt, unread: sql`false`, mailboxId: row.mailboxId,
    }) : sql`true`;
    const undated = cutline ? sql`(${row.arrivedAt} is null and ${messages.senderCheckBy} is null and ${recorded}
      and ${row.importDone} is not null and ${row.recordedAt} > ${row.importDone})` : sql`false`;
    if (cutline) {
      // Qualify each letter before ranking. Mail elsewhere cannot revive an old hold.
      const claim = heldClaimInsideSql(d, {
        ...row, senderCheck: sql`${messages.senderCheck}`, by: sql`${messages.senderCheckBy}`,
        unconfirmed: sql`${messages.unconfirmedHold}`,
      }, cutline);
      // Only a share notice may substitute its recording time for a missing arrival.
      filters.push(sql`(${active} or ${arrival} or ${claim} or ${review} or (${undated} and ${relay}))`);
    }
    // Only this notice can override a decision about the service.
    const individual = sql`(${messages.unconfirmedHold} is true or ${undated})`;
    // A newer invoice must not stand in for a held share with an older Date.
    const sharePriority = sql<number>`case when ${individual} and ${relay} then 1 else 0 end`;
    const window = {
      relay: sharePriority.as("relay_share"),
      // Decoded by the column's own reader, so the cursor carries the key the page sorted by.
      sortKey: sortKey.mapWith(messages.date).as("sort_key"),
      rank: sql<number>`row_number() over (
        partition by ${sender} order by ${sharePriority} desc, ${sortKey} desc, ${messages.id} desc
      )`.as("rank"),
      /* THE IDENTITY FACT FOR THE SENDER, over the same partition (mail 0148): any held message
         marked, and the brand of the newest marked one. A max of a case and a first_value, which
         both stores spell alike — a pg-only `bool_or` would break the phone's queue. A letter held
         for want of confirmation (mail 0176) marks the sender too, with no brand: `sender_held`. */
      senderMarked: sql<number>`max(case when ${heldForIdentitySql({ senderCheck: messages.senderCheck, unconfirmed: messages.unconfirmedHold })} then 1 else 0 end) over (
        partition by ${sender}
      )`.as("sender_marked"),
      reviewHeld: sql<number>`max(case when ${review} then 1 else 0 end)
        over (partition by ${sender})`.as("review_held"),
      senderHeld: sql<number>`max(case when ${messages.unconfirmedHold} is true then 1 else 0 end) over (
        partition by ${sender}
      )`.as("sender_held"),
      senderMarkedBrand: sql<string | null>`first_value(${messages.senderCheckBrand}) over (
        partition by ${sender}
        order by case when ${messages.senderCheck} = 'impersonation' then 1 else 0 end desc, ${sortKey} desc, ${messages.id} desc
      )`.as("sender_marked_brand"),
      /* A held letter is already in a presented folder. For its sender, unread or recent
         held mail can answer the activity check without visiting the other folders. */
      heldActive: (d.name === "pg" && active
        ? sql<number>`max(case when ${active} then 1 else 0 end) over (partition by ${sender})`
        : sql<number>`0`).as("held_active"),
      heldArrival: (arrival
        ? sql<number>`max(case when ${arrival} then 1 else 0 end) over (partition by ${sender})`
        : sql<number>`0`).as("held_arrival"),
    };
    return { d, sortKey, filters, window };
  }

  /**
   * ONE PAGE of the queue: representative per sender, ordered, keyset-filtered and LIMITed — BY
   * POSTGRES, replacing four jobs in JavaScript over thousands of rows per scroll. THE KEYSET IS
   * APPLIED AFTER THE `DISTINCT ON`: pushed inside, it filters BEFORE the representative is
   * chosen, and a sender with an older held message below the cursor is LISTED TWICE. A keyset,
   * not `OFFSET`: the held set mutates under the reader, and a skip is a first-contact sender
   * never asked about. The sort key is TRUNCATED TO MILLISECONDS — the cursor round-trips through
   * `getTime()`; ties break on `id`. The key is the header ELSE the arrival (`heldSortKey`): an
   * omitted `Date:` neither takes the top of the queue (a bare `DESC`) nor sinks to 1970.
   */
  protected async heldSenderPage(
    ctx: ServiceContext,
    opts: {
      after: { time: number; messageId: string } | null;
      limit: number;
      /**
       * THE CUTLINE, resolved once for the page. Absent ⇒ no cutline ⇒ byte-identical to the
       * query before it existed, which is what every caller that reads no `account_settings`
       * gets. See below for why it sits in the OUTER query.
       */
      cutline?: CutlineSet;
      /** Count the whole queue in the same statement — the first page's `total`. */
      withTotal?: boolean;
      /** Only senders with held mail in this mailbox ({@link waitingCount}). */
      mailboxId?: string;
      /** Mailboxes whose mail asks nothing ({@link ScreenerPage.gone}); `[]` reads every mailbox. */
      gone: readonly string[];
    },
  ): Promise<{ rows: ScreenerRow[]; total: number | undefined }> {
    const held = this.heldSenderKeys(ctx, opts.mailboxId, opts.cutline, opts.gone);
    const { reps, d, sets } = held;

    /* ── THE CUTLINE, WITH THE RANK AND BEFORE THE LIMIT ────────────────────────────────────
     *
     * A retired sender must not occupy a row of the page, so it is a WHERE and not a filter over
     * the result. Out here beside the rank rather than inside the window: the test is about the
     * SENDER, so it is invariant across their held rows and cannot change which message
     * represents them, and the correlated read then runs once per representative rather than once
     * per held message. `senderIsActiveSql` is the SAME expression `cutlineCounts` counts
     * through — that is what makes this list and the count beside it one rule rather than two
     * that happen to agree.
     */
    /* A SENDER THIS ACCOUNT ALREADY KNOWS IS NOT A FIRST-TIME SENDER. Beside the cutline and not
       folded into it: the cutline asks whether a sender is worth ASKING about, this asks whether
       they were already ANSWERED. UNCONDITIONAL, unlike `active` — the cutline is a SETTING a
       caller may not have read, and this is not. Their held mail is not hidden by it: the
       held-releases surface and the gate-release pass both reach the rows this excludes. */
    /* THE TOTAL RIDES THE PAGE: a window over the filtered queue is computed before the ORDER BY
       and the LIMIT, so it counts every waiting sender the page's own predicate admits, less the
       in-flight ones. A second statement re-ran the whole window and its filters (74k: ~250 ms). */
    const waitingTotal = opts.withTotal
      ? sql<number | string>`sum(case when ${this.decisionInFlightSql(ctx, d, sql`lower(${reps.fromAddress})`)} then 0 else 1 end) over ()`
        .as("waiting_total")
      : sql<null>`null`.as("waiting_total");
    // scoped-by: `reps` is the account-scoped messages subquery (eq messages.accountId, ctx.accountId)
    const picked = ctx.db.select({
      messageId: reps.messageId, sortKey: reps.sortKey, senderMarked: reps.senderMarked,
      senderMarkedBrand: reps.senderMarkedBrand, senderHeld: reps.senderHeld, waitingTotal,
    }).from(reps).where(and(
        ...this.waitingFilters(ctx, held, opts.cutline, opts.gone, sets !== undefined),
        opts.after
          // Row comparison, which is the `date desc, id desc` keyset written as one expression:
          // strictly "older" than the cursor tuple, with the id breaking a shared date. Bound
          // through the seam so the comparison is the STORE's ordering of its own timestamp and id
          // types, not a string comparison that happens to agree with it.
          ? sql`(${reps.sortKey}, ${reps.messageId}) < (${d.ts(new Date(opts.after.time))}, ${d.castUuid(opts.after.messageId)})`
          : undefined,
      ))
      .orderBy(desc(reps.sortKey), desc(reps.messageId))
      .limit(opts.limit);
    const withSets = await this.waitingSets(ctx, held, sets, opts.gone);
    const read = (db: Db) => {
      // scoped-by: picked contains only representatives from the account-scoped heldWindow.
      const page = sets ? db.select({
        messageId: sql<string>`picked.id`.as("picked_message_id"),
        sortKey: sql<Date>`picked.sort_key`.mapWith(messages.date).as("sort_key"),
        senderMarked: sql<number>`picked.sender_marked`.as("sender_marked"),
        senderMarkedBrand: sql<string | null>`picked.sender_marked_brand`.as("sender_marked_brand"),
        senderHeld: sql<number>`picked.sender_held`.as("sender_held"),
        waitingTotal: sql<number | string | null>`picked.waiting_total`.as("waiting_total"),
      }).from(sql`(
        ${withSets}
        ${picked}
      ) picked`).as("page") : picked.as("page");
      // scoped-by: `page` holds only ids of the account-scoped `reps` subquery above
      return db.select({
        ...HELD_COLUMNS, sortKey: page.sortKey, senderMarked: page.senderMarked,
        senderMarkedBrand: page.senderMarkedBrand, senderHeld: page.senderHeld, waitingTotal: page.waitingTotal,
        decided: sql<boolean | number>`not ${relayShareSql()} and ${senderIsDecidedSql(d, ctx.accountId, sql`lower(${messages.fromAddress})`)}`,
      }).from(page)
        .innerJoin(messages, eq(messages.id, page.messageId))
        .innerJoin(folderState, eq(folderState.messageId, messages.id))
        .orderBy(desc(page.sortKey), desc(page.messageId));
    };

    const rows = await this.readWaiting(ctx, sets, read);

    // `sum` is a bigint on the server and arrives as a string there; no row is an empty queue.
    const total = opts.withTotal ? Number(rows[0]?.waitingTotal ?? 0) : undefined;
    return { rows: rows.map(toScreenerRow), total };
  }

  private async waitingSets(
    ctx: ServiceContext, held: ReturnType<ScreenerReadService["heldSenderKeys"]>,
    cutline: CutlineSet | undefined, gone: readonly string[],
  ): Promise<SQL> {
    if (!cutline) return sql``;
    const { d } = held;
    const relations = await this.deps.accountRelations?.(ctx.db);
    const letters = relations?.through === "views" ? sql.raw(relations.messages) : undefined;
    // Both projections use the same materialized representatives. Activity is needed only
    // for senders whose held rows did not already answer the cutline.
    const candidates = sql`select lower(from_address) from reps where held_active = 0 and held_arrival = 0`;
    return sql`with reps as materialized (select * from (${held.rows}) ranked where rank = 1),
      active_senders as materialized (${activeSenderKeysSql(d, ctx.accountId, cutline, gone, candidates, letters)}),
      claimed_senders as materialized (${heldClaimKeysSql(d, ctx.accountId, cutline, SCREENING_AUTH_VERDICTS, gone, letters)})`;
  }

  private async readWaiting<T>(
    ctx: ServiceContext, cutline: CutlineSet | undefined, read: (db: Db) => PromiseLike<T>,
  ): Promise<T> {
    if (!cutline || !onServerPool(ctx.db) || inTransactionHandle(ctx.db)) return read(ctx.db);
    return asTx(ctx).transaction(async (tx) => {
      await dialect(ctx.db).disableLocalJit(tx);
      return read(bridgeDb(tx));
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  /**
   * THE PAGE'S OWN FILTERS — representative, cutline, decided, own — which the page's `total`
   * counts through as well, so `total` and a walk of every page are one predicate.
   */
  private waitingFilters(
    ctx: ServiceContext, held: ReturnType<ScreenerReadService["heldSenderKeys"]>, cutline: CutlineSet | undefined,
    gone: readonly string[], useSets: boolean,
  ): Array<SQL | undefined> {
    const { reps, d } = held;
    const sender = sql`lower(${reps.fromAddress})`;
    // A held claim that keeps its sender waiting (`heldClaimWaitsSql`): dated by who wrote the fact,
    // never by its Date, and skipped for a person's consent only where the gate would not hold it now.
    // Such a claim is a live held message marked 'impersonation', a row of the window's partition,
    // so `sender_marked` is 1 wherever one can exist: asked first, the probe skips every other sender.
    const claim = cutline
      ? sql`(case when ${reps.senderMarked} = 1 then
        ${useSets ? sql`${sender} in (select sender from claimed_senders)`
          : senderHasHeldClaimSql(d, ctx.accountId, sender, cutline, SCREENING_AUTH_VERDICTS, gone)}
        else false end)`
      : undefined;
    const active = cutline && (useSets ? sql`${sender} in (select sender from active_senders)` : senderIsActiveSql(d, ctx.accountId, sender, cutline, gone));
    // A held letter that arrived inside the cutline whatever its Date, as the gate dated it.
    const arrival = useSets ? sql`(${reps.heldArrival} = 1 or ${reps.heldActive} = 1)` : sql`${reps.heldArrival} = 1`;
    // The representative's own share has already passed its window before ranking.
    const review = sql`(${reps.reviewHeld} = 1 or ${reps.relay} = 1)`;
    const waiting = senderWaits<SQL>({
      other: sql`not ${senderIsOwnSql(d, ctx.accountId, sender)}`,
      undecided: sql`not ${senderIsDecidedSql(d, ctx.accountId, sender)}`,
      review,
      ...(active && claim ? { activity: { arrival, active, claim } } : {}),
    }, (...terms) => or(...terms)!, (...terms) => and(...terms)!);
    return [eq(reps.rank, 1), waiting];
  }

  /**
   * A DECISION ABOUT THIS SENDER IS IN FLIGHT — `pending`/`sent`, the ones `list` leaves off its
   * pages and names in `pendingDecisions`. A subquery, so no id list leaves the store however many
   * decisions are queued.
   */
  private decisionInFlightSql(ctx: ServiceContext, d: ReturnType<typeof dialect>, sender: SQL): SQL {
    const field = (key: string) => d.jsonText(sql`o.payload`, key);
    const kind = field("scope");
    const match = field("match");
    const destination = field("appliedFolder");
    // scoped-by: `o.account_id` leads the in-flight read (organizer_requests is per account)
    const source = sql`from organizer_requests o
      where o.account_id = ${d.castUuid(ctx.accountId)} and o.state in ('pending', 'sent')`;
    return d.name === "pg" ? ruleSetNamesSenderSql(d, { kind, match, destination }, sender, source)
      : sql`exists (select 1 ${source} and ${ruleNamesSenderSql(d, { kind, match, destination }, sender)})`;
  }

  /**
   * `heldRowById` / `heldRowsForSender` / `heldRowsForDomain` USED TO LIVE HERE, and now live in
   * `@trafficflow/db#screener-apply.ts` — see that module's own header (0.14.1):
   * `decide`'s validate step and `applyScreenerDecision`'s own internals both read through them,
   * and the organizer's request drain (`packages/organizer/src/request-drain.ts`) needs the identical
   * queries without importing this package. `decide` was their only caller in this class; moving
   * them left nothing behind to keep.
   */

  /**
   * THE STORED SUGGESTIONS FOR A SET OF SENDERS — what `list` draws. Two reads, two questions,
   * and the difference is the money: this asks "does this account hold advice ABOUT THIS SENDER";
   * `storedSuggestions` asks "has THIS MESSAGE been advised on". One read doing both was wrong
   * for the display: one more message from a sender hid advice already bought, and every
   * unpressed buyer reading "senders with no answer" bought it again. The per-message read stays
   * right in `suggest`, where "Suggest again" is a purchase. The query lives in `@trafficflow/db`
   * (`screenerSuggestionsBySender`) — the worker's pass needs the same identity. `senders` must
   * already be lower-cased: raw addresses get misses, not a silent mismatch.
   */
  protected async senderSuggestions(
    ctx: ServiceContext, page: readonly ScreenerRow[], ohboxPolicy: OhboxPolicy,
  ): Promise<Map<string, StoredAdvice>> {
    const out = new Map<string, StoredAdvice>();
    const representative = new Map(page.map((r) => [r.fromAddress.toLowerCase(), r.messageId]));
    const rows = await screenerSuggestionsBySender(asTx(ctx), ctx.accountId, [...representative.keys()], true);
    for (const [sender, r] of rows) {
      if (r.failed && r.messageId !== representative.get(sender)) continue;
      out.set(sender, {
        ...(r.snapshot ?? {
          ...suggestionAdvice(r.destination, r.spam, r.rationale ?? "", ohboxPolicy),
          confidence: r.confidence ?? 0,
        }),
        rationale: r.rationale === SCREENER_WEBINAR_REASON ? "" : r.rationale ?? "",
        id: r.id,
        senderReason: r.senderReason,
        snapshot: r.snapshot,
        ...(r.messageId === representative.get(sender) ? {} : {
          letter: {
            messageId: r.messageId, fromAddress: sender, fromName: r.fromName,
            subject: r.subject, snippet: r.snippet, authVerdict: r.authVerdict, threadId: r.threadId,
          },
        }),
        ...(r.rationale === SCREENER_WEBINAR_REASON ? { learnedReason: "webinar" as const } : {}),
        ...(r.failed ? { failed: true } : {}),
        ...(r.review ? { review: true } : {}),
      });
    }
    return out;
  }

  /**
   * The STORED suggestions for a set of MESSAGES — the purchase path's "already bought" read. One
   * query for the set, none for an empty one; the newest row wins per message (see
   * `SUGGESTION_PROVENANCE` for why there can be more than one). `account_id` is in the WHERE
   * even though the ids are this account's: the account leads every key, never a filter over a
   * cross-account result. PER MESSAGE ON PURPOSE — `senderSuggestions` is the other question;
   * every caller here is inside a purchase a person pressed for, where "already bought" has to
   * mean the mail the model would read.
   */
  protected async storedSuggestions(
    ctx: ServiceContext, messageIds: string[], ohboxPolicy: OhboxPolicy,
  ): Promise<Map<string, StoredAdvice>> {
    const out = new Map<string, StoredAdvice>();
    if (messageIds.length === 0) return out;

    const rows = await ctx.db.select({
      id: routingDecisions.id,
      messageId: routingDecisions.messageId,
      destination: routingDecisions.destination,
      confidence: routingDecisions.confidence,
      rationale: routingDecisions.rationale,
      spam: routingDecisions.spam,
      senderReason: routingDecisions.senderReason,
    }).from(routingDecisions)
      .where(and(
        eq(routingDecisions.accountId, ctx.accountId),
        eq(routingDecisions.inputProvenance, SUGGESTION_PROVENANCE),
        ne(routingDecisions.status, SCREENER_SUGGESTION_FAILED),
        ne(routingDecisions.status, SCREENER_REVIEW_STATUS),
        inArray(routingDecisions.messageId, messageIds),
      ))
      .orderBy(desc(routingDecisions.createdAt), desc(routingDecisions.id));

    for (const r of rows) {
      if (out.has(r.messageId)) continue;
      const stored = readScreenerAdvice(r.senderReason);
      out.set(r.messageId, {
        ...(stored.snapshot ?? {
          ...suggestionAdvice(r.destination, r.spam, r.rationale ?? "", ohboxPolicy),
          confidence: r.confidence ?? 0,
        }),
        rationale: r.rationale === SCREENER_WEBINAR_REASON ? "" : r.rationale ?? "",
        id: r.id,
        ...stored,
        ...(r.rationale === SCREENER_WEBINAR_REASON ? { learnedReason: "webinar" as const } : {}),
      });
    }
    return out;
  }
}

/**
 * The Screener, INCLUDING the one operation that spends: {@link ScreenerService.suggest}.
 *
 * This is the type on `ApiServices.screener`, so every existing caller is unchanged and the
 * read half it inherits is the read half above — the one that cannot reach a model.
 */
export class ScreenerService extends ScreenerReadService {
  /**
   * PRIVATE FIELDS, and the deps handed DOWNWARD have neither.
   *
   * The classifier and the gate factory are destructured out of the incoming bag, so the object
   * `ScreenerReadService` holds does not carry them at runtime and its own type does not admit
   * them at compile time. `list` cannot reach `this.classifier` either — it is `private`, which
   * TypeScript enforces even through a cast to this class.
   */
  private readonly classifier?: ClassifierPort;
  private readonly credits?: SpendPort;
  /** The access half for dispatch and the refusal cross-check. */
  private readonly access?: AccessPort;
  /** The balance READ. Destructured out for the same reason as the two above. */
  private readonly remaining?: (db: Tx, accountId: string) => Promise<number>;
  /** This host's own invocation ceiling, or absent. See {@link ScreenerSuggestDeps}. */
  private readonly invocationBudgetMs?: number;
  /** The price question. See {@link ScreenerSuggestDeps.pricing}. */
  private readonly pricing: ActionPricing;
  /** See {@link ScreenerSuggestDeps.usageHost}. */
  private readonly usageHost?: AiUsageHost;
  private readonly quoteKeys?: Pick<KeyProvider, "deriveSubkey">;
  private quoteKey?: Buffer;

  constructor(deps: ScreenerSuggestDeps) {
    const { classifier, credits, access, remaining, invocationBudgetMs, pricing, usageHost, quoteKeys, ...readOnly } = deps;
    super(readOnly);
    this.classifier = classifier;
    this.credits = credits;
    this.access = access;
    this.remaining = remaining;
    this.invocationBudgetMs = invocationBudgetMs;
    this.pricing = pricing ?? UNPRICED;
    this.usageHost = usageHost;
    this.quoteKeys = quoteKeys;
  }

  private quoteProof(
    account: string, senders: readonly string[], pairs: ScreenerQuoteGrant["pairs"], ceiling: number,
  ): string {
    this.quoteKey ??= this.quoteKeys?.deriveSubkey("ohmail screener quote v1") ?? randomBytes(32);
    return createHmac("sha256", this.quoteKey)
      .update(JSON.stringify([account, ceiling, senders, pairs.map(({ sender, messageId, learning }) => [sender, messageId, learning === true])]))
      .digest("hex");
  }

  /**
   * Buy suggestions for an EXPLICIT set of senders. A missing, empty or all-blank set is a 400,
   * never "all". Already stored suggestions and the idempotency key avoid duplicate work.
   * The ledger key and exclusive claim prevent a second charge for work in progress. Each
   * verdict lands in its own transaction.
   */
  async suggest(
    ctx: ServiceContext,
    body: ScreenerSuggestBody,
    opts: {
      idempotency?: ScreenIdempotency | null;
      requireQuoteGrant?: boolean;
      /** Where a refund this press owes is written down, per request like the drafting route's;
       *  composed wherever {@link ScreenerSuggestDeps.credits} is. Absent on an unmetered host. */
      obligations?: RefundObligationPort;
    } = {},
  ): Promise<ScreenerSuggestResult> {
    /* THE INVOCATION'S CLOCK STARTS HERE — the first statement of the method, before the
       preference read, the held-rows query and the stored-suggestion snapshot. Anchoring it after
       those makes the window longer than the invocation allows by exactly however long they took,
       which is the shape the review found. See {@link SUGGEST_ADMISSION_WINDOW_MS}. */
    const laneDeadline = admissionDeadline(this.invocationBudgetMs);
    const senders = parseSenderSet(body);
    const dryRun = body?.dryRun === true;
    /* Read here, beside `dryRun`, so a malformed ceiling refuses before any read or spend. */
    const ceiling = parseConfirmedCeiling(body);
    /* A press, or the opt-in's automatic batch — the same place, for the same reason. */
    const automatic = parseAutomatic(body);
    const proof = body?.quoteGrant;
    if (proof !== undefined && (dryRun || automatic)) throw changedSuggestionQuote();
    const mustVerify = !dryRun && !automatic && (proof !== undefined || (ceiling !== null && opts.requireQuoteGrant));
    if (mustVerify && (typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof) || ceiling === null)) {
      throw changedSuggestionQuote();
    }
    const classifier = this.classifier;
    if (!classifier) {
      // The same grammar as `drafter_unconfigured`: a host with no model is not broken,
      // it is a host that does not sell this, and 200-with-nothing would say the opposite.
      // `retryable: false` — only an operator can clear it.
      throw new ServiceError(
        "suggest_unconfigured", 503,
        "this deployment has no AI classifier connected", undefined, false,
      );
    }

    /* THE PRICE OF ONE SUGGESTION, asked once, before anything is read or spent. A host with no
       gate charges nothing, so it quotes 0. A metered host asks the program's card; with no card
       the dry run answers without a quote and a purchase is refused here, before the gate — the
       program would charge its own price, and nobody consented to a figure nobody stated. */
    const price = this.credits ? await this.pricing.priceOf(ctx.accountId, "screener") : 0;
    if (price === null && !dryRun) {
      await refuseAiSpend({ refusal: "fault", verdict: "unpriced" }, {
        event: "screener_suggest_refused",
        accountId: ctx.accountId,
        unavailable: "AI suggestions are temporarily unavailable; please retry",
      });
    }

    // THE ACCOUNT'S OHBOX PREFERENCE, read ONCE for the whole call — the two axes the worker
    // pipeline threads into `planChange`, mirrored here so a suggestion answers the same question
    // routing does. The BAR (`ohboxBar`) reaches the model's USER turn on every classify below; the
    // POSTURE tightens the Yes/No reading of what comes back ({@link screenedOut}). A NULL bar is
    // OMITTED, never the UI placeholder — the truthy check the worker uses
    // (the worker's `row?.bar ? … : omit`) — and a NULL posture resolves to the
    // lenient default, so an account that set neither classifies exactly as before this change.
    const pref = await getScreeningPreference(ctx);
    const ohboxPolicy = resolveOhboxPolicy(pref.ohboxPolicy);
    const ohboxBar = pref.ohboxBar ?? undefined;

    /**
     * A READER BUYS SUGGESTIONS TOO — BUT ONLY WHERE THE ANSWER COULD BE ACTED ON. This used to
     * refuse a reader outright: `decide` refused a reader one door over, so the purchase bought
     * nothing. `decide` now turns a reader's decision into a REQUEST, so the blanket refusal is
     * wrong — but the reasoning survives: it holds only while some organizer will take the
     * request. A reader whose holder is an older build (or whose mailbox has no holder) gets `409
     * organizer_outdated` from `decide` — money spent, first-contact subjects sent to a model,
     * advice that cannot be applied. The gate is "could a decision here ever land", asked PER
     * MAILBOX — the same question `decide` asks, through the same function.
     */

    /**
     * ONE ROW PER NAMED SENDER, CHOSEN BY POSTGRES — the window {@link heldSenderReps} holds.
     *
     * AND IT IS BOUNDED, which it was not: this read used to take the whole held bag for up to
     * {@link MAX_SUGGEST_SENDERS} senders, every row carrying its `subject` and `snippet`, to
     * pick one per sender in JavaScript. At most one row per named sender comes back now — a
     * bound by construction, not a limit somebody has to remember to raise.
     */
    // A removed mailbox's held mail is no representative: its decision could never be applied.
    const gone = await readGoneMailboxIds(asTx(ctx), ctx.accountId);
    const { reps, d } = this.heldSenderReps(ctx, inArray(sql`lower(${messages.fromAddress})`, senders), gone,
      cutlinesOf(await effectiveScreeningWindows(ctx), ctx.now()));
    const senderKey = sql`lower(${reps.fromAddress})`;
    // scoped-by: `heldSenderReps` leads its predicate with eq(messages.accountId, ctx.accountId)
    const rows = (await ctx.db.select().from(reps).where(and(
      eq(reps.rank, 1),
      sql`(${reps.relay} = 1 or not ${senderIsDecidedSql(d, ctx.accountId, senderKey)})`,
      sql`not ${senderIsOwnSql(d, ctx.accountId, senderKey)}`,
    ))).map(toScreenerRow);
    const rep = new Map<string, ScreenerRow>(
      rows.map((r) => [r.fromAddress.toLowerCase(), r]),
    );

    /**
     * THE ELIGIBILITY GATE, BEFORE A SINGLE MODEL CALL. One read per DISTINCT mailbox in the set,
     * not per sender: forty senders in one mailbox ask once. Senders whose mailbox could never
     * have the decision applied are dropped from the purchase, not answered and billed. REFUSED,
     * not silently emptied, when nothing survives: a 200 with no suggestions is what "the model
     * had nothing to say" looks like, and "your other install is too old" is a different sentence
     * naming something fixable — the same refusal `decide` gives, so the two doors cannot
     * disagree.
     */
    const eligibilityByMailbox = new Map<string, RequestEligibility | null>();
    for (const mailboxId of new Set([...rep.values()].map((r) => r.mailboxId))) {
      eligibilityByMailbox.set(
        mailboxId, await readRequestEligibility(
          asTx(ctx), ctx.accountId, mailboxId, capabilityForKind("screener.decide"),
        ),
      );
    }
    /**
     * WHETHER THERE WAS ANYTHING TO GATE, captured BEFORE the filter runs.
     *
     * `rep` is already empty when none of the named senders is still held — a stale Screener page,
     * a sender the worker's own pass screened out a moment ago, another tab. That is an ordinary
     * 200 with nothing to buy, and it has nothing to do with who organizes the mailbox. Reading
     * the post-filter emptiness alone turned it into `409 organized_elsewhere` naming an EMPTY
     * mailbox id and a holder of `null` — every clause false, on a request that used to succeed.
     */
    const hadCandidates = rep.size > 0;
    /**
     * THE FIRST INELIGIBLE MAILBOX, AND ITS OWN ELIGIBILITY, AS ONE VALUE. These were two
     * variables latched by two `??=` — which do NOT latch together: `null` is a legitimate
     * eligibility (no row at all), so the id latched on the first ineligible mailbox while the
     * eligibility stayed null and latched on a LATER one; the sentence reaching the person named
     * one mailbox's id beside a different mailbox's holder. One object, latched once, makes "both
     * halves come from the same mailbox" true by construction — the object is always truthy, so
     * `??=` captures exactly the first.
     */
    let ineligibleAt: { mailboxId: string; eligibility: RequestEligibility | null } | null = null;
    for (const [sender, row] of [...rep.entries()]) {
      const e = eligibilityByMailbox.get(row.mailboxId) ?? null;
      // THE ONE PREDICATE, and the reason it is a call: the worker's automatic pass spends on the
      // same question, and the day this was three clauses here it was zero clauses there.
      if (decisionCanBeApplied(e)) continue;
      ineligibleAt ??= { mailboxId: row.mailboxId, eligibility: e };
      rep.delete(sender);
    }
    if (hadCandidates && rep.size === 0) {
      const ineligible = ineligibleAt?.eligibility ?? null;
      throw new OrganizedElsewhereError(
        ineligibleAt?.mailboxId ?? "",
        ineligible?.by ?? { kind: null, name: null, since: null },
        // A null eligibility (no row at all) is `no_organizer` inside the decider.
        requestRefusalReason(ineligible),
      );
    }

    // Honor the automatic retry limit without changing the held sender set.
    const retryableRepresentatives = automatic ? await representativesWithRetries(ctx, [...rep.values()]) : null;

    // What is already bought. Read ONCE for the set, and the reason it is read at all is that a
    // `duplicate` costs the user nothing and costs US a model call.
    const stored = await this.storedSuggestions(ctx, [...rep.values()].map((r) => r.messageId), ohboxPolicy);

    // NOT a factory over the request's handle any more: the port holds its own, deliberately, so
    // a money answer is never taken inside somebody else's transaction. See the local adapter.
    const gate = this.credits;
    /**
     * THE WHOLE REQUEST'S patience for senders another caller is already buying — a deadline, not
     * a per-sender allowance. Per-sender multiplies: forty senders held by the worker's pass
     * would wait forty × the budget and time the invocation out — killed by its own politeness.
     * One deadline means the first overlap waits and the rest answer immediately; if the holder
     * is slower than this, it is slower for every sender. `Date.now()`, NOT `ctx.now()`: this
     * measures elapsed real time against `setTimeout`, and a test clock frozen at a literal would
     * put the deadline in the past and switch the wait off silently — the gate's docs record the
     * same trap for `retryWindowMs`.
     */
    const waitUntil = Date.now() + INFLIGHT_WAIT_MS;
    const suggestions: ScreenerSuggestion[] = [];
    const skipped: ScreenerSuggestResult["skipped"] = [];
    let quoted = 0;
    let learningCount = 0;
    let charged = 0;
    let stopped: ScreenerSuggestResult["stopped"];
    /** WHY the gate refused, kept undiminished for the status decision below the loop. */
    let refusal: GateRefusal | undefined;

    /**
     * TWO PASSES; THE SPLIT MAKES THE SECOND SAFE TO RUN CONCURRENTLY. PASS 1 resolves everything
     * and touches nothing — representatives, already-bought, `quoted`; no IO, so a DRY RUN
     * answers from it alone. PASS 2 is the paid work, concurrent because: the balance cannot be
     * overspent (`spend` takes `FOR UPDATE` on the balance row); the claim is per SOURCE and one
     * request's sources are distinct; no lane holds a transaction across a model call; an
     * exhausted balance refuses each remaining `spend` without one. ORDER-INDEPENDENT: results
     * land in position-indexed slots, flattened in `senders` order; `stopped`/`refusal` take the
     * LOWEST INDEX.
     */
    interface Purchase {
      index: number;
      sender: string;
      row: ScreenerRow;
      learned: ScreenerLearningState | null;
      letter: ScreeningAsk;
      signals: SenderSignals;
      input: ClassifierInput;
    }
    const answered: Array<ScreenerSuggestion | undefined> = senders.map(() => undefined);
    const refused: Array<ScreenerSuggestResult["skipped"][number] | undefined> = senders.map(() => undefined);
    const stops: Array<ScreenerSuggestResult["stopped"] | undefined> = senders.map(() => undefined);
    const refusals: Array<GateRefusal | undefined> = senders.map(() => undefined);
    const queuedForWorker = new Set<number>();
    const purchases: Purchase[] = [];
    const pairs: Array<ScreenerQuoteGrant["pairs"][number]> = [];
    // The same check the always-on pass runs, over the senders THIS press named — the pressed
    // path asks the same question about the same mail, so withholding the facts here would leave
    // the defect standing on the path a person pays for.
    const representativeRows = [...rep.values()];
    const evidence = await readScreeningEvidence(asTx(ctx), ctx.accountId, representativeRows.map((row) => row.messageId), {
      // A stored hold of the model's Spam answer is rechecked on the purchase's evidence too.
      includeWriting: representativeRows.some((row) => {
        const advice = stored.get(row.messageId);
        return !advice || advice.spam || (advice.snapshot !== undefined && isHeldSpamAnswer(advice.snapshot, advice.senderReason));
      }),
    });
    const checked = senderSignalsByMessage(representativeRows, await conversationsOf(asTx(ctx), ctx.accountId, representativeRows), evidence);
    await markCorrespondents(asTx(ctx), ctx.accountId, representativeRows, checked);
    const mailboxIds = [...new Set([...rep.values()].map(row => row.mailboxId))];
    const learning = new Map(await Promise.all(mailboxIds.map(async mailboxId => [
      mailboxId, await readScreenerLearning(asTx(ctx), { accountId: ctx.accountId, mailboxId }, ctx.now()),
    ] as const)));
    const mayChargeLearning = this.credits !== undefined;
    const anyLearning = mayChargeLearning && [...rep.values()].some(row => {
      const learned = learning.get(row.mailboxId) ?? null;
      return Object.keys(screenerLearningContext(learned, {
        fromAddress: row.fromAddress,
        authVerdict: row.authVerdict,
        topic: screenerTopic(row.subject),
      })).length > 0;
    });

    // ── PASS 1 — RESOLUTION ONLY ────────────────────────────────────────────────────────────
    senders.forEach((sender, index) => {
      const r = rep.get(sender);
      if (!r) { refused[index] = { sender, reason: "not_held" }; return; }
      // ALREADY BOUGHT — answer from the store. Not `quoted`, because a control must not price
      // what it will not be charged for, and not `skipped`, because the caller asked a question
      // this has the answer to.
      const already = stored.get(r.messageId);
      if (already) {
        // THROUGH THE CHECK LIKE EVERY OTHER ANSWER. A verdict served from the store is still an
        // answer this request hands back, so it carries the reason for the same cap the write
        // path applied — otherwise pressing Suggest on an already-advised sender would REPLACE
        // the sentence on their row with silence, which is the surface losing a fact it had.
        answered[index] = {
          sender, messageId: r.messageId,
          ...withSenderCheck(already, checked.get(r.messageId), ohboxPolicy)!,
        };
        return;
      }
      if (retryableRepresentatives && !retryableRepresentatives.has(r.messageId)) {
        refused[index] = { sender, reason: "attempts_exhausted" };
        return;
      }
      const learned = learning.get(r.mailboxId) ?? null;
      const lessons = screenerLearningContext(learned, {
        fromAddress: r.fromAddress, authVerdict: r.authVerdict, topic: screenerTopic(r.subject),
      });
      const signals = screeningSignalsForQuestion(checked.get(r.messageId) ?? { senderDomain: "", urgency: false }, ohboxBar, lessons);
      const facts = senderFacts(signals);
      const letter = {
        fromAddress: r.fromAddress, fromName: r.fromName, subject: r.subject, snippet: r.snippet,
        headerFacts: evidence.get(r.messageId)?.headers,
        ...(ohboxBar ? { ohboxBar } : {}),
        ...(facts ? { senderFacts: facts } : {}),
      };
      const input = prepareScreeningQuestion({ ...letter, ...lessons });
      if (!input) {
        refused[index] = { sender, reason: "model_unavailable" };
        return;
      }
      const learningPurchase = mayChargeLearning && Boolean(input.learnedWords || input.recentCorrections);
      if (dryRun || mustVerify) pairs.push({
        sender, messageId: r.messageId, ...(learningPurchase ? { learning: true } : {}),
      });
      /**
       * THE QUOTE IS THE CEILING — the first of two bounds, and the lower one is
       * {@link MAX_SUGGEST_SENDERS}, which caps the set before this loop sees it.
       *
       * Checked BEFORE `quoted++`, so the number this request reports is the number it will
       * actually buy: a sender past the ceiling is not priced, not charged and not asked about.
       * It happens when a stored suggestion lapsed between the quote and the press, which makes
       * the same set cost more the second time — and a run that costs more than the figure
       * somebody pressed is the overstatement this whole surface exists to avoid.
       */
      if (!anyLearning && ceiling !== null && price !== null && (quoted + 1) * price > ceiling) {
        refused[index] = { sender, reason: "over_quote" };
        stops[index] = "over_quote";
        return;
      }
      quoted++;
      if (learningPurchase) learningCount++;

      // THE PRICE CHECK STOPS HERE — above the gate, so a quote cannot debit, and above the
      // model, so a quote cannot send mail to a third party. `quoted` is the whole answer.
      if (dryRun) return;
      purchases.push({ index, sender, row: r, learned, letter, signals, input });
    });

    const learningPrice = learningCount === 0 ? 0
      : await this.pricing.quoteScreenerLearning?.(ctx.accountId, learningCount) ?? null;
    const quotedCredits = price === null || learningPrice === null
      ? null : (quoted - learningCount) * price + learningPrice;
    if (quotedCredits === null && !dryRun) {
      await refuseAiSpend({ refusal: "fault", verdict: "unpriced" }, {
        event: "screener_suggest_refused", accountId: ctx.accountId,
        unavailable: "AI suggestions are temporarily unavailable; please retry",
      });
    }
    if (mustVerify && typeof proof === "string" && ceiling !== null) {
      const expected = this.quoteProof(ctx.accountId, senders, pairs, ceiling);
      if (quotedCredits === null || quotedCredits > ceiling ||
          !timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(expected, "hex"))) {
        throw changedSuggestionQuote();
      }
    }

    const autoFile = purchases.length > 0 && !!(await readAccountSettings(asTx(ctx), ctx.accountId))?.screenerAutoActAt;
    const grant = automatic
      ? (purchases.length > 0 ? await readSuggestionGrant(asTx(ctx), ctx.accountId) : null)
      : undefined;
    const consent = suggestionConsentGate(asTx(ctx), ctx.accountId, grant, this.access);

    let workerRetry: ReturnType<ScreenerService["workerRetryCandidates"]> | undefined;
    const queueRetry = async (r: ScreenerRow): Promise<boolean> => {
      if (automatic) return false;
      try {
        workerRetry ??= this.workerRetryCandidates(ctx, purchases.map((p) => p.row), gone);
        const retry = await workerRetry;
        if (!retry?.ids.has(r.messageId)) return false;
        return await recordScreenerSuggestionRetry(asTx(ctx), ctx.accountId, r.messageId, { grant: retry.grant }) === "pending";
      } catch (err) {
        suggestLog.warn("screener_suggest_retry_record_failed", {
          accountId: ctx.accountId, messageId: r.messageId, requestId: ctx.requestId, err,
        });
        return false;
      }
    };

    /** One sender's purchase, end to end. Everything below used to be the body of the loop. */
    const buy = async (purchase: Purchase): Promise<void> => {
      const { index, sender, row: r } = purchase;
      /**
       * THE LANE SLOT IS TAKEN BEFORE THE MONEY — THAT ORDER IS THE WHOLE OF ITS SAFETY. The
       * first version took the slot around the MODEL CALL, after `gate.spend()`: a multiplexing
       * host's FIFO can hold a lane past the invocation deadline, and a killed request has no
       * response, no `finally`, no idempotency row — a charged, claimed sender nobody is ever
       * shown. Charging for a queue position is the defect; charging only for admitted work is
       * the fix. A slot the budget could not buy is an ordinary per-sender REFUSAL
       * (`spend_unavailable`) that spent nothing; `refusal: "fault"` so a run producing nothing
       * answers 503, not a demand for money.
       */
      if (consent.withdrawn) {
        refused[index] = { sender, reason: "spend_unavailable" };
        return;
      }
      if (!(await laneGate.acquire(laneDeadline))) {
        if (await queueRetry(r)) queuedForWorker.add(index);
        refused[index] = { sender, reason: "spend_unavailable" };
        stops[index] = "spend_unavailable";
        refusals[index] = { refusal: "fault", verdict: "no_slot" };
        return;
      }
      try {
        await buyAdmitted(purchase);
      } finally {
        laneGate.release();
      }
    };

    /** The purchase itself, inside a lane slot. */
    const buyAdmitted = async ({ index, sender, row: r, learned, letter, signals, input }: Purchase): Promise<void> => {
      if (consent.withdrawn) {
        refused[index] = { sender, reason: "spend_unavailable" };
        return;
      }
      // The BARE key: the MESSAGE, which is what makes a re-ask of the same held mail free and
      // what makes the cron and this press claim the same work. The source is composed by
      // whoever answers.
      const attemptKey = screenerAttemptKey(r.messageId);
      // This request refunds only attempts it charged and did not deliver.
      let chargedAttempt: string | null = null;
      const personalized = Boolean(input.learnedWords || input.recentCorrections);
      let chargedAmount = 0;
      let claimed = false;
      let released = false;
      /** The model call's usage, carried by the release below — a model fault's line included. */
      const usage = usageLines(this.usageHost, ctx.accountId, "screener");
      /**
       * Give the claim back ONCE — `released` set before the await, so a fault is not retried. A
       * refund goes through `reverseCharge`, as the worker's pass and the drafting route do: the
       * debt is written first, a write that throws is named and the refund still TRIED, a
       * `settled` receipt closes only a written debt, and a settle that throws is named.
       * `drafter_failed` is the closed set's word for a spend whose model call produced nothing
       * kept (a decline, or a store that faulted).
       */
      const releaseClaim = async (): Promise<void> => {
        if (!gate || !claimed || released) return;
        released = true;
        const meta = { messageId: r.messageId };
        const refunding = chargedAttempt;
        if (refunding === null) {
          await gate.release(ctx.accountId, { action: "screener", attemptKey, refund: false, meta, ...usage.field() });
          return;
        }
        const { receipt } = await reverseCharge(gate, opts.obligations, {
          accountId: ctx.accountId, action: "screener", attemptKey, attempt: refunding, reason: "drafter_failed", meta,
          ...usage.field(),
        }, (f) => saySuggestRefund(f, ctx.accountId, refunding));
        if (receipt === "settled") charged -= chargedAmount;
      };
      try {
        if (gate) {
          const outcome = await gate.spend(
            ctx.accountId, "screener", attemptKey, { messageId: r.messageId,
              ...(personalized ? { learning: true } : {}) });

          // SOMEBODY ELSE IS BUYING THIS ONE RIGHT NOW — the FOURTH layer, the only one that can
          // see a caller not yet finished. The three above describe work already OVER (a stored
          // suggestion, a claimed key, a committed ledger row), and an overlapping request passes
          // all of them; the ledger even answers `duplicate` — "already paid for, proceed" — which
          // is how N simultaneous requests made N paid calls against ONE credit. The holder is the
          // user's other tab or the worker's auto-suggest pass (the cron and a press select the
          // same held sender by construction). SO IT WAITS for the answer rather than reporting a
          // failure: a verdict is arriving within seconds, and a skip makes a correct system look
          // broken. Bounded, per-REQUEST budget — a large set held elsewhere degrades to one wait,
          // and lanes overlap several waits inside it.
          if (outcome.verdict === "inflight") {
            const settled = await this.awaitHeldSuggestion(ctx, r.messageId, ohboxPolicy, waitUntil);
            if (settled) {
              // Charged NOTHING and asked NOTHING, and the sender is answered. `quoted` stays as it
              // was: this request priced the sender honestly and then did not have to pay.
              answered[index] = {
                sender, messageId: r.messageId,
                ...withSenderCheck(settled, checked.get(r.messageId), ohboxPolicy)!,
              };
              return;
            }
            // The holder is slower than the budget, or died mid-call and its claim has not expired
            // yet. Both are temporary and both are cleared by asking again, which is what
            // `spend_unavailable` already tells a client — so no new wire value is minted for a
            // state whose whole content is "retry". It is NOT `out_of_credits`: this account is
            // fully funded, and a 402 here would be a bill for somebody else's concurrency.
            if (await queueRetry(r)) queuedForWorker.add(index);
            refused[index] = { sender, reason: "spend_unavailable" };
            stops[index] = "spend_unavailable";
            // `fault`, so a run that produced nothing at all answers 503 "temporarily unavailable;
            // please retry" rather than 402. Refusing to demand money for this is the point.
            refusals[index] = { refusal: "fault", verdict: "inflight" };
            return;
          }

          if (outcome.verdict !== "ok" && outcome.verdict !== "duplicate") {
            const reason = outcome.verdict === "insufficient" ? "out_of_credits" : "spend_unavailable";
            refused[index] = { sender, reason };
            stops[index] = reason;
            // The wire words the client already reads, from the port's own verdict: `quantity` for
            // an empty balance, `state` for a subscription (or the account's switch) that may not
            // spend, `fault` for "we do not know" — which is never a payment demand.
            refusals[index] = outcome.verdict === "fault"
              ? { refusal: "fault", verdict: outcome.verdict }
              : {
                  refusal: outcome.verdict === "insufficient" ? "quantity" : "state",
                  verdict: outcome.verdict,
                  reason: outcome.reason,
                };
            return;
          }
          // THE CLAIM IS THIS LANE'S FROM HERE: `ok` and `duplicate` are the two verdicts that hand
          // it over, and the door below gives back nothing without this line.
          claimed = true;
          // `charged: false` is a free retry of an attempt already on record — a `duplicate`;
          // reporting it as spend would say the user paid twice. `+= price`, not `++`: the field is
          // CREDITS, and the price is the program's own card, the figure it debits. A purchase never
          // reaches here unpriced (refused above), so `?? 0` only satisfies the type. A plain `+=`
          // across lanes is sound: JavaScript runs one lane at a time between `await`s.
          if (outcome.verdict === "ok") {
            chargedAmount = outcome.chargedCredits ?? (personalized ? 0 : price ?? 0);
            charged += chargedAmount;
            chargedAttempt = outcome.attempt;
            if (personalized && outcome.chargedCredits !== 1 && outcome.chargedCredits !== 2) {
              refused[index] = { sender, reason: "spend_unavailable" };
              return;
            }
            if (ceiling !== null && charged > ceiling) {
              refused[index] = { sender, reason: "over_quote" };
              stops[index] = "over_quote";
              return;
            }
          }

          // A FREE RETRY LOOKS FOR THE RESULT IT IS A RETRY OF, BEFORE RE-BUYING TOKENS. `charged:
          // false` means the gate found the work already paid for; taking that as leave to call the
          // model was the LAST way N requests could buy one credit's work N times — through the
          // preflight SNAPSHOT, read once before the passes: a racer that stored its verdict after
          // that read leaves the next caller seeing nothing, told `duplicate`, buying the same
          // tokens again (measured on two racers over five senders). So the check is re-made HERE,
          // inside the exclusive region, where every earlier commit is visible — layer 1 asked at
          // the only authoritative moment. NOT run when `charged` is true: a new attempt purchases
          // a FRESH verdict; serving the old row takes the money and hands back what the customer
          // already had.
          if (outcome.verdict === "duplicate") {
            if (personalized && outcome.chargedCredits !== 0) {
              refused[index] = { sender, reason: "spend_unavailable" };
              return;
            }
            const settled = (await this.storedSuggestions(ctx, [r.messageId], ohboxPolicy)).get(r.messageId);
            if (settled) {
              answered[index] = {
                sender, messageId: r.messageId,
                ...withSenderCheck(settled, checked.get(r.messageId), ohboxPolicy)!,
              };
              return;
            }
          }
        }

        const learningScope = { accountId: ctx.accountId, mailboxId: r.mailboxId };
        const beforeDispatch = async () => {
          await consent.beforeDispatch();
          if (personalized && !(await learningSnapshotIsCurrent(asTx(ctx), learningScope, learned, ctx.now()))) throw new ModelConsentWithdrawn();
        };
        let result;
        let filing: ClassifierResultLike | undefined;
        try {
          const options = { ...usage.call, beforeDispatch };
          const ask = () => sendScreeningQuestion(classifier, input, options);
          try {
            result = await ask();
          } catch (err) {
            // Keep the same spend and claim. Try once more only if the invocation can still fit a call.
            if (automatic || Date.now() >= laneDeadline || err instanceof ModelConsentWithdrawn
              || (err instanceof ModelDeclinedError && err.stopReason === "refusal")) throw err;
            result = await ask();
          }
          if (personalized && autoFile) {
            try {
              const base = await askScreeningQuestion(classifier, letter, { ...usage.call, beforeDispatch: consent.beforeDispatch });
              filing = capSuggestion(base, signals, undefined, true);
            } catch {
              // The personalized answer is already bought. Automatic filing can wait for ordinary advice.
            }
          }
        } catch (err) {
          if (err instanceof ModelConsentWithdrawn) {
            refused[index] = { sender, reason: "spend_unavailable" };
            return;
          }
          if (!automatic && (!(err instanceof ModelDeclinedError) || err.stopReason === "max_tokens")) {
            await queueRetry(r);
          }
          if (err instanceof ModelDeclinedError) {
            refused[index] = { sender, reason: "model_declined" };
            return;
          }
          suggestLog.warn("screener_suggest_model_failed", {
            accountId: ctx.accountId, messageId: r.messageId, requestId: ctx.requestId, err,
          });
          refused[index] = { sender, reason: "model_unavailable" };
          return;
        }

        // Choose the verdict and its presentation together before persisting the purchase.
        const capped = capSuggestion(result, signals, undefined, !personalized && autoFile);
        // Persisted NOW, in its own transaction, before this lane takes another sender.
        const reason = personalized && !capped.reasonCode
          ? screenerLearnedReason(input.learnedWords ?? "", result.topic ?? screenerTopic(r.subject), capped.destination) : undefined;
        const shown = reason ? { ...capped, rationale: SCREENER_WEBINAR_REASON }
          : capped.rationale === SCREENER_WEBINAR_REASON ? { ...capped, rationale: "" } : capped;
        const snapshot = screenerAdviceSnapshot(shown, signals, ohboxPolicy, result);
        const suggestionId = await this.store(ctx, r.messageId, shown, snapshot, personalized, result.topic, filing);
        if (!gate) await recordAiUse(asTx(ctx), ctx.accountId, "screener");
        // DELIVERED, so the charge stands; the claim goes back at the door, after this write.
        chargedAttempt = null;
        answered[index] = {
          sender,
          messageId: r.messageId,
          ...displayedScreenerAdvice(snapshot),
          rationale: reason ? "" : shown.rationale,
          id: suggestionId,
          ...(reason ? { learnedReason: reason } : {}),
        };
      } finally {
        // ONE DOOR, AFTER THE STORE: every exit of this lane — a served duplicate, a model fault, a
        // throw from the store, and any exit added later — gives the claim back here, never in the
        // window before the verdict is durable. A release that faults is logged once and never
        // replaces the error this lane is already carrying.
        try {
          await releaseClaim();
        } catch (err) {
          suggestLog.warn("screener_suggest_release_failed", {
            accountId: ctx.accountId, messageId: r.messageId, requestId: ctx.requestId, err,
          });
        }
      }
    };

    // ── THE KEY, CLAIMED BEFORE THE FIRST SPEND ─────────────────────────────────────────────
    //
    // Bound to this body's hash as PENDING, so another body under the same key is refused before
    // the gate is asked, and a same-body twin replays (the renderer answers it 409 "still
    // running" until the answer is settled onto the row). Every exit that is not the settle hands
    // the key back through `releaseKey`, once, so a run with no answer never leaves it bound. A
    // dry run claims nothing: it changed nothing, and burning the key would make the confirmation
    // click that follows it a 409.
    const key = opts.idempotency && !dryRun ? opts.idempotency : null;
    let keyHeld = false;
    if (key) {
      keyHeld = await asTx(ctx).transaction(async (tx) => claimIdempotencyKey(tx, {
        accountId: ctx.accountId, key: key.key, requestHash: key.requestHash,
        responseStatus: IDEMPOTENCY_PENDING_STATUS, responseJson: IDEMPOTENCY_PENDING_BODY,
        seq: null, now: ctx.now(), ttlMs: pendingKeyTtlMs(this.invocationBudgetMs),
      }));
      if (!keyHeld) throw new IdempotencyRaceLost(ctx.accountId, key.key);
    }
    /** Hand the key back, once; the latch is cleared before the await, as the settle clears it. */
    const releaseKey = async (): Promise<void> => {
      if (!key || !keyHeld) return;
      keyHeld = false;
      await asTx(ctx).transaction(async (tx) => releasePendingIdempotencyKey(tx, {
        accountId: ctx.accountId, key: key.key, requestHash: key.requestHash,
      }));
    };

    try {
      // ── PASS 2 — THE PAID WORK, IN BOUNDED LANES ────────────────────────────────────────────
      //
      // A hand-rolled pool rather than `Promise.all` over the whole set, because the bound IS the
      // feature: `Promise.all(purchases.map(buy))` would put fifty model calls in flight at once
      // against a per-account rate limit and a single pooled connection, which is how an
      // acceleration becomes a 429 and a queue.
      //
      // `next` is read-and-incremented with no `await` between the two, so a lane cannot take a
      // sender another lane already has — the same single-threaded argument the `charged` increment
      // above relies on, stated once here because it is the load-bearing one.
      let next = 0;
      /**
       * THE FIRST THROW STOPS ADMISSION, AND EVERY LANE IS AWAITED BEFORE IT IS RE-RAISED. `buy`
       * catches the model's faults per sender; what reaches here is `this.store` rejecting or the
       * database going away. `Promise.all` rejects on the first error and leaves the other lanes
       * RUNNING — a transient storage fault would go on dequeuing and DEBITING while the caller
       * gets a 500 with no idempotency row: money moved for work nobody sees. So a fatal error
       * closes the queue (`fatal` checked before each dequeue; the read-modify-write of `next` has
       * no `await`), `allSettled` waits for mid-call lanes to land their verdicts, and the FIRST
       * error re-raises. Paid-for senders are still stored.
       */
      let fatal: unknown;
      const lanes = Math.max(1, Math.min(SUGGEST_LANES, purchases.length));
      await Promise.allSettled(Array.from({ length: lanes }, async () => {
        for (;;) {
          if (fatal !== undefined) return;
          const i = next++;
          const p = purchases[i];
          if (!p) return;
          try {
            await buy(p);
          } catch (err) {
            fatal ??= err ?? new Error("a suggestion lane failed with no error value");
            return;
          }
        }
      }));
      if (fatal !== undefined) throw fatal;

      // ── FLATTENED IN THE CALLER'S OWN ORDER ─────────────────────────────────────────────────
      for (let i = 0; i < senders.length; i++) {
        const a = answered[i];
        if (a) suggestions.push(a);
        const s = refused[i];
        if (s) skipped.push(s);
        stopped ??= stops[i];
        refusal ??= refusals[i];
      }

      if (stops.includes("out_of_credits")) {
        stopped = "out_of_credits";
        refusal = refusals.find((why) => why?.refusal === "quantity") ?? refusal;
      }

      const deferred = queuedForWorker.size > 0
        && stops.every((stop, index) => stop === undefined || queuedForWorker.has(index));

      // ── A RUN THAT PRODUCED NOTHING BECAUSE OF THE GATE IS NOT A SUCCESS ────────────────────
      //
      // `DraftingService` already decides these three answers and they are decided the same way
      // here: 503 for OUR fault (we do not bill for our outage), 409 for the account's own off
      // switch (fully funded; nothing they could buy would change it), 402 for an empty balance.
      // The condition is `suggestions.length === 0` rather than "the first refusal": a set where
      // eight senders were served and two ran out of credit is a 200 that says where it stopped,
      // because throwing there would discard eight results the account has already paid for.
      if (refusal && suggestions.length === 0 && !deferred) {
        // ONE PLACE DECIDES, for this call site and the drafting one — see `ai-refusal.ts`. It
        // writes the line naming the verdict and the reason (neither was logged anywhere before,
        // so a refusal could not be attributed at all), and it refuses to turn a `state` refusal
        // the account's own access view contradicts into a payment demand.
        await refuseAiSpend(
          { refusal: refusal.refusal, verdict: refusal.verdict, reason: refusal.reason },
          {
            event: "screener_suggest_refused",
            accountId: ctx.accountId,
            ...(this.access ? { access: this.access } : {}),
            unavailable: "AI suggestions are temporarily unavailable; please retry",
          },
        );
      }

      // WHAT IS LEFT, FROM THE LEDGER THE GATE READS. AFTER the loop, so it is the balance this run
      // left behind. No arithmetic: a client handed material to subtract `charged` from keeps a
      // shadow ledger that goes wrong on a renewal, a refund, an expiry or a second tab — and wrong
      // upward, claiming credits that are not there. A FAILED READ IS SILENCE, NOT ZERO: the run
      // has completed and its suggestions are paid for — a hiccup on a courtesy read must not turn
      // a purchase into an error or report an empty balance to a funded account. Absent means "no
      // answer", the same rule an unmetered deployment gives.
      let remainingCredits: number | undefined;
      if (this.remaining) {
        try {
          remainingCredits = await this.remaining(asTx(ctx), ctx.accountId);
        } catch (err) {
          suggestLog.warn("screener_suggest_balance_read_failed", {
            accountId: ctx.accountId, requestId: ctx.requestId, err,
          });
        }
      }

      const dto: ScreenerSuggestResult = {
        dryRun, requested: senders.length, quoted,
        ...(quotedCredits !== null ? { quotedCredits } : {}), charged,
        ...(dryRun && !automatic && quotedCredits !== null && pairs.length === quoted ? {
          quoteGrant: { pairs, proof: this.quoteProof(ctx.accountId, senders, pairs, quotedCredits) },
        } : {}),
        ...(stopped ? { stopped } : {}),
        ...(deferred ? { deferred: true } : {}),
        ...(typeof remainingCredits === "number" ? { remainingCredits } : {}),
        suggestions, skipped,
      };

      // THE ANSWER, SETTLED ONTO THE KEY. The latch is cleared first: a settle that loses or
      // faults never deletes a row that may now be another run's. LOST means another run's
      // answer is on the key (a same-body twin that outlived this claim's TTL, or an erasure's
      // stamp); the request replays whatever the key holds.
      if (key) {
        keyHeld = false;
        const settled = await asTx(ctx).transaction(async (tx) => settleIdempotencyKey(tx, {
          accountId: ctx.accountId, key: key.key, requestHash: key.requestHash,
          responseStatus: 200, responseJson: dto, seq: 0, now: ctx.now(),
        }));
        if (!settled) throw new IdempotencyRaceLost(ctx.accountId, key.key);
      }
      return dto;
    } finally {
      // ONE DOOR for the key: a fatal lane, a refusal or any throw above leaves through here.
      try {
        await releaseKey();
      } catch (err) {
        suggestLog.warn("screener_suggest_key_release_failed", {
          accountId: ctx.accountId, requestId: ctx.requestId, err,
        });
      }
    }
  }

  /** A deferred press can bypass the worker's watermark for the same held letter only. */
  private async workerRetryCandidates(ctx: ServiceContext, rows: readonly ScreenerRow[], gone: readonly string[]) {
    const settings = await readAccountSettings(asTx(ctx), ctx.accountId);
    const grant = settings?.autoSuggestAt;
    if (!(grant instanceof Date) || !Number.isFinite(grant.getTime())) return null;
    const cutline = resolveCutline({
      baselineAt: settings.screeningBaselineAt ?? null,
      dormancyDays: settings.dormancyDays ?? null,
      scope: settings.screeningScope ?? null,
      now: ctx.now(),
    });
    const sender = sql`lower(${messages.fromAddress})`;
    const { reps, d } = this.heldSenderReps(ctx, inArray(sender, rows.map((r) => r.fromAddress.toLowerCase())), gone, cutline);
    const eligible = await ctx.db.select({ id: messages.id, from: messages.fromAddress }).from(messages)
      .innerJoin(reps, and(eq(reps.messageId, messages.id), eq(reps.rank, 1))).where(and(
        eq(messages.accountId, ctx.accountId),
        inArray(messages.id, rows.map((r) => r.messageId)),
        sql`not ${screenerSuggestionExhausted(ctx.accountId, sql`${messages.id}`)}`,
        sql`not ${screenerSuggestedSenderExists(d, ctx.accountId, sender)}`,
        sql`(${reps.relay} = 1 or not ${senderIsDecidedSql(d, ctx.accountId, sender)})`,
        sql`not ${senderIsOwnSql(d, ctx.accountId, sender)}`,
        sql`(${senderHasHeldArrivalSql(d, ctx.accountId, sender, cutline, gone)}
          or ${senderIsActiveSql(d, ctx.accountId, sender, cutline, gone)})`,
        sql`exists (select 1 from ${messageInstances} copy where copy.message_id = ${messages.id})`,
      ));
    const correspondents = await correspondentsAmong(asTx(ctx), {
      accountId: ctx.accountId, senders: eligible.map((r) => r.from), references: "held",
    });
    const ids = new Set(eligible.filter((r) => !correspondents.has(r.from.trim().toLowerCase())).map((r) => r.id));
    return { grant, ids };
  }

  /**
   * WAIT FOR THE CALLER THAT HOLDS THIS MESSAGE TO FINISH, then read what they bought. Reached
   * only from `suggest`'s `inflight` branch — the spend gate has said, on a committed claim row,
   * that another caller is inside a model call for this message. It polls the STORE, not the
   * claim: the claim disappearing means the holder stopped, not succeeded (a model fault releases
   * it too), and what a caller can serve is a stored suggestion — which also covers the worker's
   * auto-suggest pass. A poll because `LISTEN`/`NOTIFY` is unavailable through a
   * transaction-pooling pooler; a bounded poll of an indexed point read is ~twenty reads worst
   * case, none in the common uncontended one.
   */
  private async awaitHeldSuggestion(
    ctx: ServiceContext, messageId: string, ohboxPolicy: OhboxPolicy, deadline: number,
  ): Promise<StoredAdvice | undefined> {
    // The budget is checked BEFORE the first sleep, so a request that has already spent it on an
    // earlier sender does exactly one read here and returns — not one read plus a pointless wait.
    for (;;) {
      const stored = await this.storedSuggestions(ctx, [messageId], ohboxPolicy);
      const found = stored.get(messageId);
      if (found) return found;
      if (Date.now() >= deadline) return undefined;
      await new Promise<void>((resolve) => { setTimeout(resolve, INFLIGHT_POLL_MS); });
    }
  }

  /**
   * ONE suggestion, in its own transaction — `storeScreenerSuggestion`, unchanged in behaviour.
   *
   * The body of this method moved to `@trafficflow/db` when the worker's always-on pass became a
   * second writer of these rows: the delete-then-insert, the provenance it is scoped to and the
   * per-message transaction are the row's definition, and the worker cannot reach this class. See
   * that module for the argument; this stays a method so the call sites above read the same.
   */
  private async store(
    ctx: ServiceContext, messageId: string, result: ClassifierResultLike, snapshot: ScreenerAdviceSnapshot, personalized: boolean, topic?: ScreenerTopic, filing?: ClassifierResultLike,
  ): Promise<string> {
    return storeScreenerSuggestion(asTx(ctx), {
      accountId: ctx.accountId,
      messageId,
      destination: result.destination,
      confidence: result.confidence,
      rationale: result.rationale,
      spam: result.spam,
      // Which fact capped it: the act writes no rule on the address from the crowd's cap.
      senderReason: storedSuggestionReason(result), snapshot, personalized,
      ...(topic ? { topic } : {}),
      ...(filing ? { filing: { ...filing, senderReason: storedSuggestionReason(filing) } } : {}),
    });
  }
}

/** Keep the recorded reason while checking old advice, without returning it on the wire. */
type SenderSignalRow = Pick<ScreenerRow, "messageId" | "fromAddress" | "fromName" | "subject" | "snippet" | "authVerdict" | "threadId">;

type StoredAdvice = NonNullable<ScreenerItem["aiSuggestion"]> & {
  senderReason: string | null;
  snapshot?: ScreenerAdviceSnapshot;
  review?: true;
  letter?: SenderSignalRow;
};

/** The classifier's answer, as much of it as this file stores: after `capSuggestion`, with its reason. */
interface ClassifierResultLike {
  destination: string;
  confidence: number;
  rationale: string;
  spam: boolean;
  reasonCode?: SenderReasonCode;
  advisory?: true;
}

/**
 * THE SENDER CHECK OVER A SET OF HELD ROWS, keyed by message. One call for the whole page or the
 * whole purchase, because `campaign` — one subject arriving from unrelated strangers — is a fact
 * about the SET and invisible to a check that sees one message at a time. The set is therefore
 * what the caller is looking at: the page a person is reading, or the senders a press named.
 */
export function senderSignalsByMessage(
  rows: readonly SenderSignalRow[], conversations: ReadonlyMap<string, ThreadAdmissionEvidence>,
  screening: ReadonlyMap<string, ScreeningEvidence>,
): Map<string, SenderSignals> {
  const signals = senderCheckAll(rows.map((r) => {
    const evidence = conversations.get(r.messageId);
    return {
      fromAddress: r.fromAddress,
      fromName: r.fromName,
      subject: r.subject,
      snippet: r.snippet,
      authVerdict: r.authVerdict,
      // THIS letter as the gate's thread arm would admit it (owner, 7 Dec 2026); thread membership alone is none.
      acceptedConversation: evidence ? { via: evidence.via } : null,
      conversation: r.threadId,
      screening: screening.get(r.messageId),
    };
  }));
  return new Map(rows.map((r, i) => [r.messageId, signals[i] as SenderSignals]));
}

/**
 * WHICH OF THESE LETTERS REPLY INTO A CONVERSATION THE PERSON ACCEPTED, as the gate's thread arm would
 * admit each of them (`correspondent.ts#heldLettersReplyingIntoAccepted`), read once for the set and
 * keyed by letter: the advice admits exactly those, and a sender's other mail inherits nothing.
 */
export async function conversationsOf(db: Tx, accountId: string, rows: readonly Pick<ScreenerRow, "messageId" | "threadId">[]): Promise<Map<string, ThreadAdmissionEvidence>> {
  const ids = rows.filter((r) => r.threadId != null).map((r) => r.messageId);
  if (ids.length === 0) return new Map();
  const rules = await makeDrizzleRepo(db).listRules(accountId);
  return heldLettersReplyingIntoAccepted(db, accountId, ids, rules);
}

/** Representatives that have not exhausted their automatic retries. */
async function representativesWithRetries(
  ctx: ServiceContext, rows: readonly ScreenerRow[],
): Promise<ReadonlySet<string>> {
  if (rows.length === 0) return new Set();
  const admitted = await ctx.db.select({ id: messages.id }).from(messages).where(and(
    eq(messages.accountId, ctx.accountId),
    inArray(messages.id, rows.map((r) => r.messageId)),
    sql`not ${screenerSuggestionExhausted(ctx.accountId, sql`${messages.id}`)}`,
  ));
  return new Set(admitted.map((m) => m.id));
}

/** Recheck stored advice with the same evidence policy as a fresh suggestion. */
function withSenderCheck(
  advice: StoredAdvice | null, signals: SenderSignals | undefined, ohboxPolicy: OhboxPolicy,
): ScreenerItem["aiSuggestion"] {
  if (!advice) return null;
  const { senderReason, snapshot, letter: _, review, ...shown } = advice;
  if (review || shown.failed || !signals) return shown;
  if (snapshot) {
    const reviewed = recheckScreenerSnapshot(snapshot, shown.rationale, signals, senderReason);
    return {
      ...reviewed,
      ...(advice.id ? { id: advice.id } : {}),
      ...(advice.learnedReason && reviewed.destination === shown.destination ? { learnedReason: advice.learnedReason } : {}),
    };
  }
  const proposal = {
    destination: shown.destination, confidence: shown.confidence,
    rationale: shown.rationale, spam: shown.spam,
  };
  const capped = capSuggestion(proposal, signals, senderReason);
  if (capped === proposal && !(signals.ownDomainDestination && shown.decision !== "yes")) return shown;
  return {
    ...screenerAdviceSnapshot(capped, signals, ohboxPolicy),
    rationale: capped.rationale,
    ...(advice.id ? { id: advice.id } : {}),
  };
}

/**
 * The sender set, or a 400 — {@link ScreenerService.suggest}'s only input.
 *
 * Everything unparseable lands here rather than in the loop below it, so there is exactly one
 * place where "we could not read what you asked for" is decided, and its answer is refusal.
 * Normalised to lowercase and deduped because the queue is keyed that way everywhere else in
 * this file — and because `["A@x.com", "a@x.com"]` priced as two senders would charge for one.
 */
function parseSenderSet(body: ScreenerSuggestBody): string[] {
  const raw = body?.senders;
  if (!Array.isArray(raw)) {
    throw new ServiceError("validation_failed", 400, "senders must be an array of sender addresses");
  }
  if (raw.length > MAX_SUGGEST_SENDERS) {
    // Refused, not truncated: a control that priced 401 must not silently buy 400.
    throw new ServiceError(
      "payload_too_large", 413,
      `senders must contain at most ${MAX_SUGGEST_SENDERS} addresses`,
    );
  }
  const out = new Set<string>();
  for (const s of raw) {
    if (typeof s !== "string") {
      throw new ServiceError("validation_failed", 400, "senders must be an array of sender addresses");
    }
    const trimmed = s.trim().toLowerCase();
    if (trimmed) out.add(trimmed);
  }
  if (out.size === 0) {
    throw new ServiceError("validation_failed", 400, "senders must name at least one sender");
  }
  return [...out];
}

function changedSuggestionQuote(): ServiceError {
  return new ServiceError("suggest_quote_changed", 409, "The waiting mail changed. Check the quote again.");
}

/**
 * The confirmed ceiling, or `null` for "no quote was shown". See {@link ScreenerSuggestBody.maxCredits}.
 */
function parseConfirmedCeiling(body: ScreenerSuggestBody): number | null {
  const raw = body?.maxCredits;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0) {
    throw new ServiceError(
      "validation_failed", 400, "maxCredits must be a non-negative whole number of credits",
    );
  }
  return raw;
}

/** Was this request the automatic batch? See {@link ScreenerSuggestBody.automatic}. */
function parseAutomatic(body: ScreenerSuggestBody): boolean {
  const raw = body?.automatic;
  if (raw === undefined || raw === false) return false;
  if (raw === true) return true;
  throw new ServiceError("validation_failed", 400, "automatic must be true or false");
}

/**
 * THE SENDER'S IDENTITY FACT ON THE ROW (`ScreenerItem.checked`): the newest marked held message's
 * brand, else the representative's own fact as the page computed it — so a NULL column never reads
 * as "nothing found". Advice stays scoped to its own letter. `list`: the address is one a list posts as.
 * Unmarked, a representative at a brand's own domain its provider did not confirm reads
 * `unverified`, named as the message's own line names it (`ownedSenderName`): said on the row, and
 * the signals and the advice are left exactly as they were. A held letter the gate keeps for want of
 * confirmation (`held`, mail 0176) says so whatever the representative's own verdict.
 */
function checkedOfSender(
  r: ScreenerRow, signals: SenderSignals | undefined, isList: boolean, claimsOnly: boolean,
): ScreenerItem["checked"] {
  const brand = r.markedBrand ?? signals?.impersonation?.brand ?? null;
  if (brand === null) {
    if (isRelayShare(r.fromAddress, r.fromName, r.subject, r.snippet)) return undefined;
    const owned = !r.held && asAuthVerdict(r.authVerdict) === "pass" ? undefined : ownedSenderName(r.fromAddress);
    return owned === undefined ? undefined : {
      reason: "unverified", brand: owned, domainShared: false, ...(isList ? { list: true as const } : {}),
      ...(r.held ? { held: true as const } : {}),
    };
  }
  return {
    reason: "impersonation", brand,
    domainShared: isSharedProviderDomain(senderDomainOf(r.fromAddress)),
    ...(isList ? { list: true as const } : {}),
    ...(claimsOnly ? { claimsOnly: true as const } : {}),
  };
}

/**
 * THE PAGE'S SENDERS WHOSE SCREEN-OUT FILES THEIR CLAIMS ALONE (`SenderCheckDTO.claimsOnly`, mail
 * 0150), as `applyScreenerDecision` chooses: a list address a person let in, with a claim held at the
 * gate in a mailbox a press reaches. A representative the check never reached counts by the claim
 * the page computed for it: the press checks it first.
 */
async function claimsAloneAmong(
  ctx: ServiceContext, rows: readonly ScreenerRow[], checked: Map<string, SenderSignals>, lists: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const marked = rows.filter((r) => lists.has(r.fromAddress.trim().toLowerCase())
    && (r.markedBrand != null || checked.get(r.messageId)?.impersonation));
  if (marked.length === 0) return new Set();
  const letIn = await readListAddressesLetIn(asTx(ctx), ctx.accountId, marked.map((r) => r.fromAddress.trim().toLowerCase()));
  if (letIn.size === 0) return new Set();
  const computed = marked.filter((r) => checked.get(r.messageId)?.impersonation).map((r) => r.messageId);
  const claim = computed.length === 0 ? sql`${messages.senderCheck} = 'impersonation'`
    : sql`(${messages.senderCheck} = 'impersonation' or (${messages.senderCheck} is null and ${inArray(messages.id, computed)}))`;
  const found = await ctx.db.select({ sender: messages.fromAddress }).from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .innerJoin(mailboxes, eq(mailboxes.id, messages.mailboxId))
    .where(and(
      eq(messages.accountId, ctx.accountId),
      inArray(sql`lower(${messages.fromAddress})`, [...letIn]),
      eq(folderState.desiredFolder, SCREENER_FOLDER),
      isNull(messages.deletedAt),
      claim,
      mailboxTakesPressSql({ status: mailboxes.status, erasureDoneAt: mailboxes.erasureDoneAt }),
    ));
  return new Set(found.map((f) => f.sender.trim().toLowerCase()));
}

/**
 * NO HOLDER COULD TAKE THE PRESS AT `mailboxId`, as the request `kind` it would travel as: the
 * refusal names whoever holds the mailbox, with the one decider's reason. Both doors' refusal.
 */
async function refusalAt(
  tx: Tx, accountId: string, mailboxId: string, kind: "screener.decide" | "message.move",
): Promise<OrganizedElsewhereError> {
  const e = await readRequestEligibility(tx, accountId, mailboxId, capabilityForKind(kind));
  return new OrganizedElsewhereError(mailboxId, e?.by ?? { kind: null, name: null, since: null }, requestRefusalReason(e));
}

/**
 * A row, plus whatever suggestion is on record for it. No I/O, and nothing to spend.
 *
 * It used to drop two facts the row already carried: `mailboxId`, so no client could say which of
 * the account's addresses a stranger wrote to, and `fromName`, the display name the sender
 * asserted — screening signal the sheet renders where it has it. Both are selected by
 * `HELD_COLUMNS` and were thrown away here, which is why the gap was invisible from every surface.
 */
function toItem(
  r: ScreenerRow, aiSuggestion: ScreenerItem["aiSuggestion"], checked?: ScreenerItem["checked"],
): ScreenerItem {
  return {
    ...(checked ? { checked } : {}),
    id: r.messageId,
    messageId: r.messageId,
    mailboxId: r.mailboxId,
    threadId: r.threadId,
    sender: { name: cleanDisplayName(r.fromName) || null, address: r.fromAddress },
    subject: r.subject,
    snippet: r.snippet,
    // The instant the row sorted by: an undated message says when it arrived, never its write time.
    receivedAt: (r.date ?? r.sortAt).toISOString(),
    aiSuggestion,
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function makeScreenerService(deps: ScreenerSuggestDeps): ScreenerService {
  return new ScreenerService(deps);
}

/** Attach the mailbox's own evidence before interpreting a stored or newly bought verdict. */
export async function markCorrespondents(
  db: Tx,
  accountId: string,
  rows: readonly { messageId: string; fromAddress: string; fromName?: string | null; subject?: string; snippet?: string; markedBrand?: string | null }[],
  checked: ReadonlyMap<string, SenderSignals>,
): Promise<ReadonlySet<string>> {
  if (rows.length === 0) return new Set();
  const senders = [...new Set(rows.map((row) => row.fromAddress.trim().toLowerCase()))];
  const found = await correspondentsAmong(db, { accountId, senders, references: "held" });
  const lists = new Set((await readListAddresses(db, accountId, senders)).keys());
  for (const row of rows) {
    const sender = row.fromAddress.trim().toLowerCase();
    if (isRelayShare(row.fromAddress, row.fromName, row.subject, row.snippet)) continue;
    const evidence = found.get(sender);
    const signals = checked.get(row.messageId);
    if (!evidence || !signals || signals.auth === "fail") continue;
    const claim = signals.impersonation || signals.billingImpersonation;
    // A quoted Sent ID alone proves neither the claimant nor anyone else's post to a mailing list.
    if (claim && !evidence.named) continue;
    if (lists.has(sender) && (claim || row.markedBrand != null ||
      (row.markedBrand === undefined && await hasHeldListClaim(db, accountId, sender)))) continue;
    signals.correspondent = { sentAt: evidence.sentAt.toISOString() };
    signals.reasonCode = "correspondent";
  }
  return lists;
}

// Sync reads a single advised letter. Queue and purchase callers already carry the held sender's mark.
async function hasHeldListClaim(db: Tx, accountId: string, sender: string): Promise<boolean> {
  const d = dialect(db);
  const gone = await readGoneMailboxIds(db, accountId);
  const [marked] = await db.select({ id: messages.id }).from(messages)
    .innerJoin(folderState, eq(folderState.messageId, messages.id))
    .where(and(
      eq(messages.accountId, accountId),
      d.name === "pg" ? eq(folderState.accountId, accountId) : undefined,
      eq(folderState.desiredFolder, "ohmail/Screener"),
      isNull(messages.deletedAt),
      notGoneSql(d, messages.mailboxId, gone),
      eq(sql`lower(${messages.fromAddress})`, sender),
      eq(messages.senderCheck, "impersonation"),
    )).limit(1);
  return marked !== undefined;
}
