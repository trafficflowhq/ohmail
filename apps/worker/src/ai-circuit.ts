import { ModelConsentWithdrawn, type SpendPort } from "@trafficflow/db";
import { ClassifierFaultError } from "@ohmail/organizer/classifier-fault";
import { ActionBudgetExpired } from "@ohmail/organizer/needs-action-pass";
import { AnthropicApiError, AnthropicTransportError, ModelDeclinedError } from "@trafficflow/core";
import type { ClassifierCallReport, WorkerClassifier } from "./config.js";
import type { AiCallOptions, ClassifierPort, ClassifierInput, ClassifierResult, Logger } from "@trafficflow/core";

/**
 * A classifier fault leaves the sync cursor pending for a free retry. A provider outage opens
 * the shared circuit and all mailboxes fall back to rules. An isolated repeat failure on one
 * message takes the pipeline's decline path so later mail can still use the model.
 */

/** Consecutive model faults before the circuit opens. */
export const DEFAULT_FAULT_THRESHOLD = 2;
/** First cooldown; doubles per consecutive trip. */
export const DEFAULT_COOLDOWN_MS = 60_000;
/** Ceiling for the cooldown — an outage must not park the AI for longer than this. */
export const DEFAULT_MAX_COOLDOWN_MS = 15 * 60_000;

/**
 * Re-exported so every existing consumer of this module keeps compiling. The definition moved to
 * a leaf module with no imports: `sync.ts` needs only the discriminator, and importing it from
 * here dragged the whole breaker into the sync loop's closure. See `classifier-fault.ts`.
 */
export { ClassifierFaultError } from "@ohmail/organizer/classifier-fault";

export interface ClassifierCircuitState {
  open: boolean;
  /** Consecutive faults since the last success. Reset to 0 by any success. */
  consecutiveFaults: number;
  /** How many times the circuit has opened in this process. */
  opens: number;
  /** When the current OPEN state stops withholding the port (epoch ms), or `null`. */
  retryAt: number | null;
  /**
   * When the circuit FIRST opened in its current unbroken run of trips, or `null` while it has never
   * opened since the last success. DIFFERENT from `retryAt` and from the newest trip: {@link cooldownMs}
   * doubles per consecutive trip and the breaker half-opens between them, so a provider down an hour has
   * tripped ~six times and the newest trip is minutes old — anything reading `retryAt` for "how long has
   * AI been unavailable" reads minutes for ever. Set on the trip that opens a CLOSED circuit, left alone
   * by every re-trip, cleared by {@link close}. Published on the worker heartbeat, the only evidence
   * outside this process that mail is being filed rules-only.
   */
  firstOpenedAt: Date | null;
  /**
   * When this process last saw the provider ANSWER, or `null` if it never has. `firstOpenedAt` being null
   * is two states in one value — the provider is fine, or this process has not asked yet — which a worker
   * that just replaced another cannot tell apart, and neither could the database it beats into, so a deploy
   * mid-outage read as a recovery and restarted the alert clock. This is the missing half: set by
   * {@link close} (called on every success, the one event meaning the provider responded). A replacement
   * worker publishes `null` until its first successful call, and the heartbeat writer keeps the inherited
   * outage until then.
   */
  lastSuccessAt: Date | null;
  /** The cooldown the NEXT trip will use. */
  cooldownMs: number;
}

export interface ClassifierCircuitOptions {
  faultThreshold?: number;
  cooldownMs?: number;
  maxCooldownMs?: number;
  now?: () => number;
  log?: Logger;
}

export interface ClassifierCircuit {
  /**
   * The classifier to use for THIS cycle: a counting wrapper while the circuit is closed or half-open,
   * `undefined` while open. Resolve it ONCE per cycle and pass the result in — never hold a wrapper across
   * the open transition, because a present-but-open classifier lets `pipeline.ts`'s `&&` chain reach the
   * spend, charge, and only then fail: one orphaned charge per message per cycle for the whole outage.
   * `mailboxId` names whose charge record a success clears, the SAME id passed to {@link meter}. The
   * auto-suggest pass omits it (it takes no metered port): its success clears nobody's record and its
   * refusal or decline refunds nobody's. A candidate's mailbox there would let its success clear that
   * mailbox's open ingest charge, which a later trip could then not refund.
   */
  port(mailboxId?: string): ClassifierPort | undefined;
  /**
   * Wrap this mailbox's spend port so the circuit learns which ledger attempt it charged.
   *
   * The wrapper only OBSERVES: it forwards the call unchanged and records the attempt when the
   * answer says this call moved money. `attempt` is what a reversal must name, and the port
   * carries it precisely because there is no in-process marker to consult across a hop.
   */
  meter(mailboxId: string, port: SpendPort): SpendPort;
  state(): ClassifierCircuitState;
}

