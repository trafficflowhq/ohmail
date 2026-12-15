import { readAiSpend } from "./monthly-ai.js";
import {
  AI_USAGE_LINES_PER_POST, AI_USAGE_LINES_PER_RELEASE, PLAN_HINT_PLANS, UNMETERED_ACCESS,
  type AccessLifecycle, type AccessLifecycleState, type AccessClosedReason, type AccessTrial, type ActionPrices,
  type TrialStorageCarry, type StorageNeed, type StorageOffer, type StorageOfferPlan, type StorageComparisonPlan, type StorageTold,
  type AccessReadOpts, type AccessRefusal, type AccessVerdict, type AiUsageLine, type EntitlementsPort,
  type ReleaseOutcome, type ReleaseReceipt, type UsageReceipt, type SpendAction, type SpendMeta, type SpendOutcome,
  type SpendRelease, type ReturnConfirmOutcome, type PlanHint, planHintOf, manageAddonOf, type ManageLinkChange, type PlaneOpsReading,
} from "./entitlements-port.js";
import { isAiRefusalReason } from "./ai-gate-port.js";
import { SPEND_ACTIONS, assertAttemptKey } from "./ledger-source.js";
import { parsePlaneOps } from "./plane-ops.js";

/**
 * The HTTP client of an entitlements program, implementing {@link EntitlementsPort} over that
 * program's wire contract v1. An operator who runs their own points `ENTITLEMENTS_URL` at it; a
 * host that sets nothing constructs none and is unmetered. The fault arm is the load-bearing
 * line: `access` sits on the mail path, so an unreachable program must not lock a paying customer
 * out of their own mail — a fault answers with the last verdict this process saw, and with none,
 * allow; refuse-when-unsure turns one outage into every inbox going dark. And a 200 nobody can
 * parse is a FAULT, not an allow — that would be silent unmetering: an unrecognised 200 is
 * reported by name with the offending field and then takes the fault path.
 */

/**
 * THE BUDGET ON EVERY CALL, AND ITS ORIGIN — a stated budget, not a ceiling somebody liked.
 * Measured 2026-09-13 with the program beside its own database: `/v1/access` p50 0.34 s, max
 * 0.39 s, p95 291 ms in production. Five seconds is about twelve times that, and no more, because
 * `screener-service.ts` subtracts it from the admission window. The 3 000 ms it replaces was the
 * program's OWN p50 across an ocean: it fired on each spend, the verdict read `fault`, the route
 * answered 503 — and the program completed that spend seconds later and CHARGED for it. One
 * number for every path, because no path is slow now.
 */
export const ENTITLEMENTS_CALL_BUDGET_MS = 5_000;

/** The program's paths — a closed union, so `post` cannot be sent one nobody has priced. */
export type EntitlementsPath =
  | "/v1/access" | "/v1/spend" | "/v1/spend/quote" | "/v1/spend/release" | "/v1/manage-link" | "/v1/account/release"
  | "/v1/checkout/confirm" | "/v1/usage" | "/v1/ops";

/**
 * A STATUS THE PROGRAM NEVER ANSWERS: the wire contract has no 429 on any path, so a hop in front of
 * the program (the platform's edge) answered it, and the program did not see the call (2026-11-10).
 */
export const EDGE_THROTTLE_STATUS = 429;

/**
 * ONE RETRY AFTER AN EDGE 429, inside the call's own budget: a full-jitter pause in
 * [`minDelayMs`, `maxDelayMs`), and only while `roomMs` of the budget is left after it, about 2.5
 * times the worst `/v1/access` sample (390 ms). Retry-After is not read.
 */
export const EDGE_THROTTLE_RETRY = { minDelayMs: 250, maxDelayMs: 1_000, roomMs: 1_000 } as const;

/** The two reads a 429 is asked again on. Every other path spends, records usage, mints or writes. */
const RETRIED_ON_THROTTLE: ReadonlySet<EntitlementsPath> = new Set<EntitlementsPath>(["/v1/access", "/v1/ops"]);

/** A whole pause in [min, max): a random source answering outside [0, 1), or NaN, cannot widen it. */
function throttlePause(r: number): number {
  const { minDelayMs: min, maxDelayMs: max } = EDGE_THROTTLE_RETRY;
  const step = Math.floor((Number.isFinite(r) ? r : 0) * (max - min));
  return min + Math.min(max - min - 1, Math.max(0, step));
}

/** How long an `access` verdict is reused before it is re-read. */
export const ACCESS_TTL_MS = 60_000;

/**
 * How long a FAILED access read answers for its account before this process asks again: one
 * call budget. On 2026-09-25 the program finished a timed-out burst 5.2-6.1 s after it began, so
 * a call one budget after the timeout lands behind that backlog, not in it. The held answer is
 * the fault arm's own (last verdict, else allow); `fresh` reads are never held.
 */
export const ACCESS_FAULT_HOLD_MS = ENTITLEMENTS_CALL_BUDGET_MS;

/**
 * How long a REFUSAL is reused before it is asked again: five seconds, where an allow keeps
 * {@link ACCESS_TTL_MS}. A fault is held; a refusal is re-asked, because the person may have just
 * paid, and a minute-old refusal kept a paid account's mail unorganized and its wall up. At most one
 * call per account per five seconds while refused, and only when something asks — concurrent askers
 * share the call in flight. Never longer than the allow's own TTL.
 */
export const ACCESS_REFUSED_TTL_MS = 5_000;

/**
 * How old a held ALLOW a READ route may answer on while it is re-read behind it: ten minutes. A
 * read route writes and spends nothing, and the refresh it starts is the answer every later
 * request reads, so a refusal reaches the next one. A longer gap is a new session, and its first
 * read asks first, so an account that moved meets the wall at once. On 2026-09-25 the first read
 * after the 60 s TTL waited ~500 ms on the program; a held refusal is never served this way.
 */
export const ACCESS_STALE_ALLOW_MS = 10 * 60_000;

/**
 * The account `/health` asks about when no real access read has carried the price card yet. The
 * nil uuid names nobody, and the program's answer for an unknown account writes nothing (no
 * manage link is minted for it), so the probe reads the card and moves no state.
 */
export const PRICE_PROBE_ACCOUNT = "00000000-0000-0000-0000-000000000000";

/** How long `/health` waits for that probe. Past it the reading is `unpriced`, never a stall. */
export const PRICE_PROBE_BUDGET_MS = 1_500;

/** The client, plus the one reading `/health` publishes about it. */
export type EntitlementsClient = EntitlementsPort & {
  /** `plane` once any access answer carried a readable card, else `unpriced`. Never throws. */
  aiPricing(): Promise<"plane" | "unpriced">;
  readOps(): Promise<PlaneOpsReading>;
};

/** The slice of `fetch` this client needs — injectable so no test opens a socket. */
export type EntitlementsFetch = (url: string, init: {
  method: "POST";
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}) => Promise<{ status: number; json(): Promise<unknown> }>;