/** One open charge this process made and has not yet seen delivered. */
interface OpenCharge {
  port: SpendPort;
  accountId: string;
  /** The BARE key, which a release must carry — the claim is per work, not per attempt. */
  attemptKey: string;
  /** What the port said it charged. A reversal names this and never the key. */
  attempt: string;
}

/** Label the failure for the log. An unfamiliar outcome still counts toward recovery by rules. */
function faultOutcome(code: number | null | undefined): string {
  if (code === undefined) return "unknown";
  if (code === null || code === 408) return "transport";
  if (code === 401 || code === 403) return "auth";
  if (code === 429) return "rate_limit";
  if (code >= 500 && code < 600) return "server";
  if (code >= 400 && code < 500) return "request";
  return "invalid_response";
}

export function makeClassifierCircuit(
  inner: WorkerClassifier,
  opts: ClassifierCircuitOptions = {},
): ClassifierCircuit {
  const threshold = Math.max(1, opts.faultThreshold ?? DEFAULT_FAULT_THRESHOLD);
  const baseCooldown = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const maxCooldown = opts.maxCooldownMs ?? DEFAULT_MAX_COOLDOWN_MS;
  const now = opts.now ?? (() => Date.now());
  const log = opts.log;

  let consecutiveFaults = 0;
  let opens = 0;
  let retryAt: number | null = null;
  let firstOpenedAt: Date | null = null;
  let lastSuccessAt: Date | null = null;
  let cooldownMs = baseCooldown;
  /** mailboxId → the attempt this process charged and has not seen delivered or refunded. */
  const openCharges = new Map<string, OpenCharge>();
  // Sync retries one pending message per mailbox. Another mailbox's success resets only the
  // provider streak. Remember whether either attempt incurred usage, even across a free retry.
  const pendingFaults = new Map<string, { attemptKey: string; billed: boolean }>();

  function refundCharge(mailboxId: string, charge: OpenCharge, reason: string): void {
    openCharges.delete(mailboxId);
    // Best effort. The ledger enforces one reversal per charged attempt.
    void charge.port.release(charge.accountId, {
      action: "classify_ingest", attemptKey: charge.attemptKey,
      refund: true, attempt: charge.attempt, meta: { mailboxId, reason },
    });
  }

  /**
   * Refund the charges the abandonment of the AI branch has just orphaned.
   *
   * `"every"` is the trip's scope, the whole provider; a refusal or a decline names its mailbox.
   * The scope is stated, never an absent id: an absent one used to read as every mailbox.
   */
  function refundOpenCharges(reason: string, scope: "every" | { mailboxId: string }): void {
    for (const [mailboxId, charge] of openCharges) {
      if (scope !== "every" && mailboxId !== scope.mailboxId) continue;
      refundCharge(mailboxId, charge, reason);
      log?.warn("classify_charge_refunded", { mailboxId, attempt: charge.attempt, reason });
    }
  }

  /**
   * One message's refusal or decline: THIS wrapper's mailbox charge, and nothing when it has none.
   * A wrapper with no mailbox (the auto-suggest pass) spends through the bare gate, never
   * {@link ClassifierCircuit.meter}, so no open charge here is its own to return.
   */
  function refundOwnCharge(reason: string, mailboxId: string | undefined): void {
    if (mailboxId !== undefined) refundOpenCharges(reason, { mailboxId });
  }

  function trip(): void {
    pendingFaults.clear();
    opens++;
    retryAt = now() + cooldownMs;
    // ONLY on the trip that opens a CLOSED circuit. A re-trip after a failed probe is the SAME
    // outage continuing, and moving the stamp there would reset the age on every cooldown — so
    // the one figure that says how long mail has been degraded would never exceed one cooldown,
    // and the ten-minute rule built on it could never fire during the outage it is written for.
    firstOpenedAt ??= new Date(now());
    log?.error("classifier_circuit_open", {
      consecutiveFaults, opens, cooldownMs, retryAt,
      reason: "consecutive model faults — degrading to RULES-ONLY routing; mail keeps flowing",
    });
    // The AI branch is now abandoned for every message in flight, so the charges those messages
    // made bought nothing and never will. This is the ONLY moment at which that becomes true.
    refundOpenCharges("classifier_circuit_open", "every");
    cooldownMs = Math.min(cooldownMs * 2, maxCooldown);
  }

  function close(): void {
    if (retryAt !== null || consecutiveFaults > 0) {
      log?.info("classifier_circuit_closed", { opens, reason: "a probe succeeded" });
    }
    consecutiveFaults = 0;
    retryAt = null;
    // The provider answered — the run of trips is over and the next open starts a new age. The
    // stamp below records that this process has had an answer AT ALL, which is what tells a
    // reader that its closed circuit is health rather than inexperience.
    firstOpenedAt = null;
    // THE SAME CLOCK THE TRIP USES. `firstOpenedAt` is stamped from the injected `now()` and
    // this was stamped from the machine's, so a test that advances its own clock produced two
    // times that cannot be compared — and in production a host whose clock steps could record a
    // success that precedes the outage it ended. One clock, or the pair means nothing.
    lastSuccessAt = new Date(now());
    cooldownMs = baseCooldown;
  }

  /**
   * ONE counting wrapper around ONE question — used for BOTH methods of the port. `screen` was not
   * forwarded while the only caller was the routing pipeline, and an absent method is not a compile error:
   * `ClassifierPort.screen` is optional, so a consumer falls back to `classify`, whose answer for a
   * first-contact sender is `ohmail/Screener` ("hold") — a caller getting the fallback pays full price for
   * advice that says nothing. The auto-suggest pass is that caller, so `screen` is forwarded through the
   * same breaker (a screening fault is the same endpoint and key; counting it elsewhere gives one outage
   * two thresholds). Forwarded ONLY when `inner` implements it, so the wrapper never claims a capability
   * the real classifier lacks.
   */
  async function guard<Input, Result>(
    mailboxId: string | undefined,
    ask: (input: Input, call?: AiCallOptions) => Promise<Result>, input: Input,
    call?: AiCallOptions, ingestAttemptKey?: string,
  ): Promise<Result> {
    let result: Result;
    const invoke = () => call ? ask(input, call) : ask(input);
    const report: ClassifierCallReport = {};
    try {
      result = await (inner.providerCalls ? inner.providerCalls.run(report, invoke) : invoke());
    } catch (err) {
      // A retry can stop locally after an earlier attempt received an error response.
      if (err instanceof ActionBudgetExpired || err instanceof ModelConsentWithdrawn) throw err;
      const code = err instanceof AnthropicApiError ? err.status
        : err instanceof AnthropicTransportError ? null : report.status;
      // A 413 belongs to this message. A 400 can mean the shared account is out of credit.
      const decline = err instanceof ModelDeclinedError ? err
        : code === 413 ? new ModelDeclinedError("refusal", "request_too_large") : undefined;
      if (decline) {
        if (mailboxId !== undefined && ingestAttemptKey !== undefined) pendingFaults.delete(mailboxId);
        log?.info("classifier_declined", {
          mailboxId, stopReason: decline.stopReason, refusalCategory: decline.refusalCategory, consecutiveFaults,
        });
        refundOwnCharge("classifier_declined", mailboxId);
        throw decline;
      }
      // Count every provider failure. A trip or failed probe always takes precedence over
      // the single-message fallback, even when the same message failed both times.
      consecutiveFaults++;
      const outcome = faultOutcome(code);
      const fields = { outcome, code: code ?? null };
      // Rate limits and authentication failures say nothing about this input. A particular
      // message can still cause a self-hosted provider to crash or time out.
      const providerOnly = outcome === "rate_limit" || outcome === "auth";
      if (!providerOnly && retryAt === null && consecutiveFaults < threshold
        && mailboxId !== undefined && ingestAttemptKey !== undefined) {
        const prior = pendingFaults.get(mailboxId);
        if (prior?.attemptKey === ingestAttemptKey) {
          pendingFaults.delete(mailboxId);
          const charge = openCharges.get(mailboxId);
          if (charge?.attemptKey === ingestAttemptKey) {
            if (prior.billed || report.billed) openCharges.delete(mailboxId);
            else refundCharge(mailboxId, charge, "classifier_message_declined");
          }
          log?.warn("classifier_message_declined", fields);
          throw new ModelDeclinedError("refusal", "repeated_failure");
        }
        pendingFaults.set(mailboxId, { attemptKey: ingestAttemptKey, billed: !!report.billed });
      }
      log?.warn("classifier_fault", { consecutiveFaults, threshold, ...fields });
      // A fault that lands while OPEN is a failed half-open probe: re-open with the longer
      // cooldown rather than counting toward a second threshold.
      if (retryAt !== null || consecutiveFaults >= threshold) trip();
      throw new ClassifierFaultError(err);
    }
    // Delivered. THIS mailbox's charge bought what it paid for, so drop its record — which is
    // what stops a later trip refunding work the customer actually received. Only its own: a
    // success here is no evidence at all about a charge another mailbox has open, and clearing
    // that one silently forfeits its refund.
    if (mailboxId !== undefined) {
      openCharges.delete(mailboxId);
      if (ingestAttemptKey !== undefined) pendingFaults.delete(mailboxId);
    }
    close();
    return result;
  }

  /**
   * The counting wrapper for one mailbox. Built per `port()` call — once per cycle per mailbox —
   * rather than held, for the reason `port()` documents: a wrapper kept across the open
   * transition charges every message and then fails it.
   */
  function wrapperFor(mailboxId: string | undefined): ClassifierPort {
    return {
      classify(input, call) {
        if (call?.ingestAttemptKey === undefined) return guard(mailboxId, inner.classify.bind(inner), input, call);
        const { ingestAttemptKey, ...options } = call;
        return guard(mailboxId, inner.classify.bind(inner), input, options, ingestAttemptKey);
      },
      ...(inner.rewriteScreener ? { rewriteScreener: (input, call) => guard(undefined, inner.rewriteScreener!.bind(inner), input, call) } : {}),
      ...(inner.screen
        ? {
          screen: (input: ClassifierInput, call?: AiCallOptions) =>
            guard(mailboxId, inner.screen!.bind(inner), input, call),
        }
        : {}),
    };
  }

  return {
    port(mailboxId?: string): ClassifierPort | undefined {
      if (retryAt === null) return wrapperFor(mailboxId);
      if (now() < retryAt) return undefined;
      // Cooldown elapsed: HALF-OPEN. Hand back the live wrapper so the next classify is a probe.
      // `retryAt` stays set until a success clears it, so a failing probe re-opens (with the
      // doubled cooldown) instead of being counted as an ordinary fault.
      log?.info("classifier_circuit_half_open", { opens, reason: "cooldown elapsed — probing" });
      return wrapperFor(mailboxId);
    },

    meter(mailboxId: string, port: SpendPort): SpendPort {
      return {
        ...port,
        async spend(accountId, action, attemptKey, meta) {
          const outcome = await port.spend(accountId, action, attemptKey, meta);
          if (outcome.verdict === "ok") {
            // Record it BEFORE the model runs. If the model then faults us into a trip, this is
            // the attempt whose money has to come back. Only `ok` — a `duplicate` charged
            // nothing, and reversing its attempt would hand back a charge for work that may
            // already have been delivered.
            openCharges.set(mailboxId, {
              port, accountId, attemptKey, attempt: outcome.attempt,
            });
          }
          return outcome;
        },
        async release(accountId, details) {
          const charge = openCharges.get(mailboxId);
          if (details.refund && charge?.attempt === details.attempt) openCharges.delete(mailboxId);
          return port.release(accountId, details);
        },
      };
    },

    state(): ClassifierCircuitState {
      return {
        open: retryAt !== null && now() < retryAt,
        consecutiveFaults, opens, retryAt, cooldownMs, firstOpenedAt, lastSuccessAt,
      };
    },
  };
}