/**
 * USAGE THE PROGRAM DID NOT SAY IT RECORDED: a 200 without `usageRecorded` (an older program
 * drops the field silently, and this is the only reading of that), or lines this client would
 * not send (another account's, or more than one release carries). Counts only.
 */
export interface UsageUnrecorded {
  path: "/v1/spend/release" | "/v1/usage";
  lines: number;
  why: "no_usage_recorded_field" | "not_sent";
}

/** A drift between the two sides, named. `field` is what could not be read, never a value. */
export interface ContractFault {
  path: string;
  status: number;
  /** The field that failed to parse, or `"body"` when the whole shape was wrong. */
  field: string;
  /** The failure was confined to an optional block and the access verdict was kept. */
  verdictKept?: true;
}

/**
 * A CALL THE PROGRAM DID NOT ANSWER 200 TO — the outage half, beside {@link ContractFault}'s
 * drift half. `status` is null when nothing arrived inside the budget. Never a body, never an
 * account: an outage is every account at once, and one more identifier in a log answers nothing.
 */
export interface CallFault {
  path: string;
  status: number | null;
  elapsedMs: number;
  /** What bounded it, so a reader can tell a slow program from a refusing one. */
  budgetMs: number;
  /**
   * No request was waiting on the call when it faulted: a refresh started behind a response. A
   * missing answer there can be the host freezing the work rather than the program, and it
   * refused nobody (the held verdict answered).
   */
  outlivedRequest: boolean;
  /** How many times the call was sent: 1, or 2 when an edge 429 on a read was asked again. */
  attempts: number;
}

/** The named opt-out for {@link EntitlementsClientConfig.onCallFault}: logged, never counted. */
export const CALL_FAULT_UNRECORDED = "unrecorded";

export interface EntitlementsClientConfig {
  /** `ENTITLEMENTS_URL` — the program's origin. A trailing slash is normalized. */
  baseUrl: string;
  /** `BILLING_PLANE_SECRET` — the program's own bearer, presented on every call. */
  secret: string;
  /** Production leaves this absent (global `fetch`); every test injects one. */
  fetchImpl?: EntitlementsFetch;
  /** Test-only, per path. Production states nothing and takes the measured budgets above. */
  budgetsMs?: Partial<Record<EntitlementsPath, number>>;
  /** Test-only, like `budgetsMs`: the retry's jitter. Production takes `Math.random`. */
  random?: () => number;
  ttlMs?: number;
  now?: () => number;
  /**
   * Where a contract drift goes. Absent ⇒ `console.warn`. A client that degraded silently is one
   * nobody can debug when "metering stopped applying" arrives as a finance question.
   */
  onContractFault?: (f: ContractFault) => void;
  /**
   * Where an outage goes — REQUIRED, so a host that records no fault row says so by name
   * (`"unrecorded"`: the call is logged by `console.warn` and counted nowhere). An optional hook
   * let four of five host compositions write no row, and a fault nobody counts reads as none.
   *
   * AWAITED, because a host that writes a row here is serverless and is killed the moment it
   * answers — a floating promise would record nothing on the one platform the row exists for.
   * It may not throw; if it does, the answer is unchanged and the report is dropped.
   */
  onCallFault: ((f: CallFault) => void | Promise<void>) | typeof CALL_FAULT_UNRECORDED;
  /** Where {@link UsageUnrecorded} goes. Absent ⇒ `console.warn` naming `usage_not_recorded`. */
  onUsageUnrecorded?: (f: UsageUnrecorded) => void;
  /**
   * The host's keep-alive for work that runs after the response (the serverless platform's
   * `waitUntil`). A host that freezes an instance once it answers MUST pass it: the refresh behind
   * a read route is otherwise frozen, and its abort fires on thaw as a timeout the program never
   * caused. Absent on a host that stays alive, where the work runs on.
   */
  waitUntil?: (work: Promise<unknown>) => void;
}

/**
 * One `/v1/access` call in flight: when it began (an `askedAfter` read reuses only a call begun
 * since), and whether any request waits on it (a fault on one nobody waited on outlived it).
 */
interface Flight {
  call: Promise<AccessVerdict | null>;
  startedAt: number;
  waited: boolean;
}

/** One completed exchange, or the fact that there was not one. */
interface Exchange {
  status: number;
  body: unknown;
  bodyIsJson: boolean;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  (typeof v === "object" && v !== null && !Array.isArray(v)) ? v as Record<string, unknown> : null;

/** The program's reasons, reduced to the open app's refusal codes. */
function refusalOf(reason: unknown): AccessRefusal {
  return reason === "suspended" ? "suspended" : "payment_required";
}

const LIFECYCLE_STATES: ReadonlySet<string> =
  new Set<AccessLifecycleState>(["trialing", "grace", "past_due", "active", "closed", "erased"]);
const CLOSED_REASONS: ReadonlySet<string> =
  new Set<AccessClosedReason>(["trial_ended", "canceled", "unpaid", "suspended"]);

/**
 * The `lifecycle` block, or `null` for an old program that sends none (= today's behaviour), or
 * the field that could not be read. Two refusals are the contract's own: an unknown `state` (a
 * word no surface here has a sentence for), and `closed`/`erased` beside `syncEnabled: true` —
 * the one property the joint truth table pins, so a body breaking it is a drift between the two
 * programs, never a verdict. Both go through the EXISTING fault arm: last verdict else allow,
 * NEVER a lockout invented from a drift.
 */
function lifecycleOf(raw: unknown, syncEnabled: boolean): AccessLifecycle | null | { bad: string } {
  if (raw === undefined || raw === null) return null;
  const l = obj(raw);
  if (!l) return { bad: "lifecycle" };
  if (typeof l.state !== "string" || !LIFECYCLE_STATES.has(l.state)) return { bad: "lifecycle.state" };
  if ((l.state === "closed" || l.state === "erased") && syncEnabled) return { bad: "lifecycle.state" };
  const reason = l.closedReason ?? null;
  if (reason !== null && (typeof reason !== "string" || !CLOSED_REASONS.has(reason))) {
    return { bad: "lifecycle.closedReason" };
  }
  if (typeof l.formerlyPaid !== "boolean") return { bad: "lifecycle.formerlyPaid" };
  const iso = (field: string): string | null | { bad: string } => {
    const v = l[field] ?? null;
    return v === null || typeof v === "string" ? v : { bad: `lifecycle.${field}` };
  };
  const read: Partial<Record<
    "trialEndsAt" | "graceUntil" | "closedAt" | "erasureAt" | "erasedAt" | "lifecycleEpoch",
    string | null
  >> = {};
  for (const field of [
    "trialEndsAt", "graceUntil", "closedAt", "erasureAt", "erasedAt", "lifecycleEpoch",
  ] as const) {
    const v = iso(field);
    if (typeof v === "object" && v !== null) return v;
    read[field] = v;
  }
  return {
    state: l.state as AccessLifecycleState,
    closedReason: (reason as AccessClosedReason | null),
    trialEndsAt: read.trialEndsAt ?? null,
    graceUntil: read.graceUntil ?? null,
    closedAt: read.closedAt ?? null,
    erasureAt: read.erasureAt ?? null,
    erasedAt: read.erasedAt ?? null,
    formerlyPaid: l.formerlyPaid,
    // The program's erasure floor. A program that sends none states none: the field is dropped
    // rather than carried as a null, so "absent" reads the same here as it does on the wire.
    ...(read.lifecycleEpoch != null ? { lifecycleEpoch: read.lifecycleEpoch } : {}),
  };
}

/**
 * The `trial` object, read FIELD BY FIELD and never a refusal: unlike the block above it carries no
 * fact the wall decides on, so a field that is missing, null or of the wrong type is absent, and an
 * object with neither field is no object. The verdict then reads as if the program sent none.
 */
function trialOf(raw: unknown): AccessTrial | null {
  const t = obj(raw);
  if (!t) return null;
  const startedAt = typeof t.startedAt === "string" && Number.isFinite(Date.parse(t.startedAt))
    ? t.startedAt : undefined;
  const cancelScheduled = typeof t.cancelScheduled === "boolean" ? t.cancelScheduled : undefined;
  if (startedAt === undefined && cancelScheduled === undefined) return null;
  return {
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(cancelScheduled !== undefined ? { cancelScheduled } : {}),
  };
}

/**
 * THE `access` ANSWER — the full entitlement, from which the open side derives what it needs.
 * The refusal is `syncEnabled === false`: the program deliberately does not send an ok/refused
 * pair, because `reason`, `syncEnabled` and `canAddMailbox` are three different questions.
 *
 * Returns the field that failed when it cannot read one, so the drift is nameable.
 */
function verdictOf(body: unknown): AccessVerdict | { bad: string } {
  const b = obj(body);
  if (!b) return { bad: "body" };
  const e = obj(b.entitlements);
  if (!e) return { bad: "entitlements" };
  if (typeof e.syncEnabled !== "boolean") return { bad: "entitlements.syncEnabled" };
  if (typeof e.canAddMailbox !== "boolean") return { bad: "entitlements.canAddMailbox" };
  if (typeof e.aiEnabled !== "boolean") return { bad: "entitlements.aiEnabled" };

  // The lifecycle rides BOTH arms below, so it is read before either returns; a block that
  // cannot be read refuses the WHOLE body — reading the verdict while dropping the block would
  // hand a locked screen no dates to render, silently.
  const lifecycle = lifecycleOf(b.lifecycle, e.syncEnabled);
  if (lifecycle !== null && "bad" in lifecycle) return lifecycle;
  const trial = trialOf(b.trial);

  const url = typeof b.manageUrl === "string" && b.manageUrl.length > 0 ? b.manageUrl : undefined;
  if (!e.syncEnabled) {
    // The plane's empty lifecycle also reads "closed". A dated closure, erasure or
    // past payment takes precedence over the no-subscription reason.
    const needsPlan = e.reason === "no_subscription" && (
      lifecycle === null || (lifecycle.state === "closed" && lifecycle.closedReason === null
        && lifecycle.closedAt === null && lifecycle.erasedAt === null && !lifecycle.formerlyPaid)
    );
    return {
      ok: false, reason: refusalOf(e.reason),
      ...(needsPlan ? { needsPlan: true as const } : {}),
      ...(needsPlan && b.signupUncommitted === true && lifecycle && !trial
        && lifecycle.trialEndsAt === null && lifecycle.graceUntil === null && lifecycle.erasureAt === null
        ? { signupUncommitted: true as const } : {}),
      ...(url ? { manageUrl: url } : {}),
      ...(lifecycle ? { lifecycle } : {}),
      ...(trial ? { trial } : {}),
    };
  }
  const num = (v: unknown, field: string): number | null | { bad: string } =>
    v === null ? null : typeof v === "number" ? v : { bad: field };
  const mailboxes = num(e.mailboxLimit, "entitlements.mailboxLimit");
  if (typeof mailboxes === "object" && mailboxes !== null) return mailboxes;
  const storageBytes = num(e.storageBytesLimit, "entitlements.storageBytesLimit");
  if (typeof storageBytes === "object" && storageBytes !== null) return storageBytes;
  return {
    ok: true,
    limits: {
      mailboxes, storageBytes, canAddMailbox: e.canAddMailbox, aiEnabled: e.aiEnabled,
    },
    ...(lifecycle ? { lifecycle } : {}),
    ...(trial ? { trial } : {}),
  };
}

/**
 * The `prices` block: every call site this client spends on, each a non-negative integer.
 * Absent or null is an older program — unpriced, not a drift. A block that is there and cannot
 * be read is a drift, named, and reads as unpriced: a price nobody can read sells nothing, and it
 * must never cost the account its access verdict.
 */
function pricesOf(raw: unknown): ActionPrices | null | { bad: string } {
  if (raw === undefined || raw === null) return null;
  const p = obj(raw);
  if (!p) return { bad: "prices" };
  const card = {} as ActionPrices;
  for (const action of Object.keys(SPEND_ACTIONS) as (keyof ActionPrices)[]) {
    const v = p[action];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) return { bad: `prices.${action}` };
    card[action] = v;
  }
  return card;
}

/**
 * The `trialStorage` block: absent or null is no carry. One that cannot be read is a drift, named,
 * and reads as no carry; the limit beside it already holds the floor, so the verdict stands.
 */
function trialStorageOf(raw: unknown): TrialStorageCarry | null | { bad: string } {
  if (raw === undefined || raw === null) return null;
  const t = obj(raw);
  if (!t) return { bad: "trialStorage" };
  const limit = t.planBytesLimit;
  if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0) return { bad: "trialStorage.planBytesLimit" };
  const until = t.until ?? null;
  if (until !== null && (typeof until !== "string" || !Number.isFinite(Date.parse(until)))) {
    return { bad: "trialStorage.until" };
  }
  return { planBytesLimit: limit, until };
}

/** A whole count of bytes, letters, units or minor currency units. */
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const isPlan = (v: unknown): v is StorageOfferPlan["plan"] => (PLAN_HINT_PLANS as readonly unknown[]).includes(v);
/** A reason the program names in one lower-case word; free text never reaches a screen. */
const REASON_WORD = /^[a-z][a-z_]{0,31}$/;

/** An older or unreadable comparison leaves the account's change quote available. */
function storageComparisonOf(raw: unknown): StorageComparisonPlan[] | undefined {
  if (!Array.isArray(raw) || raw.length > PLAN_HINT_PLANS.length) return undefined;
  const plans: StorageComparisonPlan[] = [];
  for (const item of raw) {
    const plan = obj(item);
    if (!plan || !isPlan(plan.plan) || plans.some((p) => p.plan === plan.plan) || !isCount(plan.mailboxes)
      || !isCount(plan.storageBytes) || !isCount(plan.setupSuggestions) || !isCount(plan.monthlyCredits)) return undefined;
    const prices = obj(plan.pricesMinor);
    if (!prices) return undefined;
    const { month, year } = prices;
    if ((month === undefined && year === undefined) || (month !== undefined && !isCount(month))
      || (year !== undefined && !isCount(year))) return undefined;
    plans.push({
      plan: plan.plan, mailboxes: plan.mailboxes, storageBytes: plan.storageBytes,
      setupSuggestions: plan.setupSuggestions, monthlyCredits: plan.monthlyCredits,
      pricesMinor: { ...(month === undefined ? {} : { month }), ...(year === undefined ? {} : { year }) },
    });
  }
  return plans;
}

/** The setup pool while it holds credits; spent, expired, absent or unreadable is none. */
function setupPoolOf(raw: unknown): { remaining: number; expiresAt: string | null } | null {
  const o = obj(raw);
  if (!o || !isCount(o.remaining) || o.remaining === 0) return null;
  const at = o.expiresAt;
  return { remaining: o.remaining, expiresAt: typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : null };
}

/**
 * The `storageOffer` block, read field by field: absent or null is no offer. One that cannot be read
 * is a drift, named, and reads as no offer; the verdict stands, and no price is ever guessed.
 */
function storageOfferOf(raw: unknown): StorageOffer | null | { bad: string } {
  if (raw === undefined || raw === null) return null;
  const o = obj(raw);
  if (!o) return { bad: "storageOffer" };
  const card = obj(o.card);
  if (!card) return { bad: "storageOffer.card" };
  if (typeof card.currency !== "string" || !/^[a-z]{3}$/.test(card.currency)) return { bad: "storageOffer.card.currency" };
  if (card.interval !== "month" && card.interval !== "year") return { bad: "storageOffer.card.interval" };
  // Storage prices arrive monthly. The offer quotes everything in the plan's interval.
  const months = card.interval === "year" ? 12 : 1;
  if (!Array.isArray(card.plans) || card.plans.length > PLAN_HINT_PLANS.length) {
    return { bad: "storageOffer.card.plans" };
  }
  const plans: StorageOfferPlan[] = [];
  for (const item of card.plans) {
    const p = obj(item);
    if (!p || !isPlan(p.plan) || plans.some((q) => q.plan === p.plan) || !isCount(p.mailboxes)
      || !isCount(p.storageBytes) || !isCount(p.priceMinor)) return { bad: "storageOffer.card.plans" };
    plans.push({
      plan: p.plan, mailboxes: p.mailboxes, roomBytes: p.storageBytes, amount: p.priceMinor,
      ...(isCount(p.setupSuggestions) ? { setupSuggestions: p.setupSuggestions } : {}),
    });
  }
  let addon: StorageOffer["addon"] = null;
  if (card.storageUnit !== null) {
    const unit = obj(card.storageUnit);
    if (!unit || !isCount(unit.bytes) || unit.bytes === 0 || !isCount(unit.priceMinor)
      || unit.interval !== "month" || !isCount(unit.maxUnits)) {
      return { bad: "storageOffer.card.storageUnit" };
    }
    const amount = unit.priceMinor * months;
    if (!isCount(amount)) return { bad: "storageOffer.card.storageUnit" };
    addon = { unitBytes: unit.bytes, amount, maxUnits: unit.maxUnits, interval: card.interval };
  }
  let mailboxAddon: StorageOffer["mailboxAddon"];
  if (card.mailboxUnit !== undefined && card.mailboxUnit !== null) {
    const unit = obj(card.mailboxUnit);
    // An extra mailbox bills monthly on either plan interval, so its price is quoted as a month's.
    if (!unit || !isCount(unit.priceMinor) || unit.interval !== "month" || !isCount(unit.maxUnits)) {
      return { bad: "storageOffer.card.mailboxUnit" };
    }
    mailboxAddon = { amount: unit.priceMinor, maxUnits: unit.maxUnits, interval: "month" };
  }
  let current: StorageOffer["current"] = null;
  if (o.current !== null) {
    const c = obj(o.current);
    if (!c || !isPlan(c.plan) || !isCount(c.addonUnits) || !isCount(c.roomBytes)
      || (c.roomFrom !== "now" && c.roomFrom !== "first_payment")
      || (c.addonMailboxes !== undefined && !isCount(c.addonMailboxes))) return { bad: "storageOffer.current" };
    current = {
      plan: c.plan, addonUnits: c.addonUnits, roomBytes: c.roomBytes, roomFrom: c.roomFrom,
      ...(isCount(c.addonMailboxes) ? { addonMailboxes: c.addonMailboxes } : {}),
    };
  }
  let fit: StorageOffer["fit"] = null;
  if (o.fit !== null) {
    const f = obj(o.fit);
    if (!f || !isPlan(f.plan) || !isCount(f.addonUnits) || !isCount(f.roomBytes) || !isCount(f.mailboxes)
      || !isCount(f.planPriceMinor) || !isCount(f.storagePriceMinor)
      || typeof f.keepsAll !== "boolean") return { bad: "storageOffer.fit" };
    const amount = f.planPriceMinor + f.storagePriceMinor * months;
    if (!isCount(amount)) return { bad: "storageOffer.fit" };
    fit = { plan: f.plan, addonUnits: f.addonUnits, roomBytes: f.roomBytes, amount, keepsAll: f.keepsAll };
  }
  if (typeof o.canChange !== "boolean") return { bad: "storageOffer.canChange" };
  const reason = o.reason ?? null;
  if (reason !== null && (typeof reason !== "string" || !REASON_WORD.test(reason))) return { bad: "storageOffer.reason" };
  const comparisonPlans = storageComparisonOf(o.comparisonPlans);
  return {
    currency: card.currency, interval: card.interval, plans, addon, ...(mailboxAddon ? { mailboxAddon } : {}), current, fit,
    ...(typeof o.setupBoostEligible === "boolean" ? { setupBoostEligible: o.setupBoostEligible } : {}),
    canChange: o.canChange, reason, ...(comparisonPlans === undefined ? {} : { comparisonPlans }),
  };
}

/**
 * The `storageTold` block: the latest decrease the person confirmed. Absent or null is none; one that
 * cannot be read is a drift, named, and reads as none, so a held drop stays held.
 */
function storageToldOf(raw: unknown): StorageTold | null | { bad: string } {
  if (raw === undefined || raw === null) return null;
  const t = obj(raw);
  if (!t) return { bad: "storageTold" };
  if (!isCount(t.planBytesLimit)) return { bad: "storageTold.planBytesLimit" };
  if (typeof t.at !== "string" || !Number.isFinite(Date.parse(t.at))) return { bad: "storageTold.at" };
  return { planBytesLimit: t.planBytesLimit, at: t.at };
}

/** The program's five spend verdicts. `fault` is never one of them — see {@link SpendOutcome}. */
function spendOf(body: unknown): SpendOutcome | { bad: string } {
  const b = obj(body);
  if (!b) return { bad: "body" };
  switch (b.verdict) {
    case "ok":
    case "duplicate": {
      if (typeof b.attempt !== "string" || b.attempt.length === 0) return { bad: "attempt" };
      return b.verdict === "ok"
        ? { verdict: "ok", charged: true, attempt: b.attempt,
          ...(b.chargedCredits === 1 || b.chargedCredits === 2 ? { chargedCredits: b.chargedCredits } : {}) }
        : { verdict: "duplicate", charged: false, attempt: b.attempt,
          ...(b.chargedCredits === 0 ? { chargedCredits: 0 as const } : {}) };
    }
    case "insufficient":
    case "refused": {
      // THE ONE PLACE THE WIRE'S FREE STRING BECOMES OUR CLOSED WORD. Every surface downstream
      // renders a sentence per member, so a reason nobody here has a sentence for is a drift
      // between the two programs — named, then the fault path, never a payment demand invented
      // from a word we cannot read.
      if (!isAiRefusalReason(b.reason)) return { bad: "reason" };
      return { verdict: b.verdict, reason: b.reason };
    }
    case "inflight": {
      if (typeof b.source !== "string" || b.source.length === 0) return { bad: "source" };
      return { verdict: "inflight", source: b.source };
    }
    default:
      return { bad: "verdict" };
  }
}

const OUTCOMES: ReadonlySet<string> = new Set<ReleaseOutcome>(["none", "cancelled", "cancel_failed"]);

/**
 * Build the client. **Refuses to be constructed without both halves of its configuration**, and
 * that is the fail-closed direction that matters here: a client with an empty base URL would
 * dial a relative path, fault on every call, and then fail OPEN by design — an unmetered
 * deployment wearing a metered one's clothes. A host that means unmetered declares `UNMETERED`.
 */
export function makeEntitlementsClient(cfg: EntitlementsClientConfig): EntitlementsClient {
  const raw = (cfg.baseUrl ?? "").trim();
  if (raw === "") {
    throw new Error(
      "entitlements client: ENTITLEMENTS_URL is required to construct one. A host with no " +
      "entitlements program declares UNMETERED; it does not build a client that cannot dial.");
  }
  if (!/^https?:\/\//.test(raw)) {
    throw new Error("entitlements client: ENTITLEMENTS_URL must be an absolute http(s) URL");
  }
  if ((cfg.secret ?? "").trim() === "") {
    throw new Error(
      "entitlements client: BILLING_PLANE_SECRET is required — the bearer rides every request");
  }
  if (typeof cfg.onCallFault !== "function" && cfg.onCallFault !== CALL_FAULT_UNRECORDED) {
    throw new Error(
      "entitlements client: onCallFault is required — a recorder, or \"unrecorded\" by name");
  }

  const base = raw.replace(/\/+$/, "");
  const budgetFor = (p: EntitlementsPath): number =>
    cfg.budgetsMs?.[p] ?? ENTITLEMENTS_CALL_BUDGET_MS;
  const ttlMs = cfg.ttlMs ?? ACCESS_TTL_MS;
  const clock = cfg.now ?? (() => Date.now());
  const random = cfg.random ?? Math.random;
  const fetchImpl: EntitlementsFetch =
    cfg.fetchImpl ?? (globalThis.fetch as unknown as EntitlementsFetch);
  const report = cfg.onContractFault ?? ((f: ContractFault) => {
    console.warn(
      `[entitlements] the program answered ${f.status} on ${f.path} with an unreadable `
      + `\`${f.field}\`. `
      + (f.verdictKept
        ? "The storage offer was dropped and the access verdict was kept."
        : "The call took the fault path (last known verdict, else allow)."));
  });
  const reportCall = typeof cfg.onCallFault === "function" ? cfg.onCallFault : ((f: CallFault) => {
    console.warn(
      `[entitlements] ${f.path} `
      + (f.status === null ? "did not answer" : `answered ${String(f.status)}`)
      + (f.attempts > 1 ? ` after ${String(f.attempts)} attempts` : "")
      + ` in ${String(f.elapsedMs)} ms of a ${String(f.budgetMs)} ms budget. `
      + (f.status === EDGE_THROTTLE_STATUS
        ? "The program never answers 429: a hop in front of the program answered, and the program "
          + "did not see the call. "
        : "")
      + "The call took the fault path, so no verdict was read from it.");
  });
  const reportUsage = cfg.onUsageUnrecorded ?? ((f: UsageUnrecorded) => {
    console.warn(`[entitlements] usage_not_recorded path=${f.path} lines=${String(f.lines)} why=${f.why}`);
  });
  const usageUnrecorded = (f: UsageUnrecorded): void => {
    try { reportUsage(f); } catch { /* observability is never load-bearing */ }
  };
  /**
   * A LINE THE PROGRAM WOULD TAKE. It refuses a whole request for one line whose `attempts` is
   * outside 1..100, and a call cut off before its first attempt reports 0, so such a line is
   * dropped here, alone, rather than costing every other line in its request.
   */
  const sendable = (l: AiUsageLine): boolean =>
    Number.isInteger(l.attempts) && l.attempts >= 1 && l.attempts <= 100;
  /** Did a 200 say how many lines it wrote? An older program answers without the field. */
  const usageRecordedIn = (res: Exchange): boolean =>
    res.bodyIsJson && typeof obj(res.body)?.usageRecorded === "number";
  /** A reporter that throws must not replace the answer with its own failure. */
  const named = (path: string, status: number, field: string, verdictKept?: true): void => {
    try { report({ path, status, field, ...(verdictKept ? { verdictKept } : {}) }); }
    catch { /* observability is never load-bearing */ }
  };
  const callFault = async (
    path: EntitlementsPath, status: number | null, startedAt: number, attempts: number, flight?: Flight,
  ): Promise<void> => {
    try {
      await reportCall({
        path, status, elapsedMs: Date.now() - startedAt, budgetMs: budgetFor(path),
        outlivedRequest: flight !== undefined && !flight.waited, attempts,
      });
    } catch { /* observability is never load-bearing */ }
  };
  /** Work that outlives the request goes to the host. The answer never depends on the port. */
  const keepAlive = (work: Promise<unknown>): void => {
    try { cfg.waitUntil?.(work); } catch { /* a throwing port costs the refresh, not the read */ }
  };

  /** Per-account verdicts. `freshUntil` bounds REUSE, `readAt` a read route's stale allow; the
   *  value itself is kept for the fault arm. */
  const cache = new Map<string, { verdict: AccessVerdict; readAt: number; freshUntil: number }>();
  /**
   * AT MOST ONE `/v1/access` CALL IN FLIGHT PER ACCOUNT, shared by every read that finds it —
   * a `fresh` one too. One image-heavy message sent 40-80 parallel calls for one account and
   * all of them timed out. An entry leaves as its call settles, inside the call's budget.
   */
  const inflight = new Map<string, Flight>();
  /** Until when an account's last failed read answers for it ({@link ACCESS_FAULT_HOLD_MS}). */
  const faultHeldUntil = new Map<string, number>();
  /** Latched by the first 200 that carried a readable card — `/health`'s `plane` reading. */
  let pricesStated = false;

  /**
   * One bounded exchange. The clock covers the WHOLE call including the body parse, so a peer
   * that answers headers and then stalls still returns at the ceiling. Never throws: every
   * caller here has a degrade arm and a rejection would only move the mapping outwards.
   * `record: false` reports no call fault: the caller's answer is the record (`readOps`).
   * An edge 429 on a read is sent once more inside the same budget ({@link EDGE_THROTTLE_RETRY});
   * a fault then describes the last attempt.
   */
  const post = async (
    path: EntitlementsPath, payload: unknown, flight?: Flight, record = true,
  ): Promise<Exchange | null> => {
    // `Date.now()`, not the injected clock: a frozen test clock would report every call as
    // instant and switch the whole line off silently.
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(`entitlements call timed out: ${path}`)), budgetFor(path));
    (timer as unknown as { unref?: () => void }).unref?.();
    const aborted = new Promise<never>((_, reject) => {
      const fire = (): void => reject(controller.signal.reason ?? new Error("aborted"));
      if (controller.signal.aborted) fire();
      else controller.signal.addEventListener("abort", fire, { once: true });
    });
    aborted.catch(() => { /* raced away */ });
    let attempts = 0;
    // Not unref'd: a cron process must not exit in the middle of a retry.
    let pause: ReturnType<typeof setTimeout> | undefined;
    /** One attempt, its body read and drained, under the exchange's one signal. */
    const send = async (): Promise<Exchange> => {
      attempts += 1;
      const res = await Promise.race([
        fetchImpl(`${base}${path}`, {
          method: "POST",
          headers: { authorization: `Bearer ${cfg.secret}`, "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }),
        aborted,
      ]);
      let body: unknown;
      let bodyIsJson = false;
      try {
        body = await Promise.race([res.json(), aborted]);
        bodyIsJson = true;
      } catch {
        // A non-JSON body is a fact the caller reads: `bodyIsJson` stays false, the status decides.
        body = undefined;
      }
      return { status: res.status, body, bodyIsJson };
    };
    try {
      let res = await send();
      if (res.status === EDGE_THROTTLE_STATUS && RETRIED_ON_THROTTLE.has(path)) {
        const delay = throttlePause(random());
        if (Date.now() - startedAt + delay + EDGE_THROTTLE_RETRY.roomMs <= budgetFor(path)) {
          await Promise.race([new Promise<void>((resolve) => { pause = setTimeout(resolve, delay); }), aborted]);
          res = await send();
        }
      }
      if (record && res.status !== 200) await callFault(path, res.status, startedAt, attempts, flight);
      return res;
    } catch {
      if (record) await callFault(path, null, startedAt, attempts, flight);
      return null;
    } finally {
      clearTimeout(timer);
      clearTimeout(pause);
    }
  };

  /** Every `/v1/access` dial that ended without a verdict, for {@link EntitlementsPort.accessFaults}. */
  let accessFaultCount = 0;
  /** One read of the program. Only ordinary reads update the access cache and fault hold. */
  const ask = async (
    accountId: string, flight: Flight, need?: StorageNeed, forDispatch = false, usage = false,
  ): Promise<AccessVerdict | null> => {
    const at = clock();
    const res = await post("/v1/access", { accountId, ...(need ? { storageNeed: need } : {}), ...(usage ? { aiUsage: true } : {}) }, flight);
    // A 200 is the only answer. 400/401/503 are not verdicts about this account (the contract's
    // own status table), so they take the fault path without being reported as drift.
    if (res && res.status === 200) {
      const read = res.bodyIsJson ? verdictOf(res.body) : { bad: "body" };
      if ("bad" in read) named("/v1/access", res.status, read.bad);
      else if (forDispatch) {
        const body = obj(res.body);
        const entitlements = obj(body?.entitlements);
        const reason = entitlements?.reason;
        const balance = body?.balance;
        if (!isAiRefusalReason(reason)) named("/v1/access", res.status, "entitlements.reason");
        else if (!isCount(balance)) named("/v1/access", res.status, "balance");
        else {
          const permitsAi = read.ok && (reason === "active" || reason === "trialing"
            || reason === "past_due_grace" || reason === "canceled");
          const aiEnabled = entitlements?.aiEnabled === true;
          if (aiEnabled !== (permitsAi && balance > 0)) {
            named("/v1/access", res.status, "entitlements.aiEnabled");
          } else {
            // An admitted spend or setup draw can leave zero credits in an eligible state.
            return read.ok ? { ...read, dispatchAiEnabled: permitsAi } : read;
          }
        }
      } else {
        const body = obj(res.body);
        const aiUsage = usage ? readAiSpend(body?.aiUsage) : undefined;
        const remaining = body?.balance;
        const total = body?.creditAllowance;
        const setup = setupPoolOf(body?.setupCredits);
        const aiCredits = isCount(remaining)
          ? { remaining, ...(isCount(total) && total > 0 ? { total } : {}), ...(setup ? { setup } : {}) }
          : null;
        const card = pricesOf(body?.prices);
        if (card !== null && "bad" in card) named("/v1/access", res.status, card.bad);
        const priced = card !== null && !("bad" in card);
        if (priced) pricesStated = true;
        const carry = read.ok ? trialStorageOf(body?.trialStorage) : null;
        if (carry !== null && "bad" in carry) named("/v1/access", res.status, carry.bad);
        const carried = carry !== null && !("bad" in carry);
        const offer = read.ok ? storageOfferOf(body?.storageOffer) : null;
        if (offer !== null && "bad" in offer) named("/v1/access", res.status, offer.bad, true);
        const told = read.ok ? storageToldOf(body?.storageTold) : null;
        if (told !== null && "bad" in told) named("/v1/access", res.status, told.bad);
        const verdict: AccessVerdict = read.ok
          ? {
            ...read, ...(aiUsage ? { aiUsage } : {}), ...(aiCredits ? { aiCredits } : {}), ...(priced ? { prices: card } : {}), ...(carried ? { trialStorage: carry } : {}),
            ...(offer !== null ? { storageOffer: "bad" in offer ? null : offer } : {}),
            ...(told !== null && !("bad" in told) ? { storageTold: told } : {}),
          }
          : read;
        const reuseMs = verdict.ok ? ttlMs : Math.min(ttlMs, ACCESS_REFUSED_TTL_MS);
        // A call that began earlier and answered later never replaces a newer verdict.
        const prev = cache.get(accountId);
        if (!prev || prev.readAt <= at) cache.set(accountId, { verdict, readAt: at, freshUntil: at + reuseMs });
        faultHeldUntil.delete(accountId);
        return verdict;
      }
    }
    accessFaultCount += 1;
    if (forDispatch) return null;
    // Expired holds leave as a new one is written, so the map keeps one budget's faults.
    const now = clock();
    for (const [id, until] of faultHeldUntil) if (until <= now) faultHeldUntil.delete(id);
    faultHeldUntil.set(accountId, now + ACCESS_FAULT_HOLD_MS);
    return null;
  };

  /** A new call for this account, recorded as the one in flight; `behind` a response, unwaited. */
  const begin = (accountId: string, behind = false): Promise<AccessVerdict | null> => {
    const entry: Flight = {
      call: null as unknown as Promise<AccessVerdict | null>, startedAt: clock(), waited: !behind,
    };
    entry.call = ask(accountId, entry).finally(() => {
      if (inflight.get(accountId) === entry) inflight.delete(accountId);
    });
    inflight.set(accountId, entry);
    return entry.call;
  };
  /** A request waits on a call already in flight, so its fault is no longer one nobody saw. */
  const join = (entry: Flight): Promise<AccessVerdict | null> => {
    entry.waited = true;
    return entry.call;
  };
  /** The call in flight for this account, or a new one. Its rejection reaches every waiter. */
  const shared = (accountId: string, behind = false): Promise<AccessVerdict | null> => {
    const running = inflight.get(accountId);
    if (running === undefined) return begin(accountId, behind);
    return behind ? running.call : join(running);
  };

  function fallbackAccess(held: AccessVerdict | undefined, onFault: (() => void) | undefined): AccessVerdict {
    onFault?.();
    return held ?? UNMETERED_ACCESS;
  }

  const client: EntitlementsClient = {
    async access(accountId: string, opts?: AccessReadOpts): Promise<AccessVerdict> {
      const at = clock();
      const held = cache.get(accountId);
      // A READ THAT ASKS FOR THE STORAGE OFFER is its own call: one shared with a read that did not
      // ask would answer without the offer. Its answer is cached like any other; a fault answers as
      // `fresh` does, the last verdict known, else allow.
      if (opts?.storageNeed || opts?.aiUsage) {
        const entry: Flight = { call: null as unknown as Promise<AccessVerdict | null>, startedAt: at, waited: true };
        entry.call = ask(accountId, entry, opts.storageNeed, false, opts.aiUsage);
        return (await entry.call) ?? fallbackAccess(held?.verdict, opts.onFault);
      }
      // ONLY AN ANSWER BEGUN SINCE `askedAfter`: a verdict or a call from before it says nothing
      // about what happened since, so neither is reused, and a fault falls to allow, not to it.
      if (opts?.askedAfter !== undefined) {
        const since = opts.askedAfter;
        if (held && held.readAt >= since) return held.verdict;
        const running = inflight.get(accountId);
        const answer = await (running && running.startedAt >= since ? join(running) : begin(accountId));
        const after = cache.get(accountId);
        return answer ?? (after && after.readAt >= since ? after.verdict : UNMETERED_ACCESS);
      }
      // `fresh` SKIPS THE REUSE AND THE HOLD, NOTHING ELSE: the held verdict is still what the
      // fault arm answers with, because "we could not ask again" is not evidence that the last
      // answer is wrong. A cached refusal asked about a minute after the program recovered is
      // how a funded account gets a payment demand.
      if (!opts?.fresh) {
        if (held && held.freshUntil > at) return held.verdict;
        if ((faultHeldUntil.get(accountId) ?? 0) > at) return fallbackAccess(held?.verdict, opts?.onFault);
        // A READ route answers on a held ALLOW inside the bound; the refresh runs behind it through
        // the one call in flight, and a write arriving meanwhile joins it. A held refusal waits.
        // Nobody awaits the refresh: a fault is held as ever, and a rejection has no reader. The
        // read that starts it hands it to the host ({@link EntitlementsClientConfig.waitUntil});
        // a call already in flight has its own keeper.
        if (opts?.staleAllow && held?.verdict.ok && at - held.readAt < ACCESS_STALE_ALLOW_MS) {
          const starts = !inflight.has(accountId);
          const refresh = shared(accountId, true).catch(() => undefined);
          if (starts) keepAlive(refresh);
          return held.verdict;
        }
      }
      // The fault arm: the last thing we knew, however stale, and otherwise allow.
      return (await shared(accountId)) ?? fallbackAccess(held?.verdict, opts?.onFault);
    },

    async accessOrFault(accountId, opts): Promise<AccessVerdict | "fault"> {
      if (!opts?.forDispatch) return (await shared(accountId)) ?? "fault";
      const flight: Flight = { call: null as unknown as Promise<AccessVerdict | null>, startedAt: clock(), waited: true };
      return (await ask(accountId, flight, undefined, true)) ?? "fault";
    },

    accessFaults: () => accessFaultCount,

    async quoteScreenerLearning(accountId, count): Promise<number | null> {
      const res = await post("/v1/spend/quote", { accountId, action: "screener", count, learning: true });
      const amount = res?.status === 200 && res.bodyIsJson ? obj(res.body)?.credits : null;
      return typeof amount === "number" && Number.isSafeInteger(amount) && amount >= count && amount <= 2 * count
        ? amount : null;
    },

    async spend(
      accountId: string, action: SpendAction, attemptKey: string, meta?: SpendMeta,
    ): Promise<SpendOutcome> {
      // Refused HERE, before the dial, by the same guard the local adapter composes through: the
      // program answers 400 for a key that is already a source, and a 400 arrives at the branch
      // below as `fault` — which would degrade AI silently on a caller bug. Same input, same
      // named refusal, whichever implementation is composed.
      assertAttemptKey(action, attemptKey);
      const { learning, ...details } = meta ?? {};
      const res = await post("/v1/spend", {
        accountId, action, attemptKey, ...(meta ? { meta: details } : {}),
        ...(action === "screener" && learning === true ? { learning: true } : {}),
      });
      if (!res || res.status !== 200) return { verdict: "fault" };
      const read = res.bodyIsJson ? spendOf(res.body) : { bad: "body" };
      if ("bad" in read) {
        named("/v1/spend", res.status, read.bad);
        return { verdict: "fault" };
      }
      return read;
    },

    async release(accountId: string, r: SpendRelease): Promise<ReleaseReceipt> {
      // A lost release leaves the attempt OPEN, so its retry is free — losing one costs the
      // customer nothing, which is why this swallows rather than retries. A lost REFUND is the
      // dearer half and the ledger is what makes reissuing it safe, so the caller may repeat it.
      // It is REPORTED rather than swallowed: the receipt is what lets a caller that owes money
      // back record the debt instead of dropping it.
      assertAttemptKey(r.action, r.attemptKey);
      // USAGE NEVER COSTS THE RELEASE. The program refuses a whole release carrying another
      // account's line or more than one work item's calls, and a refused release re-arms a
      // refund's obligation — so such lines are dropped here, counted, and never sent.
      const offered = r.usage ?? [];
      const taken = offered.filter(sendable);
      const usage = taken.length <= AI_USAGE_LINES_PER_RELEASE
        && taken.every((l) => l.accountId === accountId) ? taken : [];
      if (usage.length < offered.length) {
        usageUnrecorded({ path: "/v1/spend/release", lines: offered.length - usage.length, why: "not_sent" });
      }
      const res = await post("/v1/spend/release", {
        accountId, action: r.action, attemptKey: r.attemptKey, refund: r.refund,
        // Named only when there is a charge to reverse. The program defaults a missing `attempt`
        // to the bare source, which is attempt 1 — so sending one on a non-refund call would put
        // a neighbour's attempt into a request that must reverse nothing.
        ...(r.refund ? { attempt: r.attempt } : {}),
        ...(r.meta ? { meta: r.meta } : {}),
        ...(usage.length > 0 ? { usage } : {}),
      });
      if (res?.status === 200 && usage.length > 0 && !usageRecordedIn(res)) {
        usageUnrecorded({ path: "/v1/spend/release", lines: usage.length, why: "no_usage_recorded_field" });
      }
      // A 200 AND NOTHING ELSE. `post` already reported the outage or the refusing status through
      // `onCallFault`; a non-200 is not a release the program took, and reading one as `settled`
      // would be the swallow wearing a return type.
      return res?.status === 200 ? "settled" : "unreachable";
    },

    async recordUsage(lines: readonly AiUsageLine[]): Promise<UsageReceipt> {
      // AT MOST ONCE: the caller logs an `unreachable` batch and drops it, because a retried
      // POST with no identity would count its lines twice. Chunking is the caller's.
      if (lines.length > AI_USAGE_LINES_PER_POST) {
        usageUnrecorded({ path: "/v1/usage", lines: lines.length, why: "not_sent" });
        return "unreachable";
      }
      const batch = lines.filter(sendable);
      if (batch.length < lines.length) {
        usageUnrecorded({ path: "/v1/usage", lines: lines.length - batch.length, why: "not_sent" });
      }
      if (batch.length === 0) return "settled";
      const res = await post("/v1/usage", { lines: batch });
      if (res?.status === 404) return "no_door";
      if (res && res.status >= 400 && res.status < 500) return "refused";
      if (res?.status !== 200) return "unreachable";
      if (!usageRecordedIn(res)) {
        usageUnrecorded({ path: "/v1/usage", lines: batch.length, why: "no_usage_recorded_field" });
      }
      return "settled";
    },

    async manageLink(
      accountId: string, lang?: "de" | "en", hint?: PlanHint,
      change?: ManageLinkChange,
    ): Promise<{ url: string } | null> {
      // Named only when the caller chose one: an older program reads `accountId` alone, and one that
      // predates the hint ignores `plan` and `interval` (the body is read field by field).
      const { plan, interval } = planHintOf(hint?.plan, hint?.interval);
      const addon = change?.elevated === true ? manageAddonOf(change.addon) : undefined;
      const res = await post("/v1/manage-link", {
        accountId, ...(lang ? { lang } : {}), ...(plan ? { plan } : {}), ...(interval ? { interval } : {}),
        ...(change?.elevated === true ? { elevated: true } : {}),
        ...(change?.elevated === true && change.storageNeed ? { storageNeed: change.storageNeed } : {}),
        ...(addon ? { addon } : {}),
      });
      if (!res || res.status !== 200 || !res.bodyIsJson) return null;
      const b = obj(res.body);
      // `{url: null}` is an ANSWER — the program does not know this account. Only a body that
      // is neither a string nor null is drift. (It used to mean "nothing to manage"; a known
      // account now always gets a URL, because this page is the only door to a first plan.)
      if (b && b.url === null) return null;
      const url = b?.url;
      if (typeof url === "string" && url.length > 0) return { url };
      named("/v1/manage-link", res.status, "url");
      return null;
    },

    async releaseAccount(accountId: string, options?: { requestedErasure: boolean }): Promise<ReleaseOutcome> {
      const res = await post("/v1/account/release", { accountId, ...(options?.requestedErasure ? { requestedErasure: true } : {}) });
      // No answer means nothing was reversed, and saying "nothing to cancel" for that is the
      // sentence that leaves a deleted customer being charged.
      if (!res || res.status !== 200 || !res.bodyIsJson) return "cancel_failed";
      const outcome = obj(res.body)?.outcome;
      if (typeof outcome === "string" && OUTCOMES.has(outcome)) return outcome as ReleaseOutcome;
      named("/v1/account/release", res.status, "outcome");
      return "cancel_failed";
    },

    async confirmReturn(accountId: string, sessionId: string): Promise<ReturnConfirmOutcome> {
      const res = await post("/v1/checkout/confirm", { accountId, sessionId });
      if (!res) return "fault";
      // 404 is an ANSWER here: unknown, another account's, the other key mode, or an older program.
      if (res.status === 404) return "not_found";
      if (res.status !== 200 || !res.bodyIsJson) return "fault";
      const state = obj(res.body)?.state;
      if (state === "confirmed" || state === "pending") {
        // A refusal this process holds is now wrong: the next read asks.
        if (state === "confirmed") cache.delete(accountId);
        return state;
      }
      named("/v1/checkout/confirm", res.status, "state");
      return "fault";
    },

    async readOps(): Promise<PlaneOpsReading> {
      // NOT RECORDED: an `api_faults` row would page the outage a second time beside the pass's own
      // `plane_ops_unreadable`, and would count a plane older than the route (404) as a 502. One
      // retry on a 429; the next pass retries the rest. No cache, hold or flight is touched.
      const res = await post("/v1/ops", {}, undefined, false);
      if (res === null) return { state: "unreachable" };
      if (res.status === 404) return { state: "unsupported" };
      if (res.status !== 200) return { state: "refused", status: res.status };
      if (!res.bodyIsJson) return { state: "unreadable", field: "body" };
      const read = parsePlaneOps(res.body, new Date(clock()));
      return "bad" in read ? { state: "unreadable", field: read.bad } : { state: "read", answer: read };
    },

    async aiPricing(): Promise<"plane" | "unpriced"> {
      if (pricesStated) return "plane";
      // One bounded read through the SAME door, cached like any other, so a `/health` poller
      // dials at most once per TTL and an unanswering program costs the probe budget, not more.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const budget = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PRICE_PROBE_BUDGET_MS);
        (timer as unknown as { unref?: () => void }).unref?.();
      });
      // The probe can outlive `/health`'s answer, so the host keeps it alive like a refresh.
      const probe = client.access(PRICE_PROBE_ACCOUNT).catch(() => undefined);
      keepAlive(probe);
      try {
        await Promise.race([probe, budget]);
      } finally {
        clearTimeout(timer);
      }
      return pricesStated ? "plane" : "unpriced";
    },
  };
  return client;
}
