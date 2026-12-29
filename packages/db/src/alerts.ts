import { and, desc, eq, exists, gt, gte, isNotNull, isNull, lt, lte, ne, or, sql, TransactionRollbackError, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  accounts, alertDriverGaps, alertPassRuns, alertState, authEvents,
  devices, mailboxes, outboundSends, platformSignals, sessions, workerHeartbeats,
} from "./schema.js";
import { imapRefusalsInWindow, imapRefusalsReadable } from "./imap-admission.js";
import {
  apiFaultWindow, poolerRefusalsInWindow, ENTITLEMENTS_FAULT_GRAIN, ENTITLEMENTS_FAULT_ROUTE_PREFIX,
  type ApiFaultArm, type ApiFaultRouteCount,
} from "./api-faults.js";
import type { RefusedSignInAccount, RefusedSignInsReader } from "./refused-sign-in-reader.js";
import { alertRoster, staleBrowserSessions } from "./roster-db.js";
import type { Tx } from "./change-log.js";
import type { Alert, AlertClass, AlertKind, AlertSeverity } from "./alert-types.js";
import type {
  AccountsAtCapReader, AtCapAccount, ParkedAccountsReader, PlaneOpsReader, PlaneOpsReading,
} from "./entitlements-port.js";
import {
  DIGEST_INTERVAL_MS, DIGEST_POLICY_KEY, MAIL_CLOCK_SKEW_MS, MAIL_POLICY_ROW_KIND,
  SYNC_LAG_PAGE_ACCOUNTS, mailCooldownMs, mailVerdictOf, productionMailDelayMs,
  digestOnlyRepeats, policyKeyOf, renderDigestInput, severityRankOf, storedRankOf,
  type AlertDigest, type MailVerdict,
} from "./alert-mail-policy.js";
import {
  ALERT_DB_EVALUATE_MS, ALERT_DB_FIRST_READ_MS, evaluationUnderDeadline, readAlertDatabase,
} from "./alert-db-fault.js";

/**
 * One evaluator, one delivery pass, two classes of finding. {@link AlertKind} is authoritative; a
 * census asserts every kind is reachable from {@link evaluateAlerts}. An incident is a real
 * application problem — recorded, rendered, delivered; a signal is informational — never
 * delivered; two rules compute their class from population, so a promotion re-pages at once. The
 * failure this file prevents is evidence sitting in a table nothing looks at. It lives in
 * `packages/db` because the worker may import core + db only. {@link evaluateAlerts} is a pure
 * read — the console renders exactly what the pager would say; {@link runAlertPass} adds memory
 * and sinks.
 */

/* ════════════════════════════════════════════════════════════════════════════════════════
   The rules, and the numbers the arch doc fixed
   ════════════════════════════════════════════════════════════════════════════════════════ */

export type { Alert, AlertClass, AlertKind, AlertSeverity } from "./alert-types.js";

/** One at-cap account, as rule 5 reads it — the port's shape, re-exported beside the rule. */
export type { AtCapAccount, AtCapReading, AccountsAtCapReader } from "./entitlements-port.js";

/**
 * The thresholds, verbatim from the pre-beta observability plan.
 *
 * They are one exported object rather than four constants because the admin console renders
 * them next to the numbers they judge ("stuck sends — pending past 10m"), and a UI that
 * invents its own threshold is a UI that disagrees with the pager.
 */
export interface AlertThresholds {
  /** No leader heartbeat for longer than this ⇒ the worker is down. Arch doc: 2 minutes. */
  leaderStaleMs: number;
  /**
   * `outbound_sends.status='pending'` older than this is stuck — and the sentence this alert
   * means has changed, which is why the number did. It used to mean "a sender died and nothing
   * will ever resolve this row", and ten minutes was right for that. A reconciling pass now
   * examines such a row every minute, so the same reading would page on the ordinary case. What
   * is worth waking somebody for is the reconciler not draining — fifteen minutes is that
   * statement with the arithmetic: ten to become eligible, plus five for the once-a-minute clock
   * to have had every chance. A row still `pending` then is one the reconciler is deferring or
   * never sees.
   */
  stuckSendMs: number;
  /** An on-duty mailbox not synced within this is lagging. Arch doc: 15 minutes. */
  syncLagMs: number;
  /**
   * The sustain margin on top of {@link syncLagMs} before a lagging mailbox pages — the debounce
   * a boundary measurement forced. Measured live: every on-duty mailbox was minutes fresh, yet
   * the alert address kept receiving "1 mailbox behind by more than 15m" — the worker's
   * serialized scan visits mailboxes in lanes, and a healthy scan's tail routinely kisses the
   * threshold itself, so the rule was paging on the scheduler's own period. One further full
   * period is the discriminator: a mailbox the next scan picks up drops back to minutes and never
   * pages; a wedged one ages straight through. Fifteen minutes — the threshold again, because the
   * tail IS the period.
   */
  syncLagSustainMs: number;
  /**
   * The CRITICAL tier for sync lag: the age at which "their owners are not receiving mail"
   * stops being an overclaim and becomes the plain truth. Two hours is eight healthy scan
   * periods — no scheduler artifact reaches it, and a person checking their inbox notices.
   * Below it the warning tier says what is actually true at that lag: delivery is delayed.
   */
  syncLagCriticalMs: number;
  /**
   * A native device whose last horizon-reaching `/sync` is older than this, while its account has
   * newer changes, is a dead mirror. Three days: a laptop closed over a weekend is not a page; a
   * desktop that died on Monday pages before the week is out — measured against the incident this
   * exists for, which ran silent for seven. `session_sync_stale` reads the same threshold on
   * purpose — the condition is the same quantity one level down, and two knobs for one judgment
   * is how a console ends up disagreeing with the pager. It doubles as the still-requesting
   * bound: a session unseen for longer is a closed tab, not a wedged install.
   */
  deviceSyncStaleMs: number;
  /**
   * How far back the reuse-revocation rule looks in `auth_events`. 24 hours: long enough that
   * an overnight incident is still on the console in the morning and pages once per repeat
   * interval while fresh, short enough that a handled incident leaves the board by itself.
   */
  reuseRevokedWindowMs: number;
  /**
   * How long a leader may report itself DEGRADED before it is an incident. Ten minutes: a normal
   * boot is degraded (mailboxes attached, nothing cycled yet) and a roster churn is briefly
   * degraded, so the threshold has to be one a healthy worker clears on its own. Measured
   * against the worker's uptime rather than a `degraded_since` column the heartbeat does not
   * carry — see the rule.
   */
  workerDegradedMs: number;
  /**
   * The window the 5xx rate is judged over, and the width the poller's rows are summed across.
   * Fifteen minutes = three five-minute polls, so a single missed poll still leaves two windows
   * of evidence rather than none.
   */
  api5xxWindowMs: number;
  /**
   * The ABSOLUTE floor. Ten errors, because a rate alone pages on nothing: three requests in a
   * quiet minute, one of them a 500, is 33% and is not an incident. Both conditions, never
   * either.
   */
  api5xxMinErrors: number;
  /**
   * The RATE floor, as a fraction. Two percent, because a floor alone pages on a busy deployment
   * having a normal day: ten 500s out of two hundred thousand requests is a bad hour for ten
   * people and not an outage. Both conditions, never either.
   */
  api5xxMinRate: number;
  /**
   * The window `api_fault_rate` and `pooler_refusals` count over. Ten minutes, and it is a
   * different width from {@link api5xxWindowMs} for a reason: that one sums five-minute POLL
   * buckets and needs three of them, while `api_faults` rows carry their own instants and need
   * no bucket at all.
   */
  apiFaultWindowMs: number;
  /**
   * How many faults ON ONE ROUTE inside the window make an incident. A COUNT and no rate —
   * this table holds no successes, so there is no denominator (see `apiFaultWindow`).
   *
   * TEN, calibrated on the platform poller's own 5xx distribution, which is a SUPERSET of what
   * this table can hold: a floor a quiet day never crosses there cannot be crossed here. On a
   * full quiet day the worst ten-minute sum deployment-wide was 0, and on the one bad day in
   * that span it was 17 — so the floor sits above every quiet reading and below the real burst.
   * The measurement is in the landing record; `api_faults` had no rows when it was chosen.
   */
  apiFaultMinPerRoute: number;
  /**
   * How many DISTINCT MINUTES with a failed call make the worker's entitlements reading an incident,
   * in the same window. The worker writes one row per path per minute (`ENTITLEMENTS_FAULT_GRAIN`),
   * so its count is minutes: judged by the call floor, nine minutes of outage read as nothing.
   * THREE: one failing minute is a blip, two can be one blip across a minute boundary; three need
   * failures in three separate clock minutes, a span of more than a minute or three isolated calls.
   * A continuous outage reads nine to eleven, so no minute-offset jitter takes it near the floor.
   */
  apiFaultMinMinutesPerRoute: number;
  /**
   * How many pooled-acquire refusals inside the window make an incident, deployment-wide.
   *
   * One refusal is the acquire ceiling WORKING (`middleware.ts` says so at the branch), so the
   * quantity is a rate and never a presence. Ten, the same floor as the per-route rule: nothing
   * in the measured span refused at all, so there is no observed distribution to calibrate
   * against — the number is the sibling rule's, and the missing measurement is named here rather
   * than dressed up as one.
   */
  poolerRefusalThreshold: number;
  /**
   * How far back `imap_admission_refused` counts refusals, and how long a refusal counter lives.
   * Fifteen minutes: long enough that a burst is still visible when the pass next runs (the
   * worker's cadence is one minute, the API driver's is longer), short enough that the incident
   * clears by itself once the burst stops.
   */
  imapRefusalWindowMs: number;
  /**
   * Refusals inside the window before it is an incident. Five: one or two are the cap doing
   * exactly its job — two concurrent attachment fetches on one mailbox — while five inside a
   * quarter of an hour is a mailbox nothing can get a connection to.
   */
  imapRefusalThreshold: number;
  /**
   * How long the classifier circuit may stay open before it is an incident. Ten minutes, and
   * the number is read against the breaker's own ceiling: `DEFAULT_MAX_COOLDOWN_MS` is fifteen
   * minutes, so a single trip's cooldown cannot reach this on its own — only a run of trips
   * that keeps re-opening does, which is exactly "the provider is down" rather than "one call
   * failed twice".
   */
  aiCircuitOpenMs: number;
  /**
   * How long one alert driver may go without recording a pass before the OTHER driver reports
   * it dark. Thirty minutes: the worker's cadence is one minute and the API driver's is its
   * scheduler's, so thirty minutes is many missed passes for either arm and no plausible
   * jitter — while being short enough that a driver that died overnight is named before morning.
   */
  alertDriverDarkMs: number;
  /**
   * How long an arm that is EXPECTED and has NEVER recorded a pass may stay silent before the
   * other arm reports it dark. Counted from the worker leader's boot (`worker_heartbeats.started_at`,
   * the one boot the database holds): the API host's deploy instant is stored nowhere, and a boot
   * older than this with no pass row is an arm that is not running. Thirty minutes, the dark
   * threshold, because "never ran" is that same fault with no last pass to date it from.
   */
  alertDriverNeverRanMs: number;
  /**
   * The refusal streak at which a pager counts as reaching nobody: a driver's consecutive passes
   * that asked every arm it can deliver through and were refused by each (`alert_driver_undeliverable`),
   * and one arm's consecutive refused attempts (`alert_sink_degraded`). Three, {@link DEFAULT_SINK_FAILURE_ESCALATION}'s
   * number: a single 502 is a blip, three attempts in a row is an arm that stopped.
   */
  driverUndeliverableStreak: number;
  /**
   * The floor under `api_cron_stale`'s cadence margin: a target is stale when its last 2xx is older
   * than twice its cadence with the retry failed too, or three times it, or this, whichever is
   * longer. Fifteen minutes, so the minute clocks and
   * the five-minute ones (plus their jitter) need several missed pokes before they page.
   */
  apiCronStaleFloorMs: number;
  /**
   * How old a project's newest `platform_signals.fetched_at` may be before the poller counts as
   * dark. Thirty minutes: the poller runs every five, and the largest gap measured live was ten.
   */
  signalSourceDarkMs: number;
  /** An erasure somebody asked for that is not complete after this. The product promises it at once. */
  erasureOverdueMs: number;
  /**
   * Failed reads of the billing plane's `/v1/ops` in a row, per driver, before `plane_ops_unreadable`
   * pages; below it the row is a signal. Five: a restart or a deploy swap fails a read or two, and
   * five is about five minutes on the worker's clock and ten on the API's. Counted in the row itself,
   * because the API arm's memory dies with its instance; a good read resolves the row, so a flap
   * starts again from one.
   */
  planeOpsUnreadableReads: number;
  /**
   * Distinct accounts with a reuse revocation inside {@link reuseRevokedWindowMs} before the
   * per-account signals escalate to a `credential_replay_wide` incident. Three: one account is a
   * client bug or one stolen token, and three separate accounts in a day is a pattern that is
   * either an attack or a release that broke rotation for everybody.
   */
  reuseWideAccounts: number;
  /**
   * How far back the refresh-replay rule looks in `auth_events`, and how many replays on ONE
   * account inside it stop being the network and start being a broken client. An hour and five: a
   * healthy client rotates about four times an hour at the fifteen-minute access window, so five
   * replays in an hour is a client replaying more often than it rotates — while one or two is a
   * dropped answer, which is the case the retry arm exists to make cheap and must not page.
   */
  refreshReplayedWindowMs: number;
  refreshReplayedThreshold: number;
  /**
   * Accounts at the storage cap before the signal escalates to an incident. Five: the rolling
   * window should trim an account before it ever reaches the cap, so one or two are the trim
   * lagging, and five at once is the evict pass not running.
   */
  storageCapWideAccounts: number;
  /**
   * Accounts with a lagging mailbox before the `sync_lag` warning is promoted from a signal to
   * an incident, and the fraction of the on-duty population that does the same. Three accounts,
   * or a fifth of everybody: the first catches a small deployment where three is most of it,
   * the second catches a large one where three is noise and 20% is an outage.
   */
  syncLagWideAccounts: number;
  syncLagWideFraction: number;
}

export const DEFAULT_ALERT_THRESHOLDS: AlertThresholds = {
  leaderStaleMs: 2 * 60 * 1000,
  stuckSendMs: 15 * 60 * 1000,
  syncLagMs: 15 * 60 * 1000,
  syncLagSustainMs: 15 * 60 * 1000,
  syncLagCriticalMs: 2 * 60 * 60 * 1000,
  deviceSyncStaleMs: 3 * 24 * 60 * 60 * 1000,
  reuseRevokedWindowMs: 24 * 60 * 60 * 1000,
  workerDegradedMs: 10 * 60 * 1000,
  api5xxWindowMs: 15 * 60 * 1000,
  api5xxMinErrors: 10,
  api5xxMinRate: 0.02,
  apiFaultWindowMs: 10 * 60 * 1000,
  apiFaultMinPerRoute: 10,
  apiFaultMinMinutesPerRoute: 3,
  poolerRefusalThreshold: 10,
  imapRefusalWindowMs: 15 * 60 * 1000,
  imapRefusalThreshold: 5,
  aiCircuitOpenMs: 10 * 60 * 1000,
  alertDriverDarkMs: 30 * 60 * 1000,
  alertDriverNeverRanMs: 30 * 60 * 1000,
  driverUndeliverableStreak: 3,
  apiCronStaleFloorMs: 15 * 60 * 1000,
  signalSourceDarkMs: 30 * 60 * 1000,
  erasureOverdueMs: 24 * 60 * 60 * 1000,
  planeOpsUnreadableReads: 5,
  reuseWideAccounts: 3,
  refreshReplayedWindowMs: 60 * 60 * 1000,
  refreshReplayedThreshold: 5,
  storageCapWideAccounts: 5,
  syncLagWideAccounts: 3,
  syncLagWideFraction: 0.2,
};

/**
 * How long a firing critical alert waits before its next hourly reminder. A standing critical
 * pages {@link DEFAULT_CRITICAL_HOURLY_PAGES} times an hour apart, then holds for
 * {@link DEFAULT_ALERT_RENOTIFY_UNCHANGED_MS} while unchanged: an hourly mail that runs for days
 * is a mail nobody reads. Every tier re-pages at once when the condition gets worse
 * ({@link Alert.levels}), so the hold costs nothing on the case that matters.
 */
export const DEFAULT_ALERT_REPEAT_MS = 60 * 60 * 1000;

/** Confirmed pages, the first included, before an unchanged critical falls to daily. */
export const DEFAULT_CRITICAL_HOURLY_PAGES = 3;

/**
 * The flap floor. A condition that fires again within this long of resolving continues its
 * occurrence — send history, `opened_at` — instead of paging at once; past it, a re-open is a
 * new occurrence. It is also how long a resolution must hold before it is announced.
 */
export const DEFAULT_ALERT_FLAP_FLOOR_MS = 60 * 60 * 1000;

/** A resolution older than the floor plus this is never announced: stale news, and a deploy
 *  must not mail about every tombstone it finds. */
const RESOLUTION_NOTICE_HORIZON_MS = 24 * 60 * 60 * 1000;

/**
 * How long an unchanged standing non-critical alert waits before it pages again. The measured
 * failure: a true `device_sync_stale` warning for one dead pairing was emailed on every repeat
 * interval for fifteen days, and the only thing that changed between the mails was the age in the
 * sentence. A warning is by its own definition not a page that earns hourly repetition — once,
 * then a daily reminder while it stands. A worsening (a higher severity or level, {@link
 * Alert.levels}) re-pages immediately and a fall never does, so holding costs no latency on the
 * case that matters.
 */
export const DEFAULT_ALERT_RENOTIFY_UNCHANGED_MS = 24 * 60 * 60 * 1000;

/** The effective signature of a firing alert — {@link Alert.signature}'s documented default. */
export function alertSignature(a: Alert): string {
  return a.signature ?? `${a.severity}|${a.count}`;
}

/**
 * The firing alerts worth an `alert_firing` line on this pass: new to this process, or with a
 * changed signature. `logged` is the caller's per-process memory; a key that stopped firing is
 * forgotten, so its return logs again. A standing alert's record is `alert_state`, not the log.
 */
export function firingToLog(logged: Map<string, string>, firing: readonly Alert[]): Alert[] {
  const out: Alert[] = [];
  const live = new Set<string>();
  for (const a of firing) {
    live.add(a.key);
    const sig = alertSignature(a);
    if (logged.get(a.key) !== sig) { out.push(a); logged.set(a.key, sig); }
  }
  for (const key of [...logged.keys()]) if (!live.has(key)) logged.delete(key);
  return out;
}

/** The largest power of two at or below `n` (0 below 1): a count bucket that moves per doubling. */
function pow2Floor(n: number): number {
  return n < 1 ? 0 : 2 ** Math.floor(Math.log2(n));
}

const SEVERITY_RANK: Readonly<Record<AlertSeverity, number>> = { warning: 1, critical: 2 };

/** Severity first, then the rule's levels: the vector {@link escalates} compares. */
function badnessOf(a: Alert): number[] {
  return [SEVERITY_RANK[a.severity] ?? 0, ...(a.levels ?? [pow2Floor(a.count)])];
}

/**
 * THE PEAK a firing has paged, as `alert_state.notified_signature` holds it: `peak|<n>|<n>…`,
 * each position the highest {@link badnessOf} any confirmed page carried. Any other value (a
 * pre-2026-09-28 signature, or null) states no peak, so nothing escalates past it until the next
 * page writes one.
 */
function peakOf(stored: string | null): number[] | null {
  if (stored === null || !/^peak(\|\d+)+$/.test(stored)) return null;
  return stored.split("|").slice(1).map(Number);
}

/** True when this alert is worse than every page of its firing in at least one position. */
export function escalates(stored: string | null, a: Alert): boolean {
  const peak = peakOf(stored);
  return peak !== null && badnessOf(a).some((v, i) => v > (peak[i] ?? -1));
}

/** The peak after this alert is paged: each position the higher of the two, never lower. */
export function raisedPeak(stored: string | null, a: Alert): string {
  const peak = peakOf(stored) ?? [];
  return `peak|${badnessOf(a).map((v, i) => Math.max(v, peak[i] ?? 0)).join("|")}`;
}

/** `sync_lag:critical`'s age buckets — the worst mailbox's age, about once per doubling. */
const SYNC_LAG_AGE_BUCKETS: ReadonlyArray<readonly [string, number]> = [
  ["2h", 2 * 3600], ["4h", 4 * 3600], ["8h", 8 * 3600], ["16h", 16 * 3600],
  ["1d", 24 * 3600], ["2d", 48 * 3600], ["4d", 96 * 3600],
];

function syncLagAgeBucket(seconds: number | null): string {
  let label = "0";
  for (const [name, at] of SYNC_LAG_AGE_BUCKETS) if ((seconds ?? 0) >= at) label = name;
  return label;
}

/** The same bucket as a rank, 0 below the first: the age level a page escalates on. */
function syncLagAgeRank(seconds: number | null): number {
  return SYNC_LAG_AGE_BUCKETS.filter(([, at]) => (seconds ?? 0) >= at).length;
}

/**
 * The effective CLASS of a firing alert — {@link Alert.cls}'s documented default.
 *
 * The default is `"incident"` and the direction is the whole point: a rule that forgets to
 * classify itself pages, rather than becoming a row that fires and reaches nobody. Every caller
 * that decides delivery goes through this function rather than reading `a.cls` directly, so
 * there is exactly one place the default lives.
 */
export function alertClass(a: Alert): AlertClass {
  return a.cls ?? "incident";
}

/** Everything that pages, in the order the rules produced it. */
export function incidentsOf(alerts: readonly Alert[]): Alert[] {
  return alerts.filter((a) => alertClass(a) === "incident");
}

/** Everything that is recorded and rendered but never delivered. */
export function signalsOf(alerts: readonly Alert[]): Alert[] {
  return alerts.filter((a) => alertClass(a) === "signal");
}

/* ════════════════════════════════════════════════════════════════════════════════════════
   Evaluation — a pure read, four queries
   ════════════════════════════════════════════════════════════════════════════════════════ */

export interface ActiveSignalSource {
  provider: string;
  project: string;
  since: Date;
}

export interface EvaluateOptions {
  /** The deployment whose complete request windows page this driver. */
  signalSource?: ActiveSignalSource | undefined;
  now?: Date;
  thresholds?: Partial<AlertThresholds>;
  /**
   * Shards that MUST have a live leader. Defaults to `[0]` — the shipped configuration is
   * one shard (`leaderLockKeyFor(0)`), and a missing heartbeat row for shard 0 with no
   * expectation would make "the worker has never started" indistinguishable from "there is
   * no shard 0", which is the exact failure this rule exists to catch.
   */
  shards?: readonly number[];
  /**
   * Which driver is asking: the worker's in-process timer is `"worker"`, the API host's cron
   * route is `"api"`. Two rules need it and neither can be written without it:
   * `alert_driver_dark` looks at the other driver's row, because a process cannot testify to its
   * own death; `schema_behind` names the host in its key, because "the worker is ahead of the
   * database" and "the API is ahead" are two different deploys gone wrong. Optional, and both
   * rules are simply not evaluated when absent: a one-shot caller — a test, a runbook `curl`, the
   * console — is not a driver, and a pass claiming to be one would either resolve a live driver's
   * row or page about a healthy scheduler.
   */
  driver?: AlertDriver;
  /**
   * WHICH ACCOUNTS ARE PARKED — the roster's own reader (`parkedAccountsOf`), so the pager and
   * the roster cannot answer differently. `null` states that this host parks nobody: every stale
   * mailbox is on duty. ABSENT states nothing: stale mailboxes are still reported, but the page
   * does not claim their owners are cut off, since parked ones may be among them. A reader that
   * throws reads as absent, so the pass still pages.
   */
  parkedAccounts?: ParkedAccountsReader | null | undefined;
  /**
   * WHO IS AT THEIR STORAGE CAP — composed by the host (`accountsAtCapOf`), for `parkedAccounts`'
   * reason: the cap is a limit the operator sets, not a fact this database holds. `null` states
   * that this host caps nobody. ABSENT is no reader: the rule is unread, never "nobody at a cap".
   * A reading short of its population marks the rule `partial` and its sentence says how short.
   */
  accountsAtCap?: AccountsAtCapReader | null | undefined;
  /**
   * WHICH PAYING ACCOUNTS HAVE A MAILBOX REFUSED AT SIGN-IN — composed by the host (`refusedSignInsOf`), with
   * `accountsAtCap`'s three answers: `null` states that nobody pays here, absent is no reader.
   */
  refusedSignIns?: RefusedSignInsReader | null | undefined;
  /**
   * Whether this deployment runs an API alert arm. The worker states it from its `apiCron` config:
   * that pair's secret must match the API host's, so it exists only beside an API host with armed
   * internal routes. Absent ⇒ a single-arm deployment, where an API arm that never ran is a choice
   * and not a fault. The worker arm needs no such flag: every deployment that leads a shard has one.
   */
  apiArmExpected?: boolean;
  /**
   * THIS DRIVER'S OWN ARMS, as its delivery streak holds them — `alert_sink_degraded`'s input.
   * `runAlertPass` derives it from its `sinks` and `deliveryStreak`; absent ⇒ the rule is unread.
   */
  sinkStreaks?: SinkStreakReading;
  /**
   * The worker's API-cron schedule (`api-cron.ts`) and its 5xx poll, as their handles report
   * them — `api_cron_stale`'s input. `null` or absent ⇒ unread: a shard > 0, a standby, the
   * self-host organizer and the API driver hold no schedule, and none of them may clear shard 0's
   * rows.
   */
  apiCron?: ApiCronReading | null;
  /**
   * How many arms THIS driver can deliver through (built ones; see {@link AlertSink.unusable}).
   * `alert_driver_undeliverable`'s "none" reads it: an observer that can push nothing says
   * nothing. Absent ⇒ armed, the reading every caller before this field had.
   */
  usableSinks?: number;
  /**
   * The billing plane's own failures (`POST /v1/ops`), read through the host's entitlements client
   * (`planeOpsReaderOf`), once per evaluation. `null` or absent ⇒ the plane rules are unread: a host
   * with no program, the console, a shard > 0 and every one-shot caller read nothing and clear nothing.
   */
  planeOps?: PlaneOpsReader | null;
}

/** What one pass's read of the billing plane's `/v1/ops` came to; `off`: the host stated no reader. */
export type PlaneOpsState = "off" | PlaneOpsReading["state"];

/** A failed read by its closed facts: the status a refusal answered, the path an answer broke at. */
export interface PlaneOpsFault {
  status: number | null;
  field: string | null;
}

/** One driver's arms and their streaks — see {@link EvaluateOptions.sinkStreaks}. */
export interface SinkStreakReading {
  /** The configured arms, by name. */
  sinks: readonly string[];
  streaks: Readonly<Record<string, Pick<SinkStreak, "consecutiveFailures" | "attempts">>>;
}

/**
 * The worker's schedule as `api_cron_stale` reads it: a structural subset of the worker's
 * `ApiCronTargetHealth`, so this package imports nothing from the worker. `since` is when the
 * schedule started, the age a target that never answered 2xx is counted from.
 */
export interface ApiCronReading {
  since: Date;
  targets: ReadonlyArray<{
    target: string;
    everySeconds: number;
    lastOkAt: string | null;
    outcome?: string | null;
    consecutiveFailures?: number;
    /** A pass the worker runs itself (the 5xx poll), not an API route it pokes. */
    inProcess?: true;
  }>;
}

/** The env variables that arm each driver's pager, named in `alert_driver_undeliverable`. */
const PAGER_VARIABLES: { readonly [D in AlertDriver]: string } = {
  worker: "TF_ALERT_WEBHOOK_URL, the TF_ALERT_TELEGRAM_BOT_TOKEN + TF_ALERT_TELEGRAM_CHAT_ID pair, " +
    "or TF_ALERT_EMAIL with RESEND_API_KEY + MAIL_FROM on the worker (the self-hosted organizer's " +
    "mail arm speaks Resend)",
  api: "TF_ALERT_WEBHOOK_URL, the TF_ALERT_TELEGRAM_BOT_TOKEN + TF_ALERT_TELEGRAM_CHAT_ID pair, " +
    "or TF_ALERT_EMAIL on the API host (with RESEND_API_KEY + MAIL_FROM on the managed host, " +
    "with SMTP_URL + MAIL_FROM on a self-hosted server)",
};

/**
 * The two arms of the alerting, as a closed set — `alert_pass_runs`'s primary key.
 *
 * The worker runs the pass every minute in-process; the API host runs the same pass from a route
 * an off-platform scheduler pokes. The pair exists because one of the CONDITIONS is about the
 * worker itself, and it stays a pair because each one is the only observer of the other's death.
 */
export type AlertDriver = "worker" | "api";

/**
 * The kinds keyed by the EVALUATOR'S identity — shard, driver or role. Which open rows a pass may
 * resolve is decided per kind by {@link ALERT_KIND_ARMS}; this set is the identity-scoped part of
 * that answer, kept because the console and the cross-driver tests name it. `worker_down`,
 * `worker_degraded` and `ai_provider_down` are keyed by shard and evaluated only for the shards a
 * pass was given (the worker passes none — all three are statements about the worker);
 * `schema_behind` and `alert_driver_dark` are keyed by driver — each arm evaluates its own
 * journal and the other arm's pulse. A new identity-scoped rule is added here AND given its arms.
 */
export const SCOPED_ALERT_KINDS: ReadonlySet<string> = new Set<AlertKind>([
  "worker_down", "worker_degraded", "ai_provider_down", "schema_behind", "alert_driver_dark",
  // `imap_admission_refused` is scoped by ROLE rather than by shard or driver name, and it is
  // the one that had to be measured rather than reasoned about: the counter lives in
  // `auth_throttle`, which `ohmail_admin` deliberately does NOT hold — that table is on the
  // blind role's excluded list on purpose. So the API arm's privilege probe says no, the rule marks
  // it refused and emits no key, and before this entry the API pass then DELETED the worker's row on
  // every pass. Same flap as the four above, arriving through a grant rather than a signature.
  "imap_admission_refused",
  // Keyed by the OTHER driver, by this driver's own arm, and read from the worker's schedule.
  "alert_driver_undeliverable", "alert_sink_degraded", "api_cron_stale",
  // Keyed by the driver whose plane read failed: the other one may read the plane fine.
  "plane_ops_unreadable",
  // Keyed by the driver whose pass could not use the database; never written to a row.
  "alert_db_unreadable",
]);

/**
 * WHAT ONE EVALUATION LOOKED AT — the input every kind's resolve arm reads. An open row a pass did
 * not look at is not a row that cleared: "I could not look" is never spelled "it cleared".
 */
export interface EvaluationScope {
  driver: AlertDriver | undefined;
  shards: readonly number[];
  /** Degradation incidents awaiting a new worker report after a graceful stop. */
  stoppingWorkerDegradations?: ReadonlySet<string>;
  drainMuted?: ReadonlySet<string>;
  /** `<provider>:<project>` of every 5xx window this evaluation judged whole. */
  measuredWindows: ReadonlySet<string>;
  /** Kinds this evaluation did not read: a refused read (42501), or an input nobody stated. */
  unread: ReadonlySet<AlertKind>;
  /** Why, for every member of `unread` — the words a board renders instead of a zero. */
  unreadReasons: ReadonlyMap<AlertKind, UnreadReason>;
  /**
   * Keys of a READ kind that this evaluation could not judge: no evidence either way (a schedule
   * that has not poked since it started, an arm not exercised since boot). Neither cleared nor
   * confirmed, so an open row goes to the unconfirmed clock instead of a told resolution.
   */
  withheld?: ReadonlySet<string>;
  /**
   * This driver's own recorded refusal streak is at the undeliverable line: its pass may carry
   * its own `alert_driver_undeliverable` row once it is due, which is how a repaired arm proves it.
   */
  selfPagerRefusing?: boolean;
  /** What this evaluation's read of the plane's `/v1/ops` came to; absent reads as `off`. */
  planeOps?: PlaneOpsState;
  /** That read's refused status or unreadable field path; never a value from the answer. */
  planeOpsFault?: PlaneOpsFault | null;
}

/**
 * `no_reader`: the host stated no input for the rule. `refused`: the read was refused or ungranted (42501, or
 * the database is older than this bundle). `partial`: the rule read less than its population.
 */
export type UnreadReason = "no_reader" | "refused" | "partial";

/**
 * Per kind, the two ways an open row closes, both BY AN EVALUATION and never by a human.
 *
 * RESOLVE (`evaluated`): the pass looked at this key and it did not fire, so it cleared, and the
 * resolution is announced. FALSE-OPEN (`unconfirmedAfterMs`): no evaluation has confirmed the row
 * for this long, so it is closed unannounced. Confirmed means `last_seen_at`, written by the
 * observation upsert alone. `alert-kind-arms.test.ts` refuses a kind without both arms.
 */
export interface AlertKindArms {
  evaluated(key: string, scope: EvaluationScope): boolean;
  unconfirmedAfterMs(t: AlertThresholds): number;
}

/** No evaluation for the dark threshold is an arm that is not running, whichever kind it owes. */
const UNCONFIRMED_AFTER = (t: AlertThresholds): number => t.alertDriverDarkMs;
const readHere = (kind: AlertKind): AlertKindArms => ({
  evaluated: (_key, s) => !s.unread.has(kind),
  unconfirmedAfterMs: UNCONFIRMED_AFTER,
});
const perShard = (kind: AlertKind): AlertKindArms => ({
  evaluated: (key, s) => !s.unread.has(kind) && s.shards.some((n) => key === `${kind}:${n}`),
  unconfirmedAfterMs: UNCONFIRMED_AFTER,
});
const otherDriver = (d: AlertDriver): AlertDriver => (d === "worker" ? "api" : "worker");

export const ALERT_KIND_ARMS: { readonly [K in AlertKind]: AlertKindArms } = {
  worker_down: perShard("worker_down"),
  worker_degraded: perShard("worker_degraded"),
  ai_provider_down: perShard("ai_provider_down"),
  sends_stuck: readHere("sends_stuck"),
  sync_lag: readHere("sync_lag"),
  // Unread when the host stated no at-cap reader: a pass without one cannot clear another's row.
  storage_at_cap: readHere("storage_at_cap"),
  // Unread without a reader, for the same reason.
  sign_in_refused: readHere("sign_in_refused"),
  device_sync_stale: readHere("device_sync_stale"),
  session_sync_stale: readHere("session_sync_stale"),
  session_reuse_revoked: readHere("session_reuse_revoked"),
  credential_replay_wide: readHere("credential_replay_wide"),
  session_refresh_replayed: readHere("session_refresh_replayed"),
  api_fault_rate: readHere("api_fault_rate"),
  pooler_refusals: readHere("pooler_refusals"),
  // A sampled window is NOT MEASURED: the row stays open until measured or unconfirmed.
  api_5xx_rate: {
    evaluated: (key, s) => s.measuredWindows.has(key.slice("api_5xx_rate:".length)),
    unconfirmedAfterMs: UNCONFIRMED_AFTER,
  },
  schema_behind: {
    evaluated: (key, s) => s.driver !== undefined && key === `schema_behind:${s.driver}`,
    unconfirmedAfterMs: UNCONFIRMED_AFTER,
  },
  alert_driver_dark: {
    evaluated: (key, s) => s.driver !== undefined && key === `alert_driver_dark:${otherDriver(s.driver)}`,
    unconfirmedAfterMs: UNCONFIRMED_AFTER,
  },
  // Only the worker's handle holds `auth_throttle`; a hardened API arm reads nothing here.
  imap_admission_refused: {
    evaluated: (_key, s) => s.driver === "worker" && !s.unread.has("imap_admission_refused"),
    unconfirmedAfterMs: UNCONFIRMED_AFTER,
  },
  // The other driver's pass row, as `alert_driver_dark` reads it; a stale row is rule 15's.
  alert_driver_undeliverable: {
    evaluated: (key, s) => s.driver !== undefined && key === `alert_driver_undeliverable:${otherDriver(s.driver)}`,
    unconfirmedAfterMs: UNCONFIRMED_AFTER,
  },
  // This driver's own arms; a pass that was handed no streaks read nothing, and an arm with no
  // evidence since boot is withheld (a restart must not announce a dead arm recovered).
  alert_sink_degraded: {
    evaluated: (key, s) => s.driver !== undefined && !s.unread.has("alert_sink_degraded")
      && key.startsWith(`alert_sink_degraded:${s.driver}:`) && !(s.withheld?.has(key) ?? false),
    unconfirmedAfterMs: UNCONFIRMED_AFTER,
  },
  // Only the worker that holds the schedule; shards > 0 and the organizer pass `null`. A target
  // that has not answered since the schedule started is withheld: only a 2xx clears.
  api_cron_stale: {
    evaluated: (key, s) => s.driver === "worker" && !s.unread.has("api_cron_stale")
      && !(s.withheld?.has(key) ?? false),
    unconfirmedAfterMs: UNCONFIRMED_AFTER,
  },
  signal_source_dark: readHere("signal_source_dark"),
  // The plane's facts, read where the host's reader read them whole: a refused, partial or absent
  // reading clears nothing, and a 404 (no route) states no reader.
  plane_pass_stale: readHere("plane_pass_stale"),
  billing_alert: readHere("billing_alert"),
  // The reading driver's own key only; a failed read fires it, so only a read clears it.
  plane_ops_unreadable: {
    evaluated: (key, s) => s.driver !== undefined && !s.unread.has("plane_ops_unreadable")
      && key === `plane_ops_unreadable:${s.driver}`,
    unconfirmedAfterMs: UNCONFIRMED_AFTER,
  },
  // Only the worker reads the erased accounts' rows; any other pass is unread.
  erasure_overdue: readHere("erasure_overdue"),
  // Inert: the last-resort page writes no row. Shaped like `schema_behind`'s should one ever exist.
  alert_db_unreadable: {
    evaluated: (key, s) => s.driver !== undefined && key === `alert_db_unreadable:${s.driver}`,
    unconfirmedAfterMs: UNCONFIRMED_AFTER,
  },
};

/** A row whose kind this build does not know: nothing here can clear it, so only the clock can. */
const UNKNOWN_KIND_ARMS: AlertKindArms = { evaluated: () => false, unconfirmedAfterMs: UNCONFIRMED_AFTER };

export function alertKindArms(kind: string): AlertKindArms {
  return Object.prototype.hasOwnProperty.call(ALERT_KIND_ARMS, kind)
    ? ALERT_KIND_ARMS[kind as AlertKind]
    : UNKNOWN_KIND_ARMS;
}

/**
 * Per driver, the instant its NEVER having recorded a pass starts counting toward dark, or null
 * when this deployment does not run it. Read by the OTHER driver. `alert-kind-arms.test.ts`
 * refuses a driver without an entry: an arm that never ran is the worst case, not a quiet one.
 */
export interface NeverRanFacts {
  /** The earliest boot among live shard leaders, or null when no leader is beating. */
  leaderBootedAt: Date | null;
  apiArmExpected: boolean;
}
export const DRIVER_NEVER_RAN: { readonly [D in AlertDriver]: (f: NeverRanFacts) => Date | null } = {
  // Every deployment that leads a shard runs the worker arm; no leader is worker_down's case.
  worker: (f) => f.leaderBootedAt,
  api: (f) => (f.apiArmExpected ? f.leaderBootedAt : null),
};

function secondsBetween(now: Date, then: Date | null): number | null {
  if (!then) return null;
  return Math.max(0, Math.round((now.getTime() - then.getTime()) / 1000));
}

/** `4h 12m` / `3m` / `48s` — an age a human parses without arithmetic. */
export function humanAge(seconds: number | null): string {
  if (seconds === null) return "never";
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 24) return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

/**
 * Answer "what is wrong right now", in four queries and with no side effects.
 *
 * READ-ONLY on purpose. The admin console calls exactly this to render the alert list, so
 * the surface an operator looks at and the condition that pages them cannot drift apart —
 * and a console that could write would be a console that could silence a pager.
 */
/**
 * The column whose absence means this database is older than this bundle — the LAST statement's
 * column in cloud 0030, and that is the correctness: statements apply in order, so an early
 * column (`alert_state.cls` was the first cut) says nothing about the tables after it; a database
 * interrupted part-way satisfied that preflight and threw 42703 on the next read.
 * `alert_pass_runs.sinks_configured` is the last statement, so its presence implies everything
 * above it. The marker moves when the migration grows: adding a statement to 0030 means moving
 * this constant and the matching `/health` marker together.
 */
const SCHEMA_BEHIND_MARKER = { table: "api_faults", column: "arm" } as const;

/**
 * Is this database older than the bundle we are running — the alert pass's preflight.
 * `information_schema`, not the migrator's table: the first cut read
 * `drizzle_cloud.__drizzle_migrations`, but the harden script grants back `public` and `admin`
 * only, so neither driver held USAGE there; both raised 42501, the catch swallowed it, and the
 * rule was decoration on every hardened deployment. `information_schema.columns` needs no grant,
 * and both drivers hold rights on `alert_state`. It is a preflight: every other rule reads
 * columns 0030 adds, and against an older database those SELECTs kill the whole pass. Runs first;
 * when it fires, the caller stops.
 */
export async function alertSchemaReadable(db: Tx): Promise<boolean> {
  const raw = await db.execute(
    sql`select count(*)::int as n from information_schema.columns
        where table_schema = 'public'
          and table_name = ${SCHEMA_BEHIND_MARKER.table}
          and column_name = ${SCHEMA_BEHIND_MARKER.column}`,
  ) as unknown;
  const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown })?.rows ?? []) as
    Array<{ n: number | string }>;
  return Number(rows[0]?.n ?? 0) > 0;
}

async function schemaBehindAlert(db: Tx, opts: EvaluateOptions): Promise<Alert | null> {
  if (!opts.driver) return null;
  const raw = await db.execute(
    sql`select count(*)::int as n from information_schema.columns
        where table_schema = 'public'
          and table_name = ${SCHEMA_BEHIND_MARKER.table}
          and column_name = ${SCHEMA_BEHIND_MARKER.column}`,
  ) as unknown;
  // BOTH RESULT SHAPES: `postgres.js` returns the rows AS the array, PGlite returns `{ rows }`.
  // Destructuring the object form throws "is not iterable", which would take down the very pass
  // this preflight exists to keep alive. Measured once already on this file's other raw query.
  const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown })?.rows ?? []) as
    Array<{ n: number | string }>;
  const present = Number(rows[0]?.n ?? 0) > 0;
  if (present) return null;
  return {
    key: `schema_behind:${opts.driver}`,
    kind: "schema_behind",
    severity: "critical",
    title: `The ${opts.driver} host is ahead of the database schema`,
    detail:
      `This ${opts.driver} deployment expects \`${SCHEMA_BEHIND_MARKER.table}.` +
      `${SCHEMA_BEHIND_MARKER.column}\` and the database does not have it, so this host is ` +
      `running against a schema older than the bundle it ships. Code that reads a column this ` +
      `database does not have fails — loudly on a request path, and SILENTLY on any pass that ` +
      `swallows its own errors, including this one. No other alert rule can be evaluated until ` +
      `this is fixed. Run the cloud migrations, then re-run scripts/harden-staff-role.sql for ` +
      `any grant the new migration widened.`,
    count: 1,
    oldestSeconds: null,
    cls: "incident",
    affectedAccounts: null,
    fixHref: "/reliability",
    signature: `behind|${SCHEMA_BEHIND_MARKER.table}.${SCHEMA_BEHIND_MARKER.column}`,
  };
}

/**
 * True when this pass found the database older than the bundle — i.e. the preflight fired and
 * nothing else could be read. {@link runAlertPass} uses it to DELIVER without persisting, because
 * `alert_state` is precisely one of the tables the older schema lacks columns for.
 */
export function isSchemaBehind(alerts: readonly Alert[]): boolean {
  return alerts.length === 1 && alerts[0]!.kind === "schema_behind";
}

/**
 * The last-resort page (`alert-last-resort.ts`): this driver's pass could not use the database
 * (gone, read-only, out of resources, too slow). Fixed text, no time, count, error, host or
 * address, so every repeat is the same bytes and the mail arm's idempotency key holds for the page
 * window.
 */
export function dbUnreadableAlert(driver: AlertDriver): Alert {
  return {
    key: `alert_db_unreadable:${driver}`,
    kind: "alert_db_unreadable",
    severity: "critical",
    cls: "incident",
    title: `The ${driver} alert pass cannot use the database`,
    detail:
      `The ${driver} alert pass failed on the database (unreachable, read-only, out of disk, memory ` +
      `or connections, or too slow to answer), so nothing can be evaluated or sent by this driver ` +
      `until it works again. Repeated hourly while it lasts (mail every 6 h).`,
    count: 1,
    oldestSeconds: null,
    affectedAccounts: null,
    fixHref: null,
    signature: `db_unreadable|${driver}`,
  };
}

const ARM_WORD: { readonly [A in ApiFaultArm]: string } = { api: "API host", worker: "worker" };

type FaultRouteReading = Pick<ApiFaultRouteCount, "route" | "arm" | "faults" | "minutes" | "newest">;

/**
 * What `api_fault_rate` counts for one route and the floor it is judged by, per the arm's grain:
 * calls against the call floor, or — for the worker's entitlements rows — distinct failing minutes
 * against the minute floor. The rule and its sentence both read this, so they cannot disagree.
 */
export function apiFaultReading(
  r: FaultRouteReading, t: AlertThresholds,
): { count: number; floor: number; perMinute: boolean } {
  const perMinute = r.route.startsWith(ENTITLEMENTS_FAULT_ROUTE_PREFIX)
    && ENTITLEMENTS_FAULT_GRAIN[r.arm as ApiFaultArm] === "minute";
  return perMinute
    ? { count: r.minutes, floor: t.apiFaultMinMinutesPerRoute, perMinute }
    : { count: r.faults, floor: t.apiFaultMinPerRoute, perMinute };
}

/**
 * `api_fault_rate`'s title and detail for one route. A route this API served answered 5xx; an
 * `entitlements:` route is a call OUT that failed, and is worded as one, counting what its arm's
 * grain records — calls from the API host, minutes with a failure from the worker.
 */
export function apiFaultRateText(
  r: FaultRouteReading, t: AlertThresholds, now: Date,
): { title: string; detail: string } {
  const window = humanAge(Math.round(t.apiFaultWindowMs / 1000));
  const newest = `Newest ${humanAge(secondsBetween(now, r.newest))} ago.`;
  const { count, floor, perMinute } = apiFaultReading(r, t);
  if (!r.route.startsWith(ENTITLEMENTS_FAULT_ROUTE_PREFIX)) {
    return {
      title: `${r.route} answered ${count} 5xx`,
      detail: `${r.route} returned ${count} 5xx from the ${r.arm} in the last ${window}, past ` +
        `the floor of ${floor}. ${newest}`,
    };
  }
  const who = ARM_WORD[r.arm as ApiFaultArm] ?? r.arm;
  const path = r.route.slice(ENTITLEMENTS_FAULT_ROUTE_PREFIX.length);
  const counted = perMinute ? `in ${count} separate minute(s)` : `${count} times`;
  // A window cut mid-minute touches one more clock minute than it is long, so the count can read 11.
  const touched = Math.ceil(t.apiFaultWindowMs / 60_000) + 1;
  const span = perMinute
    ? `in ${count} of the ${touched} clock minutes the last ${window} touches, past the floor of ${floor} minutes`
    : `${count} times in the last ${window}, past the floor of ${floor}`;
  return {
    title: `calls from the ${who} to the entitlements program failed ${counted}`,
    detail: `Calls from the ${who} to the entitlements program's ${path} failed ${span}: each got no ` +
      `answer inside its budget or a 5xx, and the caller took its fault arm (the last verdict it knew, ` +
      `else allow).` +
      (perMinute ? " The worker records one row per path per minute, so this counts minutes, not calls." : "") +
      ` ${newest}`,
  };
}

export async function evaluateAlerts(db: Tx, opts: EvaluateOptions = {}): Promise<Alert[]> {
  return (await evaluateAlertsWithScope(db, opts)).alerts;
}

/** Every kind unread: what a pass that stopped at the schema preflight looked at. */
function nothingRead(opts: EvaluateOptions): EvaluationScope {
  const kinds = Object.keys(ALERT_KIND_ARMS) as AlertKind[];
  return {
    driver: opts.driver, shards: [], measuredWindows: new Set(),
    unread: new Set(kinds), unreadReasons: new Map(kinds.map((k) => [k, "refused" as const])),
  };
}

/** {@link evaluateAlerts} plus what it looked at — the scope every kind's resolve arm reads. */
export async function evaluateAlertsWithScope(
  db: Tx, opts: EvaluateOptions = {},
  /** `runAlertPass`'s deadline and tag around the first read; a direct evaluation has none. */
  firstRead?: <T>(read: () => Promise<T>) => Promise<T>,
): Promise<{ alerts: Alert[]; scope: EvaluationScope }> {
  const now = opts.now ?? new Date();
  const t: AlertThresholds = { ...DEFAULT_ALERT_THRESHOLDS, ...opts.thresholds };
  const shards = opts.shards ?? [0];
  const alerts: Alert[] = [];
  const unread = new Set<AlertKind>();
  const unreadReasons = new Map<AlertKind, UnreadReason>();
  const markUnread = (kind: AlertKind, why: UnreadReason): void => {
    unread.add(kind);
    unreadReasons.set(kind, why);
  };
  const measuredWindows = new Set<string>();

  // ── PREFLIGHT, BEFORE ANY READ THAT THIS BUNDLE'S MIGRATION MADE POSSIBLE ─────────────
  //
  // If the database is older than this bundle, every rule below raises 42703 on a column that
  // does not exist yet, and the pass dies without saying why. Answer that one question first,
  // out of `information_schema`, and return it ALONE — there is nothing else worth reading.
  const behind = firstRead
    ? await firstRead(() => schemaBehindAlert(db, opts))
    : await schemaBehindAlert(db, opts);
  if (behind) return { alerts: [behind], scope: nothingRead(opts) };

  // Rule 20's one read of the plane, started here so its dial overlaps the reads below. A reader
  // that throws reads as unreachable, the direction that pages.
  const planeRead: Promise<PlaneOpsReading> | null = opts.planeOps
    ? (async () => opts.planeOps!())().catch((): PlaneOpsReading => ({ state: "unreachable" }))
    : null;

  /** Rules 4 and 5's parked set, from the host's reader. One place, so the two rules cannot
   *  disagree about what "on duty" means; `known` is false when no reader was stated or it threw. */
  const parkedOf = async (ids: readonly string[]): Promise<{ parked: Set<string>; known: boolean }> => {
    const reader = opts.parkedAccounts;
    if (reader === null || (reader && ids.length === 0)) return { parked: new Set(), known: true };
    if (!reader) return { parked: new Set(), known: false };
    try {
      return { parked: await reader(ids, now), known: true };
    } catch {
      return { parked: new Set(), known: false };
    }
  };

  // ── 1. no leader heartbeat > threshold ────────────────────────────────────────────────
  //
  // Reads the heartbeat ROW, not `pg_locks`: an advisory lock is session-scoped, so a dead
  // worker's lock does not exist and `pg_locks` can only say "not held right now" — which
  // makes the detection latency equal to the poll interval and the "2 minutes" meaningless.
  // See the migration header.
  const beats = await db
    .select({
      shardIndex: workerHeartbeats.shardIndex,
      instanceId: workerHeartbeats.instanceId,
      beatAt: workerHeartbeats.beatAt,
      leader: workerHeartbeats.leader,
      // Rules 1b and 10's columns. Every one is a count, a flag or a timestamp the worker
      // computes about itself, and every one is on the staff allowlist by name — this select is
      // run by the API driver over the blind role, so a column that is not granted is 42501 on
      // the whole pass, not on one rule.
      degraded: workerHeartbeats.degraded,
      mailboxes: workerHeartbeats.mailboxes,
      expected: workerHeartbeats.expected,
      quarantined: workerHeartbeats.quarantined,
      lastCycleAt: workerHeartbeats.lastCycleAt,
      startedAt: workerHeartbeats.startedAt,
      aiCircuitOpenSince: workerHeartbeats.aiCircuitOpenSince,
      degradedSince: workerHeartbeats.degradedSince,
      stoppingAt: workerHeartbeats.stoppingAt,
    })
    .from(workerHeartbeats);
  const bySh = new Map(beats.map((b) => [Number(b.shardIndex), b]));
  const stoppingWorkerDegradations = new Set(beats
    .filter((beat) => beat.stoppingAt !== null)
    .map((beat) => `worker_degraded:${beat.shardIndex}`));
  // A graceful drain marks the shard before surrender. A new claim clears the marker.
  // Bound the silence even if the replacement never starts. A lost lock alone is no drain.
  const drainMuted = new Set<string>();
  for (const beat of beats) {
    if (!beat.stoppingAt) continue;
    const age = now.getTime() - new Date(beat.stoppingAt).getTime();
    if (age < 0 || age >= 30 * 60_000) continue;
    drainMuted.add(`worker_down:${beat.shardIndex}`);
    drainMuted.add(`worker_degraded:${beat.shardIndex}`);
    if (beat.shardIndex === 0) drainMuted.add("alert_driver_dark:worker");
  }
  if (shards.length && shards.every((shard) => drainMuted.has(`worker_down:${shard}`))) {
    drainMuted.add("sync_lag:critical");
  }
  for (const shard of shards) {
    const beat = bySh.get(shard);
    const staleSeconds = beat ? secondsBetween(now, beat.beatAt) : null;
    const stale = !beat || (staleSeconds ?? Infinity) * 1000 > t.leaderStaleMs;
    if (!stale && beat.leader) continue;
    // A surrender stamps beat_at itself. Until the grace period passes it is a handover.
    alerts.push({
      key: `worker_down:${shard}`,
      kind: "worker_down",
      severity: stale ? "critical" : "warning",
      title: stale ? `Sync worker (shard ${shard}) is not running.` : `Shard ${shard} is waiting for a leader.`,
      detail: !beat
        ? `No leader has ever written a heartbeat for shard ${shard}.`
        : !beat.leader
          ? `The worker handed back shard ${shard} ${humanAge(staleSeconds)} ago. No successor has claimed it yet.`
          : `The last leader heartbeat from ${beat.instanceId} was ${humanAge(staleSeconds)} ago ` +
            `(threshold ${humanAge(Math.round(t.leaderStaleMs / 1000))}). No mailbox is syncing on shard ${shard}.`,
      count: 1,
      oldestSeconds: staleSeconds,
      cls: stale ? "incident" : "signal",
      affectedAccounts: null,
      fixHref: "/worker",
    });
  }

  // 1b. The leader is alive and reporting itself degraded — the fault a liveness check is blind
  // to: `degraded` derives from named causes, so a leader holding the lock and beating while
  // unable to work looks healthy to rule 1. Sustained, not instantaneous: `degraded` is true for
  // a normal boot and briefly on roster churn; the threshold is one a booting worker clears and a
  // stuck one does not. Measured from `degraded_since` (cloud 0030) — a duration, not an uptime:
  // the old `started_at` form suppressed a boot and nothing afterwards, so a one-beat flip on a
  // day-old leader paged as critical. The stamp lives on the row, so a handover keeps a fault's
  // true age. NULL is both "healthy" and "no beat under a stamping build"; neither may page.
  for (const shard of shards) {
    const beat = bySh.get(shard);
    if (!beat?.degraded || !beat.degradedSince) continue;
    const beatAgeSeconds = secondsBetween(now, beat.beatAt);
    // A graceful stop keeps the last degradation in effect until the successor reports.
    const stoppingAt = beat.stoppingAt;
    if (stoppingAt === null && (!beat.leader || (beatAgeSeconds ?? Infinity) * 1000 > t.leaderStaleMs)) continue;
    const degradedSeconds = secondsBetween(now, beat.degradedSince);
    const ageAtObservation = secondsBetween(stoppingAt ?? now, beat.degradedSince);
    if ((ageAtObservation ?? 0) * 1000 <= t.workerDegradedMs) continue;
    const upSeconds = secondsBetween(now, beat.startedAt);
    alerts.push({
      key: `worker_degraded:${shard}`,
      kind: "worker_degraded",
      severity: "critical",
      title: `Sync worker (shard ${shard}) is running but degraded`,
      detail:
        (stoppingAt !== null
          ? `The worker for shard ${shard} (${beat.instanceId}) is stopping after reporting itself DEGRADED for `
          : `The leader for shard ${shard} (${beat.instanceId}) is beating normally ` +
            `(${humanAge(beatAgeSeconds)} ago) and has been reporting itself DEGRADED for `) +
        `${humanAge(degradedSeconds)} — past the ` +
        `${humanAge(Math.round(t.workerDegradedMs / 1000))} allowance that lets a boot and a ` +
        `roster churn settle. It has been up for ${humanAge(upSeconds)}, and holds ` +
        `${beat.mailboxes} of ${beat.expected} expected mailbox(es), ` +
        `${beat.quarantined} quarantined, and its last successful cycle was ` +
        `${humanAge(secondsBetween(now, beat.lastCycleAt))} ago. A liveness check cannot see ` +
        `this: the process is alive and the work is not happening. The worker's /health names ` +
        `the cause.`,
      count: 1,
      // The condition's state, named rather than defaulted: the default signature is
      // `severity|count` and this rule's count is always 1, so an unchanging signature would
      // hold the page for the whole unchanged interval however far the roster drifted. The
      // three numbers here are what an operator would notice changing.
      signature: `degraded|${beat.mailboxes}/${beat.expected}|${beat.quarantined}`,
      // Worse is more expected mailboxes missing, or more quarantined.
      levels: [Math.max(0, beat.expected - beat.mailboxes), beat.quarantined],
      // THE AGE OF THE CONDITION, not of the process — they are different numbers and this
      // field is the one an operator reads as "how long has this been broken".
      oldestSeconds: degradedSeconds,
      cls: "incident",
      affectedAccounts: null,
      fixHref: "/worker",
    });
  }

  // 3. `outbound_sends` pending > threshold. `pending` is a reservation, not a delivery: the row
  // is written before SMTP is touched, so one older than the threshold means the process that
  // reserved it died mid-flight. Never auto-resent (the resolver checks Sent first) — precisely
  // why a human has to be told the queue is not draining. What this rule now means is "the
  // reconciler is not draining", not "a sender died": a reconciling pass examines every stale
  // reservation once a minute, so a row that reaches this threshold has survived several of its
  // cycles. See {@link AlertThresholds.stuckSendMs} for the arithmetic.
  const stuckBefore = new Date(now.getTime() - t.stuckSendMs);
  const stuck = await db
    .select({
      count: sql<number>`count(*)::int`,
      // The blast radius, counted in the same aggregate rather than a second query: a queue of
      // forty stuck sends belonging to one account is a broken mailbox, and forty belonging to
      // forty is a broken sender. `account_id` is on the staff allowlist for this table.
      accounts: sql<number>`count(distinct ${outboundSends.accountId})::int`,
      oldest: sql<Date | null>`min(${outboundSends.createdAt})`,
    })
    .from(outboundSends)
    .where(and(eq(outboundSends.status, "pending"), lt(outboundSends.createdAt, stuckBefore)));
  const stuckCount = Number(stuck[0]?.count ?? 0);
  const stuckAccounts = Number(stuck[0]?.accounts ?? 0);
  if (stuckCount > 0) {
    const oldest = stuck[0]?.oldest ? new Date(stuck[0].oldest as unknown as string) : null;
    const oldestSeconds = secondsBetween(now, oldest);
    alerts.push({
      key: "sends_stuck",
      kind: "sends_stuck",
      severity: "critical",
      title: `${stuckCount} send${stuckCount === 1 ? " is" : "s are"} stuck pending`,
      detail:
        `${stuckCount} outbound_sends row(s) have been 'pending' longer than ` +
        `${humanAge(Math.round(t.stuckSendMs / 1000))}; the oldest is ${humanAge(oldestSeconds)} old. ` +
        `The reconciling pass has had several cycles at these and has not resolved them. ` +
        `The user believes these were sent. They are never auto-resent.`,
      count: stuckCount,
      oldestSeconds,
      cls: "incident",
      affectedAccounts: stuckAccounts,
      fixHref: "/actions",
    });
  }

  // 4. Sync lag > threshold on any mailbox the worker is on duty for. The old population was
  // every `status <> 'disabled'` row — half the roster predicate: `loadEnabledMailboxes` also
  // drops accounts the host's reader says are parked, and a parked account leaves `connected`
  // rows the roster deliberately does not sync, so this rule paged forever about a state working
  // as intended. The duty set comes from one reader, `EvaluateOptions.parkedAccounts`, so the
  // roster and the pager cannot answer differently. A quarantined mailbox is in scope;
  // `last_sync_at IS NULL` falls back to `created_at`. Grouped by account. The cut is threshold +
  // sustain: a healthy serialized scan's tail reaches `syncLagMs` itself, so a mailbox counts
  // only once it has aged through one further full period with no scan advancing it.
  const lagBefore = new Date(now.getTime() - (t.syncLagMs + t.syncLagSustainMs));
  const criticalBefore = new Date(now.getTime() - t.syncLagCriticalMs);
  // The mailbox's last sign of life: a completed cycle, else a cycle that read it and ended on
  // one of our ceilings before any completed (`sync_progress_at`, mail 0130), else its creation.
  // A first import that keeps reading is alive; one that stops reading pages as before.
  const lastAlive = sql`coalesce(${mailboxes.lastSyncAt}, ${mailboxes.syncProgressAt}, ${mailboxes.createdAt})`;
  // Match the worker's authRetryDeadline. Once retries end the mailbox needs sign-in.
  // Other failures and undated rejections remain on duty.
  const signInCut = new Date(now.getTime() - 24 * 60 * 60_000);
  const syncDuty = and(
    ne(mailboxes.status, "disabled"),
    or(ne(mailboxes.status, "error"), isNull(mailboxes.errorCode), ne(mailboxes.errorCode, "auth"),
      isNull(mailboxes.failedAt), gt(mailboxes.failedAt, signInCut)),
  );
  const roster = alertRoster(db);
  const laggingByAccount = await roster
    .select({
      accountId: mailboxes.accountId,
      count: sql<number>`count(*)::int`,
      // The CRITICAL-tier members of the same population — counted per mailbox, not derived
      // from the group's oldest, so the copy can say how many owners are genuinely cut off
      // instead of ascribing the worst mailbox's state to all of them.
      criticalCount: sql<number>`count(*) filter (where ${lastAlive} < ${criticalBefore.toISOString()}::timestamptz)::int`,
      oldest: sql<Date | null>`min(${lastAlive})`,
      // The warning tier's own oldest — the members NOT past the critical cut — so each row
      // below reports the age of its own population rather than borrowing the other's.
      oldestWarning: sql<Date | null>`min(${lastAlive}) filter (where ${lastAlive} >= ${criticalBefore.toISOString()}::timestamptz)`,
    })
    .from(mailboxes)
    .where(and(
      syncDuty,
      // AN ISO STRING WITH AN EXPLICIT CAST, NOT A `Date` — the rule `mail-service.ts`
      // states at length, and this is the second place it has bitten. The left side is a
      // raw `coalesce(...)` fragment, so drizzle cannot infer a column type for the
      // comparison and postgres-js binds the parameter against the type Postgres describes
      // for `$n`, which is TEXT; handed a `Date` it throws `ERR_INVALID_ARG_TYPE`. PGlite
      // binds a `Date` happily, so the unit suite was green while every production pass
      // died — which the worker e2e caught only because the pass now LOGS its own
      // failure instead of swallowing it.
      sql`${lastAlive} < ${lagBefore.toISOString()}::timestamptz`,
    ))
    .groupBy(mailboxes.accountId);

  const { parked, known: dutyKnown } = await parkedOf(laggingByAccount.map((r) => r.accountId));
  const onDuty = laggingByAccount.filter((r) => !parked.has(r.accountId));
  const lagCount = onDuty.reduce((n, r) => n + Number(r.count), 0);
  const parkedCount = laggingByAccount
    .filter((r) => parked.has(r.accountId))
    .reduce((n, r) => n + Number(r.count), 0);

  // The tier is the identity, because the sentence is a claim and the page schedule follows the
  // key. "Their owners are not receiving mail" was the copy at every lag; at thirty minutes it is
  // an overclaim. Two rows now, each counting its own mailboxes (a review caught the grouped
  // version re-smuggling the overclaim): `sync_lag` — the sustained-warning tier; a throttling
  // provider produces this and resolves itself. `sync_lag:critical` — mailboxes past
  // `syncLagCriticalMs`, where the strong sentence is the plain truth. A separate key
  // deliberately, not a severity flip on one key: crossing the tier creates a new `alert_state`
  // row whose NULL `notified_at` the claim machinery pages immediately, retries after a failed
  // delivery, and survives a crash — the properties a same-key escalation was twice shown to
  // lose. Key splits ship to both alert drivers in one deploy window.
  const effectiveMs = t.syncLagMs + t.syncLagSustainMs;
  const criticalCount = onDuty.reduce((n, r) => n + Number(r.criticalCount), 0);
  const warningCount = lagCount - criticalCount;
  const parkedSuffix = parkedCount > 0
    // The exclusion is STATED, not silent. An operator who knows five mailboxes are stale
    // and reads "3" must be able to see where the other two went without reading this file.
    ? ` (${parkedCount} further stale mailbox(es) belong to accounts this deployment has ` +
      `PARKED and is deliberately not syncing — not counted.)`
    : "";
  const minDate = (ds: Array<Date | null>): Date | null =>
    ds.reduce<Date | null>((min, d) => (d && (!min || d < min) ? d : min), null);
  // What the page may claim follows what was measured: without a parked set, "on duty" and
  // "not receiving mail" would be said about accounts that may be parked on purpose.
  const dutyNoun = dutyKnown ? "mailbox(es) the worker is on duty for" : "mailbox(es)";
  const dutyUnknown = " Which accounts are parked could not be read, so this may include " +
    "mailboxes that are deliberately not synced.";

  // The promotion: how many accounts, as a share of how many there are. The warning tier is a
  // signal by default — a handful of mailboxes past the sustain cut is a throttling provider,
  // resolves itself, and was paging a human every time; what makes it an incident is population.
  // Two arms because one number cannot serve both sizes of deployment: three accounts is most of
  // a small one and noise on a large one; a fifth of everybody is an outage. The denominator is
  // the on-duty account count, read as a count, parked accounts excluded from both sides. Counted
  // over the warning tier's own accounts, not `onDuty.length`: that includes critical accounts,
  // and using it promoted the warning row on a population it does not describe — a second page
  // with a wrong number in it, the number an operator sizes the incident from.
  const laggingAccounts = onDuty
    .filter((r) => Number(r.count) - Number(r.criticalCount) > 0).length;
  if (warningCount > 0) {
    const [dutyRow] = await roster
      .select({ n: sql<number>`count(distinct ${mailboxes.accountId})::int` })
      .from(mailboxes)
      .where(syncDuty);
    const dutyAccountsRaw = Number(dutyRow?.n ?? 0);
    // The parked set is only known for the LAGGING accounts (that is what was asked about), so the
    // denominator can only be corrected by the parked accounts we actually measured. That
    // under-corrects — parked accounts that are not lagging stay in the denominator — which makes
    // the computed share SMALLER than the truth and the promotion HARDER, never easier. The safe
    // direction for a rule whose promotion wakes somebody.
    const dutyAccounts = Math.max(1, dutyAccountsRaw - parked.size);
    const lagShare = laggingAccounts / dutyAccounts;
    const lagWide = laggingAccounts >= t.syncLagWideAccounts || lagShare >= t.syncLagWideFraction;

    const oldestSeconds = secondsBetween(now, minDate(
      onDuty.map((r) => (r.oldestWarning ? new Date(r.oldestWarning as unknown as string) : null)),
    ));
    alerts.push({
      key: "sync_lag",
      kind: "sync_lag",
      severity: "warning",
      title: `${warningCount} mailbox${warningCount === 1 ? "" : "es"} behind by more than ` +
        `${humanAge(Math.round(effectiveMs / 1000))}`,
      detail:
        `${warningCount} ${dutyNoun} have not synced within ` +
        `${humanAge(Math.round(effectiveMs / 1000))}; the worst of them is ` +
        `${humanAge(oldestSeconds)} behind.` +
        (dutyKnown ? " Mail delivery to them is delayed." : dutyUnknown) +
        (lagWide
          ? ` ${laggingAccounts} of ${dutyAccounts} on-duty account(s) are affected ` +
            `(${Math.round(lagShare * 100)}%) — past the promotion cut, so this is being treated ` +
            `as an incident rather than an observation.`
          : ` ${laggingAccounts} of ${dutyAccounts} on-duty account(s) are affected ` +
            `(${Math.round(lagShare * 100)}%), below the cut at which a slow scan stops being the ` +
            `likelier explanation.`) + parkedSuffix,
      count: warningCount,
      oldestSeconds,
      // A SIGNAL until the population says otherwise — see the promotion block above.
      cls: lagWide ? "incident" : "signal",
      affectedAccounts: laggingAccounts,
      fixHref: "/worker",
      // The class is part of the state, so it belongs in the signature: without it a lag that
      // spreads from two accounts to twenty at an unchanged mailbox count would flip to an
      // incident and then sit on the signal's own confirmation for the whole unchanged interval,
      // which is the same suppression the tier keys were split to avoid.
      // Counts BUCKETED: mailboxes cross the sustain cut on most passes of a slow scan, and a
      // raw count re-paged each time. A doubling of either population is the change that pages.
      signature: `${lagWide ? "incident" : "signal"}|${pow2Floor(warningCount)}|${pow2Floor(laggingAccounts)}`,
      levels: [pow2Floor(warningCount), pow2Floor(laggingAccounts)],
    });
  }
  if (criticalCount > 0) {
    const criticalAccounts = onDuty.filter((r) => Number(r.criticalCount) > 0).length;
    const oldestSeconds = secondsBetween(now, minDate(
      onDuty.map((r) => (r.oldest ? new Date(r.oldest as unknown as string) : null)),
    ));
    alerts.push({
      key: "sync_lag:critical",
      kind: "sync_lag",
      severity: "critical",
      title: `${criticalCount} mailbox${criticalCount === 1 ? "" : "es"} behind by more than ` +
        `${humanAge(Math.round(t.syncLagCriticalMs / 1000))}`,
      detail:
        `${criticalCount} ${dutyNoun} have not synced within ` +
        `${humanAge(Math.round(t.syncLagCriticalMs / 1000))}; the worst is ` +
        `${humanAge(oldestSeconds)} behind.` +
        (dutyKnown
          ? ` ${criticalCount === 1 ? "Its owner is" : "Their owners are"} not receiving mail.`
          : dutyUnknown) +
        parkedSuffix,
      count: criticalCount,
      oldestSeconds,
      // ALWAYS an incident, whatever the population: at two hours the sentence "their owners are
      // not receiving mail" is the plain truth, and it is true of one owner as much as of forty.
      // The promotion above is about the WARNING tier only.
      cls: "incident",
      affectedAccounts: criticalAccounts,
      fixHref: "/worker",
      // The worst age in doubling buckets: a lag that keeps growing re-pages about once per
      // doubling, and one that stands still falls to the daily reminder. The third level is the
      // mail policy's page line (`SYNC_LAG_PAGE_ACCOUNTS`): reaching it is a worsening, so a
      // third account arriving in its own pass pages at once instead of waiting for a reminder.
      signature: `critical|${pow2Floor(criticalCount)}|${syncLagAgeBucket(oldestSeconds)}`,
      levels: [
        pow2Floor(criticalCount), syncLagAgeRank(oldestSeconds),
        criticalAccounts >= SYNC_LAG_PAGE_ACCOUNTS ? 1 : 0,
      ],
    });
  }

  // 5. Accounts at their storage cap. The population is the host's `accountsAtCap` reader —
  // counted stored-body bytes at or over the account's cap. Parked accounts are subtracted on
  // rule 4's argument: a parked account ingests nothing, so nothing is withheld from it. One
  // grouped alert, not one per account — bounded, content-free (a count and two byte figures),
  // and the operator's remedy is the same whoever is in it. Warning, not critical: the product is
  // behaving as specified — mail still arrives and organizes, the user has been told — but a
  // human should know who is bumping the ceiling before the support mail arrives.
  // No reader is UNREAD, never "nobody at a cap"; a reading short of its population is PARTIAL:
  // what it found is paged and said to be partial, and its silence clears nothing.
  let atCap: readonly AtCapAccount[] = [];
  let capShort: { read: number; total: number } | null = null;
  if (opts.accountsAtCap === undefined) markUnread("storage_at_cap", "no_reader");
  else if (opts.accountsAtCap !== null) {
    try {
      const reading = await opts.accountsAtCap(db, now);
      atCap = reading.atCap;
      if (reading.read < reading.total) {
        capShort = { read: reading.read, total: reading.total };
        markUnread("storage_at_cap", "partial");
      }
    } catch (err) {
      const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
      if (code !== "42501") throw err;
      markUnread("storage_at_cap", "refused");
    }
  }
  const { parked: capParked } = await parkedOf(atCap.map((r) => r.accountId));
  const atCapOnDuty = atCap.filter((r) => !capParked.has(r.accountId));
  if (atCapOnDuty.length > 0) {
    const worst = atCapOnDuty.reduce((m, r) => (r.bytes - r.storageBytesLimit > m.bytes - m.storageBytesLimit ? r : m));
    // ── THE ESCALATION: one account bumping a ceiling, or a pass that has stopped ─────────
    //
    // The rolling window is supposed to trim an account BEFORE it reaches its cap, so a single
    // at-cap account is the trim lagging behind one unusually heavy mailbox — worth knowing,
    // not worth waking anybody. Five at once is a different claim entirely: the trim is not a
    // per-account behaviour, so five accounts reaching the ceiling together is the evict pass
    // not running, and every one of those customers is having new mail withheld from the
    // hosted store while it stays broken.
    const capWide = atCapOnDuty.length >= t.storageCapWideAccounts;
    alerts.push({
      key: "storage_at_cap",
      kind: "storage_at_cap",
      severity: "warning",
      title: `${atCapOnDuty.length} account${atCapOnDuty.length === 1 ? " is" : "s are"} at the storage cap`,
      detail:
        `${atCapOnDuty.length} on-duty account(s) hold stored mail bodies at or over their plan's ` +
        `storage cap. The rolling window should be trimming these before they reach the cap ` +
        `(worker storage_evict_pass), so an account HERE means the trim is lagging or broken — ` +
        `ingest is evicting inline per message meanwhile, and IMAP is untouched. The largest overshoot is ` +
        `${worst.bytes - worst.storageBytesLimit} bytes over a ${worst.storageBytesLimit}-byte cap.` +
        (capParked.size > 0
          ? ` (${capParked.size} further at-cap account(s) are parked by their subscription's ` +
            `entitlement and ingest nothing — not counted.)`
          : "") +
        (capWide
          ? ` ${atCapOnDuty.length} accounts reaching the ceiling together is not a per-account ` +
            `pattern: THE EVICT PASS IS BROKEN. Check worker storage_evict_pass.`
          : "") +
        (capShort
          ? ` Partial reading: ${capShort.read} of ${capShort.total} accounts read, the largest ` +
            `first; the rest are not counted.`
          : ""),
      count: atCapOnDuty.length,
      oldestSeconds: null,
      // A signal at one or two accounts; an incident once the count says the pass itself stopped.
      cls: capWide ? "incident" : "signal",
      affectedAccounts: atCapOnDuty.length,
      fixHref: capWide ? "/worker" : "/accounts",
      // The class joins the signature for `sync_lag`'s reason: the default is `severity|count`,
      // severity never moves on this rule, and a count that crosses the cut must re-page rather
      // than inherit the signal's confirmation.
      signature: `${capWide ? "incident" : "signal"}|${atCapOnDuty.length}`,
    });
  }

  // 6. A paying account's mailboxes refused at sign-in for an hour, one alert per account. No reader is
  // UNREAD and a short reading PARTIAL, on rule 5's terms: neither clears a standing row.
  if (opts.refusedSignIns === undefined) markUnread("sign_in_refused", "no_reader");
  else if (opts.refusedSignIns !== null) {
    try {
      const reading = await opts.refusedSignIns(db, now);
      if (reading.read < reading.total) markUnread("sign_in_refused", "partial");
      alerts.push(...reading.refused.map((a) => refusedSignInAlert(a, now)));
    } catch (err) {
      const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
      if (code !== "42501") throw err;
      markUnread("sign_in_refused", "refused");
    }
  }

  // 8. A paired native device that stopped syncing. The population is `devices.last_synced_at`
  // (mail 0064): stamped only by a poll whose cursor sits at the horizon, so "quiet" covers a
  // mirror stuck re-paging its backlog and a session killed by reuse detection. Every read is a
  // named column on the staff allowlist — ids, kinds and timestamps, never a whole row or token
  // column: this rule's first form was a SECURITY DEFINER carrier and the staff attestation
  // refused it; mail 0068 retired that function. The moved-on gate reads
  // `mailboxes.last_sync_at`. The isolation is part of the rule: only insufficient_privilege is
  // swallowed; anything else fails the pass loudly. Per-device keys — paired devices are tens
  // fleet-wide, and a grouped count would hide which mirror is dead.
  const deviceStaleCut = new Date(now.getTime() - t.deviceSyncStaleMs);
  const deviceArmCut = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
  try {
    // ONE STATEMENT FOR EVERY DEVICE, both arms, however many are stale: the moved-on and armed
    // probes as EXISTS over the same named columns, so the count never multiplies the statements.
    const movedOnSince = (at: AnyPgColumn) => exists(db.select({ one: sql`1` }).from(mailboxes)
      .where(and(eq(mailboxes.accountId, devices.accountId), gt(mailboxes.lastSyncAt, at))));
    const candidates = await db
      .select({
        id: devices.id,
        accountId: devices.accountId,
        kind: devices.kind,
        lastSyncedAt: devices.lastSyncedAt,
        createdAt: devices.createdAt,
      })
      .from(devices)
      .where(and(
        ne(devices.kind, "web"),
        or(
          and(
            isNotNull(devices.lastSyncedAt), lt(devices.lastSyncedAt, deviceStaleCut),
            movedOnSince(devices.lastSyncedAt),
            exists(db.select({ one: sql`1` }).from(sessions).where(and(
              eq(sessions.deviceId, devices.id),
              // An unrevoked session can outlive the installation. Keep the
              // same detection window for a silent client as for a revocation.
              or(
                and(isNull(sessions.revokedAt), gt(sessions.lastSeenAt, deviceArmCut)),
                gt(sessions.revokedAt, deviceArmCut),
              ),
            ))),
          ),
          // The never-synced arm — see its block below for why a NULL stamp is an assertion.
          and(
            isNull(devices.lastSyncedAt), lt(devices.createdAt, deviceStaleCut),
            movedOnSince(devices.createdAt),
            exists(db.select({ one: sql`1` }).from(sessions).where(and(
              eq(sessions.deviceId, devices.id),
              isNull(sessions.revokedAt),
              gt(sessions.lastSeenAt, deviceStaleCut),
            ))),
          ),
        ),
      ));
    for (const d of candidates) {
      if (d.lastSyncedAt == null) continue;
      const staleSeconds = secondsBetween(now, d.lastSyncedAt);
      alerts.push({
        key: `device_sync_stale:${d.id}`,
        kind: "device_sync_stale",
        // WARNING, not critical: mail is safe on the account and the webapp still shows it —
        // what is broken is one device's mirror, and the person may not know.
        severity: "warning",
        title: `A paired ${d.kind} device has not synced in ${humanAge(staleSeconds)}`,
        detail:
          `Device ${d.id} (kind ${d.kind}) last reached the sync horizon ` +
          `${humanAge(staleSeconds)} ago (threshold ${humanAge(Math.round(t.deviceSyncStaleMs / 1000))}), ` +
          `and its account has synced since. A session was active or revoked within 14 days. ` +
          `Check whether the device can still receive changes.`,
        count: 1,
        oldestSeconds: staleSeconds,
        // A SIGNAL. The mail is safe on the account and the webapp still shows it; what broke is
        // ONE device's mirror, and the remedy is a support conversation with its owner rather
        // than a night shift. It stays on the board until it clears, which is what it is owed.
        cls: "signal",
        affectedAccounts: 1,
        fixHref: `/accounts/${d.accountId}`,
      });
    }

    // The never-synced arm — the exclusion the first incident proved wrong. The stamped arm
    // requires `last_synced_at IS NOT NULL` on the argument that never-synced asserts nothing;
    // then the incident arrived exactly there — every wedged mirror is NULL until it first
    // converges. So a NULL stamp older than the threshold IS an assertion, measured from the
    // row's own `created_at`: paired that long ago, never once current, account moved on. The
    // armed gate is narrower: a live session still making requests (`last_seen_at` inside the
    // same threshold). Both halves load-bearing: a never-synced device with a revoked session is
    // a pairing taken back; one with an unrevoked but frozen session is a dead pairing handshake.
    // The stamped arm keeps its wider revoked-within-14-days window: there a working mirror went
    // dark and its person does not know.
    for (const d of candidates) {
      if (d.lastSyncedAt != null) continue;
      const staleSeconds = secondsBetween(now, d.createdAt);
      alerts.push({
        key: `device_sync_stale:${d.id}`,
        kind: "device_sync_stale",
        severity: "warning",
        title: `A paired ${d.kind} device has NEVER completed a sync (paired ${humanAge(staleSeconds)} ago)`,
        detail:
          `Device ${d.id} (kind ${d.kind}) was paired ${humanAge(staleSeconds)} ago ` +
          `(threshold ${humanAge(Math.round(t.deviceSyncStaleMs / 1000))}) and has never once reached ` +
          `the sync horizon, while its account has changes it never received. Its session is live ` +
          `and still making requests — the mirror has been wedged since pairing, and the person ` +
          `in front of it is looking at an empty or frozen mailbox.`,
        count: 1,
        oldestSeconds: staleSeconds,
        cls: "signal",
        affectedAccounts: 1,
        fixHref: `/accounts/${d.accountId}`,
      });
    }
  } catch (err) {
    const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    // 42501 insufficient_privilege: a handle the provisioner's grants have not reached yet.
    // Everything else stays fatal — a swallowed real fault is a silenced pager.
    if (code !== "42501") throw err;
    markUnread("device_sync_stale", "refused");
  }

  // 8b. A deviceless session that stopped converging — the browser-door install. The population
  // `device_sync_stale` cannot see: sessions with `device_id IS NULL` (mail 0061) plus sessions
  // whose device row is kind 'web'. Read from `sessions.last_synced_at` (mail 0070). Three gates,
  // each carrying half the false-positive load: a non-NULL stamp — the session proved it is a
  // sync client once (a REST-only caller can never fire; the cost is that an install wedged from
  // its very first pull is invisible here — the device rule's never-synced arm covers named
  // devices); `last_seen_at` inside the threshold — still making requests (a closed tab freezes
  // both stamps and ages out; the wedged incident rotated four times an hour for five days); and
  // the account moved on — the same `mailboxes.last_sync_at` evidence as rule 8. Same isolation
  // posture: only 42501 is swallowed.
  try {
    const staleSessions = await staleBrowserSessions(db, deviceStaleCut);
    for (const s of staleSessions) {
      if (s.lastSyncedAt == null) continue; // isNotNull above; narrows the type
      const staleSeconds = secondsBetween(now, s.lastSyncedAt);
      const shape = s.deviceKind === "web" ? "paired web device" : "deviceless install";
      alerts.push({
        key: `session_sync_stale:${s.id}`,
        kind: "session_sync_stale",
        // WARNING for rule 8's reason: the mail is safe, one install's mirror is what broke.
        severity: "warning",
        title: `A signed-in ${shape} has not synced in ${humanAge(staleSeconds)}`,
        detail:
          `Session ${s.id} (${shape}) last reached the sync horizon ${humanAge(staleSeconds)} ago ` +
          `(threshold ${humanAge(Math.round(t.deviceSyncStaleMs / 1000))}), is still making requests, ` +
          `and its account has newer changes it never received. The person in front of it is ` +
          `reading stale mail and the client cannot say so.`,
        count: 1,
        oldestSeconds: staleSeconds,
        cls: "signal",
        affectedAccounts: 1,
        fixHref: `/accounts/${s.accountId}`,
      });
    }
  } catch (err) {
    const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code !== "42501") throw err;
    markUnread("session_sync_stale", "refused");
  }

  // 9. Refresh-token reuse revoked a family — an attack or a broken client, never routine.
  // `auth_events.event = 'refresh_reuse_revoked'`, written by `rotateRefresh`'s reuse branch in
  // the same transaction as the family sweep; before that row existed the only record was raw
  // session rows, and the person whose session died was told nothing. Keyed per account, not per
  // event: one broken client replaying one stale token writes a burst of rows, and the remedy is
  // account-shaped. The window makes the rule self-resolving — `alert_state` keeps the history
  // after the key stops firing. Isolation: `auth_events` columns are on the staff allowlist
  // (never `device`, which carries a client-chosen user-agent, and never `ip`); only 42501 is
  // swallowed.
  try {
    // `refresh_attempt_revoked` (a named kill presented under another name) is NOT read here: this
    // rule counts stolen-token sweeps, and that sweep is also what a late answer to a browser leaves.
    const reuseCut = new Date(now.getTime() - t.reuseRevokedWindowMs);
    const reuseRows = await db
      .select({ accountId: authEvents.accountId, at: authEvents.at })
      .from(authEvents)
      .where(and(eq(authEvents.event, "refresh_reuse_revoked"), gt(authEvents.at, reuseCut)));
    const byAccount = new Map<string, { count: number; oldest: Date }>();
    for (const r of reuseRows) {
      const key = r.accountId ?? "unknown";
      const cur = byAccount.get(key);
      if (!cur) byAccount.set(key, { count: 1, oldest: r.at });
      else {
        cur.count += 1;
        if (r.at < cur.oldest) cur.oldest = r.at;
      }
    }
    for (const [accountId, agg] of byAccount) {
      const oldestSeconds = secondsBetween(now, agg.oldest);
      alerts.push({
        key: `session_reuse_revoked:${accountId}`,
        kind: "session_reuse_revoked",
        // WARNING, not critical: the family is already dead — the defense fired. What needs a
        // human is the QUESTION it leaves behind (stolen token, or a client rotating wrongly).
        severity: "warning",
        // DETECTIONS, deliberately not "families" (a review caught the overstatement): several
        // consumed tokens of ONE family replayed concurrently write one row each, and the
        // family id lives in the un-granted `device` column this handle cannot read — so the
        // honest number this query CAN produce is how many times the detector fired.
        title: `Refresh-token reuse detected ${agg.count === 1 ? "once" : `${agg.count} times`} on one account`,
        detail:
          `Reuse detection fired ${agg.count === 1 ? "once" : `${agg.count} times`} on account ` +
          `${accountId} within the last ${humanAge(Math.round(t.reuseRevokedWindowMs / 1000))}, ` +
          `revoking the presented token's session family each time (several detections can name ` +
          `one family). A consumed refresh token was presented again outside the concurrency ` +
          `grace — either a stolen token was replayed or a client's rotation is broken. The ` +
          `account's auth trail (auth_events) carries the family id on each row.`,
        count: agg.count,
        oldestSeconds,
        // A SIGNAL, and the reason is in the rule's own header: the family is already dead. The
        // defence fired, the token is worthless, and what is left is a QUESTION for daylight —
        // stolen token, or a client rotating wrongly. The escalation below is where it stops
        // being a question about one person.
        cls: "signal",
        affectedAccounts: 1,
        fixHref: accountId === "unknown" ? "/accounts" : `/accounts/${accountId}`,
      });
    }

    // 9b. The same detection across a population — an attack, or a broken release. One account
    // replaying tokens is a client bug or one stolen credential, and the per-account signals say
    // so without waking anybody. Three separate accounts inside the window is a different claim:
    // somebody working through stolen tokens, or a release that broke rotation for every client
    // that took it — both need a person now, and neither is visible from any one per-account row.
    // The per-account signals keep firing underneath; this is an additional row, and resolving
    // the members individually is how the pattern shrinks back below the cut. Distinct accounts,
    // never the event count — one client retrying in a loop writes a burst on one account, and
    // counting rows would call that an attack.
    if (byAccount.size >= t.reuseWideAccounts) {
      const total = [...byAccount.values()].reduce((n, a) => n + a.count, 0);
      const oldest = [...byAccount.values()]
        .reduce<Date | null>((min, a) => (!min || a.oldest < min ? a.oldest : min), null);
      alerts.push({
        key: "credential_replay_wide",
        kind: "credential_replay_wide",
        severity: "critical",
        title: `Refresh-token reuse detected on ${byAccount.size} separate accounts`,
        detail:
          `Reuse detection fired ${total} time(s) across ${byAccount.size} DISTINCT account(s) ` +
          `within the last ${humanAge(Math.round(t.reuseRevokedWindowMs / 1000))} (cut: ` +
          `${t.reuseWideAccounts} accounts). One account replaying tokens is a client bug or one ` +
          `stolen credential; this many separate accounts is either credential replay at scale ` +
          `or a client release that broke refresh rotation for everyone who took it. Each ` +
          `account's own detection is listed separately as a signal.`,
        count: byAccount.size,
        oldestSeconds: secondsBetween(now, oldest),
        cls: "incident",
        affectedAccounts: byAccount.size,
        fixHref: "/accounts",
      });
    }
  } catch (err) {
    const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code !== "42501") throw err;
    markUnread("session_reuse_revoked", "refused"); markUnread("credential_replay_wide", "refused");
  }

  // 9c. A CLIENT THAT CANNOT ADOPT ITS OWN ROTATIONS. `refresh_replayed` is written every time a
  // presentation is answered off an already-consumed token: a bearer client retrying an attempt
  // whose answer was lost, and a browser's grace convergence. Each one is legitimate and each one
  // spends a rotation the client did not keep, so a burst on one account is a client stuck
  // re-presenting a token it never manages to replace — invisible to every other rule here,
  // because nothing is revoked and nothing fails. Keyed per account for rule 9's reason: the
  // family id and the surface live in the un-granted `device` column, so the trail is where an
  // investigation reads WHICH client family it was. Only 42501 is swallowed.
  try {
    const replayCut = new Date(now.getTime() - t.refreshReplayedWindowMs);
    const replayRows = await db
      .select({ accountId: authEvents.accountId, at: authEvents.at })
      .from(authEvents)
      .where(and(eq(authEvents.event, "refresh_replayed"), gt(authEvents.at, replayCut)));
    const replayed = new Map<string, { count: number; oldest: Date }>();
    for (const r of replayRows) {
      const key = r.accountId ?? "unknown";
      const cur = replayed.get(key);
      if (!cur) replayed.set(key, { count: 1, oldest: r.at });
      else {
        cur.count += 1;
        if (r.at < cur.oldest) cur.oldest = r.at;
      }
    }
    for (const [accountId, agg] of replayed) {
      if (agg.count < t.refreshReplayedThreshold) continue;
      alerts.push({
        key: `session_refresh_replayed:${accountId}`,
        kind: "session_refresh_replayed",
        // WARNING: nobody has lost anything. What is wrong is that a client keeps buying its
        // credential with a token it already spent, which is one dropped answer away from the
        // shape that DOES cost a session — an id-less or wrong-named presentation, swept.
        severity: "warning",
        title: `A client replayed ${agg.count} refresh rotations on one account`,
        detail:
          `${agg.count} refresh presentations on account ${accountId} were answered off a token ` +
          `that had already been consumed, within the last ` +
          `${humanAge(Math.round(t.refreshReplayedWindowMs / 1000))} (cut: ` +
          `${t.refreshReplayedThreshold}). Each one is a retry of a rotation whose answer never ` +
          `reached the client, or a browser converging two tabs — legitimate, and answered. This ` +
          `many says a client cannot adopt what it is given: a broken keystore or jar write, a ` +
          `release that drops the answer, or a network that never lets one land. The account's ` +
          `auth trail (auth_events) carries the family and the client surface on each row.`,
        count: agg.count,
        oldestSeconds: secondsBetween(now, agg.oldest),
        // A SIGNAL: no session died and no mail is at risk. It is a question for daylight.
        cls: "signal",
        affectedAccounts: 1,
        fixHref: accountId === "unknown" ? "/accounts" : `/accounts/${accountId}`,
      });
    }
  } catch (err) {
    const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code !== "42501") throw err;
    markUnread("session_refresh_replayed", "refused");
  }

  // 10. The model provider has been unreachable long enough that mail is degraded. Read from
  // `worker_heartbeats.ai_circuit_open_since` — the only place the in-process breaker's age is
  // visible from here. The breaker's whole design is that mail keeps flowing with the model
  // withheld: nothing fails or writes an error row, and the customer's mail files by rules alone,
  // looking exactly like mail nobody wrote an AI rule for — precisely the shape of fault this
  // file exists to name. From the FIRST open of the current run, not the last: the cooldown
  // doubles per trip and the breaker half-opens between, so the newest open is always minutes old
  // however long the provider has been down. Only a live leader's row counts: a stale row's stamp
  // is a fact about a process that is not running, and `worker_down` is the alert for that.
  for (const shard of shards) {
    const beat = bySh.get(shard);
    if (!beat || !beat.leader || !beat.aiCircuitOpenSince) continue;
    const beatAgeSeconds = secondsBetween(now, beat.beatAt);
    if ((beatAgeSeconds ?? Infinity) * 1000 > t.leaderStaleMs) continue;
    const openSince = new Date(beat.aiCircuitOpenSince as unknown as string);
    const openSeconds = secondsBetween(now, openSince);
    if ((openSeconds ?? 0) * 1000 <= t.aiCircuitOpenMs) continue;
    alerts.push({
      key: `ai_provider_down:${shard}`,
      kind: "ai_provider_down",
      severity: "critical",
      title: `The AI provider has been unavailable for ${humanAge(openSeconds)}`,
      detail:
        `Shard ${shard}'s classifier circuit has been open since ${humanAge(openSeconds)} ago ` +
        `(threshold ${humanAge(Math.round(t.aiCircuitOpenMs / 1000))}), measured from the FIRST ` +
        `trip of the current run rather than the newest. Every message is being filed rules-only ` +
        `and no credit is being spent, so nothing fails and nothing is queued — mail arrives and ` +
        `is simply routed worse. Check the provider's status and the API key.`,
      count: 1,
      cls: "incident",
      // Deployment-wide: one circuit per worker process, shared by every mailbox it serves.
      affectedAccounts: null,
      fixHref: "/worker",
      oldestSeconds: openSeconds,
    });
  }

  // 11. The API host is serving 5xx above BOTH floors. Read from `platform_signals`, filled by a
  // five-minute cron from the platform's own request log — it cannot be evaluated from inside the
  // host: an invocation that 502s and dies writes nothing here. Both floors, never either: a rate
  // alone pages on a quiet minute; a count alone pages on a busy normal day. Unconfigured is not
  // zero: no token, no rows, and the rule refuses to speak — rendered as "5xx: not measured";
  // `platformSignalWindow` is the one function the rule and the panel share. Only projects with
  // every bucket of the window complete are judged, and sampled buckets are excluded from the
  // sums: a quotient over part of the window is not the window's rate. The cost is one dark
  // window after a failed poll; the alternative is a critical page manufactured from the
  // surviving part.
  const signalWindow = await platformSignalWindow(db, now, t.api5xxWindowMs);
  const expectedBuckets = Math.round(t.api5xxWindowMs / SIGNAL_BUCKET_MS);
  const activeSource = opts.signalSource;
  const matchesActive = (source: { provider: string; project: string }): boolean =>
    !activeSource || (activeSource.provider === source.provider && activeSource.project === source.project);
  for (const w of signalWindow) {
    if (!matchesActive(w) || w.completeBuckets < expectedBuckets) continue;
    measuredWindows.add(`${w.provider}:${w.project}`);
    if (w.requests <= 0) continue;
    const rate = w.errors5xx / w.requests;
    if (w.errors5xx < t.api5xxMinErrors || rate < t.api5xxMinRate) continue;
    if (w.provider === "railway" &&
        w.completeCounts.filter((bucket) => bucket.requests > 0 && bucket.errors > 0 &&
          bucket.errors / bucket.requests >= t.api5xxMinRate).length < 2) continue;
    alerts.push({
      key: `api_5xx_rate:${w.provider}:${w.project}`,
      kind: "api_5xx_rate",
      severity: "critical",
      title: `${w.project} is serving ${(rate * 100).toFixed(1)}% 5xx`,
      detail:
        `${w.errors5xx} of ${w.requests} request(s) to ${w.project} returned 5xx in the last ` +
        `${humanAge(Math.round(t.api5xxWindowMs / 1000))} — past both floors ` +
        `(${t.api5xxMinErrors} errors AND ${(t.api5xxMinRate * 100).toFixed(0)}%). ` +
        // The sampled-bucket clause was deleted, not fixed: it read "N further bucket(s) were
        // SAMPLED and are excluded", and it could never render — the primary key is (provider,
        // project, window_start), so a fifteen-minute window holds at most three rows, and this
        // rule now requires all three complete before it fires; three complete plus one sampled
        // is four rows in three slots. A sentence nobody can reach is a sentence nobody can
        // check. The information is not lost: the console renders coverage per project and names
        // the cause of every sample.
        
        `Newest platform read ${humanAge(secondsBetween(now, w.fetchedAt))} ago.`,
      count: w.errors5xx,
      oldestSeconds: null,
      cls: "incident",
      // The platform's log store cannot attribute an HTTP request to an account, and this table
      // deliberately holds nothing that would let it.
      affectedAccounts: null,
      fixHref: "/reliability",
      // The rate BUCKETED rather than raw: the default signature is `severity|count`, and the
      // error count moves on every single pass during an outage, so it would re-page every
      // cadence for as long as the incident lasted. A whole percentage point of movement is a
      // real change; the third decimal place is not.
      signature: `5xx|${pow2Floor(Math.round(rate * 100))}`,
      levels: [pow2Floor(Math.round(rate * 100))],
    });
  }

  // ── 11b. THE API'S OWN FAULTS, PER ROUTE — first-party, no vendor involved ──────────────
  //
  // Written by the envelope on the request that failed, so it names the route and the error
  // class and needs no platform token; it cannot see a killed invocation, which is the poller's
  // population. PER ROUTE is the whole gain — ten faults over forty routes is a bad hour, ten
  // on `/auth/session` is readers who cannot open their mail.
  //
  // NOT in SCOPED_ALERT_KINDS: both arms read this table through grants both hold, so absence
  // means the condition cleared. That is a claim about a GRANT — the one
  // `imap_admission_refused` got wrong — and `api-faults.pg.test.ts` drives both arms to check it.
  const faultWindow = await apiFaultWindow(db, now, t.apiFaultWindowMs);
  for (const r of faultWindow) {
    const reading = apiFaultReading(r, t);
    if (reading.count < reading.floor) continue;
    alerts.push({
      key: `api_fault_rate:${r.arm}:${r.route}`,
      kind: "api_fault_rate",
      severity: "critical",
      ...apiFaultRateText(r, t, now),
      count: reading.count,
      oldestSeconds: null,
      cls: "incident",
      // The envelope records the fault above the session, so no row carries an account.
      affectedAccounts: null,
      fixHref: "/reliability",
      // Bucketed per doubling, for the reason the rule above buckets its rate: a count over a
      // sliding window moves on every pass during an incident, and tens still re-paged each one.
      signature: `faults|${pow2Floor(reading.count)}`,
    });
  }

  // ── 11c. THE POOLER IS REFUSING WORK ───────────────────────────────────────────────────
  //
  // A `DbAcquireTimeoutError` means the connection never began this statement, and a
  // `DbConnectionCapError` that a new connection was refused at the client cap; either way the
  // API declined with a 503. ONE of those is the ceiling WORKING; the incident is the RATE.
  //
  // Deployment-wide, not per route — a saturated pool refuses whoever asked next, so the route
  // carries no information; the DISTINCT route count is in the sentence instead. And it is not a
  // wait percentile: nothing records how long an acquire waited, so a p95 would be invented.
  const pooler = await poolerRefusalsInWindow(db, now, t.apiFaultWindowMs);
  if (pooler.refusals >= t.poolerRefusalThreshold) {
    alerts.push({
      key: "pooler_refusals",
      kind: "pooler_refusals",
      severity: "critical",
      title: `the database pool refused ${pooler.refusals} request(s)`,
      detail:
        `${pooler.refusals} request(s) across ${pooler.routes} route(s) were declined with 503 ` +
        `because the database connection did not begin their statement inside the acquire ` +
        `ceiling, or the pooler refused a new connection at its connection limit, in the last ` +
        `${humanAge(Math.round(t.apiFaultWindowMs / 1000))} — past the ` +
        `floor of ${t.poolerRefusalThreshold}. One refusal is the ceiling working; this many is ` +
        `a saturated pool. Newest ${humanAge(secondsBetween(now, pooler.newest))} ago.`,
      count: pooler.refusals,
      oldestSeconds: null,
      cls: "incident",
      affectedAccounts: null,
      fixHref: "/reliability",
      signature: `pooler|${pow2Floor(pooler.refusals)}`,
    });
  }

  // ── 12. (MOVED) the host-vs-database check is a PREFLIGHT — see `schemaBehindAlert` ────
  //
  // It used to sit here, in rule order, and that made it unreachable in exactly the case it
  // exists to report: by the time control arrived, rule 1 had already SELECTED columns this
  // migration adds, so against an older database the pass threw before this line ever ran.
  // A rule that reports "the database is behind" cannot be written to require the newer schema.
  // It now runs before any other read; see the top of this function.

  // 13. IMAP admission is refusing connections in bulk. A refusal means a mailbox was at its
  // connection cap: one or two inside a quarter hour is the cap doing its job — two concurrent
  // attachment fetches on one mailbox is the designed case — and five is a mailbox nothing can
  // get a connection to, with an attachment fetch, an add-time probe and a send reconcile all
  // queueing behind it. Counted deployment-wide in `auth_throttle` under its own key namespace:
  // the refusals happen on the serverless API host, which keeps no in-process state.
  // `imapRefusalsInWindow` reads one indexed row and treats an already-rolled window as 0, so a
  // burst that ended an hour ago does not keep the incident standing.
  try {
    // Asked first, so a role without the grant (the API arm's) sends no read Postgres logs as refused.
    const refusals = await imapRefusalsReadable(db) ? await imapRefusalsInWindow(db, now, t.imapRefusalWindowMs) : null;
    if (refusals === null) markUnread("imap_admission_refused", "refused");
    else if (refusals >= t.imapRefusalThreshold) {
      alerts.push({
        key: "imap_admission_refused",
        kind: "imap_admission_refused",
        severity: "warning",
        title: `IMAP admission refused ${refusals} connection(s) in the last ` +
          `${humanAge(Math.round(t.imapRefusalWindowMs / 1000))}`,
        detail:
          `${refusals} connection attempt(s) were refused because a mailbox was already at its ` +
          `per-mailbox cap (threshold ${t.imapRefusalThreshold} in ` +
          `${humanAge(Math.round(t.imapRefusalWindowMs / 1000))}). At this rate the cap is no ` +
          `longer smoothing a burst — something is holding connections open, or one mailbox is ` +
          `being hammered by a retry loop. Attachment fetches, add-time probes and the send ` +
          `reconciler all queue behind it. The refusal log lines name the mailbox.`,
        count: refusals,
        oldestSeconds: null,
        // An INCIDENT despite the warning severity: the customer's attachment does not open.
        cls: "incident",
        // The counter is deployment-wide by design — see `IMAP_REFUSAL_KEY` for why it is not
        // keyed per mailbox — so this rule cannot answer how many accounts are behind it.
        affectedAccounts: null,
        fixHref: "/reliability",
        signature: `refused|${pow2Floor(refusals)}`,
      });
    }
  } catch (err) {
    const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code !== "42501") throw err;
    markUnread("imap_admission_refused", "refused");
  }

  // 15. The OTHER alert driver has stopped running — evaluated by the other driver, and that is
  // the whole rule: a driver cannot report its own death (the sentence `worker_down` is built on,
  // one level up); a pass checking its own row would ask a running process whether it is running.
  // The driver names itself in `opts.driver` and this rule looks at the other row, always. A
  // two-element table rather than a boolean because the set of drivers is closed
  // (`alert_pass_runs`'s CHECK). A driver that has NEVER recorded a pass is dark too, once the
  // grace from the worker leader's boot has passed and the deployment is expected to run it
  // ({@link DRIVER_NEVER_RAN}): production ran for weeks with no API pass and nothing said so.
  if (opts.driver) {
    const other: AlertDriver = opts.driver === "worker" ? "api" : "worker";
    const [row] = await db
      .select({ ranAt: alertPassRuns.ranAt, streak: alertPassRuns.sinkFailureStreak })
      .from(alertPassRuns)
      .where(eq(alertPassRuns.driver, other))
      .limit(1);
    if (row) {
      const darkSeconds = secondsBetween(now, row.ranAt);
      if ((darkSeconds ?? 0) * 1000 > t.alertDriverDarkMs) {
        alerts.push({
          key: `alert_driver_dark:${other}`,
          kind: "alert_driver_dark",
          severity: "critical",
          title: `The ${other} alert driver has not run in ${humanAge(darkSeconds)}`,
          detail:
            `The ${other} alert driver's last completed pass was ${humanAge(darkSeconds)} ago ` +
            `(threshold ${humanAge(Math.round(t.alertDriverDarkMs / 1000))}), reported by the ` +
            `${opts.driver} driver because no process can testify to its own death. ` +
            (other === "api"
              ? "The API driver is the ONLY observer of worker_down — while it is dark, a dead " +
                "sync worker pages nobody. Check the external scheduler (on a self-hosted " +
                "server, the api service's own alert clock) and TF_ALERT_SECRET."
              : "The worker driver is the fast arm (one pass a minute); while it is dark, every " +
                "alert's detection latency is the API scheduler's cadence instead. Check the " +
                "worker's leader lock.") +
            // ── AND THE ONE STATE THIS RULE CANNOT DISTINGUISH ─────────────────────────
            //
            // A driver in schema skew is RUNNING and cannot record that it ran: the table it
            // would write to is either absent (0030 not applied) or ungranted (the hardening
            // script not re-run), which are exactly the two states that put it there. Its row
            // ages out and this rule fires — a true observation with a false implication, and
            // the remedy it suggests (a dead scheduler) is the wrong one. The rule cannot tell
            // the two apart from here, so it says so rather than letting the operator assume.
            " If a schema_behind alert is also firing, prefer that one: an arm reporting schema " +
            "skew cannot write its own pass row, so it goes dark here while running perfectly." +
            // ── AND THE ONE STATE THIS RULE CANNOT DISTINGUISH ─────────────────────────
            //
            // A driver in schema skew is RUNNING and cannot record that it ran: the table it
            // would write to is either absent (0030 not applied) or ungranted (the hardening
            // script not re-run), which are exactly the two states that put it there. Its row
            // ages out and this rule fires — a true observation with a false implication, and
            // the remedy it suggests (a dead scheduler) is the wrong one. The rule cannot tell
            // the two apart from here, so it says so rather than letting the operator assume.

            ` Its last pass refused ${row.streak} delivery attempt(s) in a row.`,
          count: 1,
          oldestSeconds: darkSeconds,
          cls: "incident",
          affectedAccounts: null,
          fixHref: "/reliability",
        });
      }
    } else {
      const live = beats.filter((b) => b.leader
        && (secondsBetween(now, b.beatAt) ?? Infinity) * 1000 <= t.leaderStaleMs);
      const boots = live.map((b) => new Date(b.startedAt as unknown as string).getTime());
      const leaderBootedAt = boots.length > 0 ? new Date(Math.min(...boots)) : null;
      const since = DRIVER_NEVER_RAN[other]({ leaderBootedAt, apiArmExpected: opts.apiArmExpected === true });
      const upSeconds = secondsBetween(now, since);
      if (upSeconds !== null && upSeconds * 1000 > t.alertDriverNeverRanMs) {
        alerts.push({
          key: `alert_driver_dark:${other}`,
          kind: "alert_driver_dark",
          severity: "critical",
          title: `The ${other} alert driver has never run`,
          detail:
            `The ${other} alert driver has never recorded a pass, and the worker leader has been ` +
            `up ${humanAge(upSeconds)} (grace ${humanAge(Math.round(t.alertDriverNeverRanMs / 1000))}). ` +
            `Reported by the ${opts.driver} driver. ` +
            (other === "api"
              ? "The API driver is the ONLY observer of worker_down: until it runs, a dead sync " +
                "worker pages nobody. Check the scheduler that calls /internal/alerts/run and its secret."
              : "The worker is leading and its alert pass has never completed. Check the worker's " +
                "alert_pass_failed log lines."),
          count: 1,
          oldestSeconds: upSeconds,
          cls: "incident",
          affectedAccounts: null,
          fixHref: "/reliability",
          signature: "never",
        });
      }
    }
  }

  // 16. The OTHER driver runs and can page nobody. Its own `alerts_undeliverable` is a log line on
  // a host nobody may be reading; this delivers the same fact through THIS driver's sinks, and a
  // driver is never evaluated about itself, so a dead pager cannot page about itself through
  // itself. Only while the row is fresh: past the dark threshold rule 15 owns the driver. The
  // streak counts only passes that asked every arm the driver can deliver through and were refused
  // by each (`recordAlertPass`): one dead arm beside a live one is rule 17's, never this.
  //
  // "none" (no usable sink counted: none set, or none that could be built) is a configuration, and
  // this driver carries every unpaged finding of the other one while it runs: lost redundancy,
  // recorded as a signal. An observer that cannot push anything either says nothing, or every
  // no-channel install would hold two permanent rows.
  let selfPagerRefusing = false;
  if (opts.driver) {
    const other = otherDriver(opts.driver);
    const rows = await db
      .select({
        driver: alertPassRuns.driver,
        ranAt: alertPassRuns.ranAt,
        streak: alertPassRuns.sinkFailureStreak,
        sinks: alertPassRuns.sinksConfigured,
      })
      .from(alertPassRuns);
    const row = rows.find((r) => r.driver === other);
    const self = rows.find((r) => r.driver === opts.driver);
    selfPagerRefusing = Number(self?.streak ?? 0) >= t.driverUndeliverableStreak;
    const fresh = row !== undefined
      && (secondsBetween(now, row.ranAt) ?? Infinity) * 1000 <= t.alertDriverDarkMs;
    const streak = Number(row?.streak ?? 0);
    const refusing = fresh && streak >= t.driverUndeliverableStreak;
    const none = fresh && !refusing && Number(row!.sinks ?? 0) === 0 && (opts.usableSinks ?? 1) > 0;
    if (refusing || none) {
      alerts.push({
        key: `alert_driver_undeliverable:${other}`,
        kind: "alert_driver_undeliverable",
        severity: refusing ? "critical" : "warning",
        title: none
          ? `The ${other} alert driver has no usable alert sink`
          : `The ${other} alert driver's last ${streak} delivery attempts all failed`,
        detail:
          (none
            ? `The ${other} alert driver ran ${humanAge(secondsBetween(now, row!.ranAt))} ago and ` +
              `counted no alert sink it can deliver through (none is set, or none could be built). ` +
              `Its findings reach a person only because the ${opts.driver} ` +
              `driver carries them; if the ${opts.driver} driver stops too, nothing pages. `
            : `The ${other} alert driver's last ${streak} passes that tried to deliver asked every ` +
              `sink it has and each one refused, so whatever it finds pages nobody. ` +
              `Reported by the ${opts.driver} driver through its own sinks. ` +
              (other === "api"
                ? "The API driver is the only observer of worker_down: while it cannot page, a dead " +
                  "sync worker pages nobody. "
                : "The worker driver is the fast arm; while it cannot page, alerts reach a person only " +
                  "on the API scheduler's cadence. ")) +
          `Arm or fix ${PAGER_VARIABLES[other]}; its alerts_undeliverable log lines and its ` +
          `/health alertSinks name the arm that refuses.`,
        count: 1,
        oldestSeconds: null,
        cls: none ? "signal" : "incident",
        affectedAccounts: null,
        fixHref: "/reliability",
        signature: none ? "none" : `refusing|${pow2Floor(streak)}`,
      });
    }
  }

  // 17. One arm of THIS driver's pager has refused a full streak while another delivers. Self-
  // reported: the driver is alive and the surviving arm is the witness. Not when every arm is
  // down — that silence is rule 16's, on the other driver, and two alarms for one silence is how
  // a real one gets filtered.
  //
  // Cleared only by an arm that delivered: a fresh streak (a restart, a cold instance) or one
  // still refusing under the line is no evidence, so its key is withheld rather than resolved.
  const withheld = new Set<string>();
  if (opts.driver && opts.sinkStreaks) {
    const { sinks: arms, streaks } = opts.sinkStreaks;
    const failing = arms.filter((n) => (streaks[n]?.consecutiveFailures ?? 0) >= t.driverUndeliverableStreak);
    const live = arms.filter((n) => (streaks[n]?.consecutiveFailures ?? 0) === 0 && (streaks[n]?.attempts ?? 0) > 0);
    for (const n of arms) {
      if (live.includes(n) || (failing.includes(n) && live.length > 0)) continue;
      withheld.add(`alert_sink_degraded:${opts.driver}:${n}`);
    }
    if (live.length > 0) {
      for (const sink of failing) {
        const n = streaks[sink]!.consecutiveFailures;
        alerts.push({
          key: `alert_sink_degraded:${opts.driver}:${sink}`,
          kind: "alert_sink_degraded",
          severity: "warning",
          title: `The ${opts.driver} driver's ${sink} alert arm has refused ${n} deliveries in a row`,
          detail:
            `The ${sink} arm of the ${opts.driver} driver's pager refused its last ${n} delivery ` +
            `attempts while ${live.join(", ")} delivered. Pages still land, through one vendor ` +
            `fewer: the next outage of ${live.join(", ")} silences this driver. The ` +
            `alert_sink_degraded log line carries the arm's own reason, and /health alertSinks ` +
            `its closed code.`,
          count: 1,
          oldestSeconds: null,
          cls: "incident",
          affectedAccounts: null,
          fixHref: "/reliability",
          signature: "degraded",
        });
      }
    }
  } else {
    markUnread("alert_sink_degraded", "no_reader");
  }

  // 18. A route the worker drives on a clock (`api-cron.ts`), or its in-process 5xx poll, has not
  // succeeded within twice its cadence, floored. `lastOkAt`-based on purpose: a stopped timer, a
  // wedged poke and every failure outcome look the same from here, and a 401 that "attempted"
  // never clears it. Only the worker holds the schedule; every other pass is unread and clears
  // nothing.
  //
  // One failed poke is a blip: the scheduler only ADDS jitter, so its retry lands just past twice
  // the cadence. Twice the cadence therefore needs the retry to have failed too; three times is a
  // schedule that stopped or a poke that hangs. A restart wipes the schedule's memory: a target
  // with no 2xx since it started is judged only once it is past its limit, and until then a failed
  // attempt keeps an open row confirmed and nothing clears it (withheld).
  if (opts.driver === "worker" && opts.apiCron) {
    const since = opts.apiCron.since.getTime();
    let openRows: Set<string> | null = null;
    for (const target of opts.apiCron.targets) {
      const key = `api_cron_stale:${target.target}`;
      const everyMs = target.everySeconds * 1000;
      const okAt = target.lastOkAt === null ? since : new Date(target.lastOkAt).getTime();
      const ageMs = now.getTime() - okAt;
      const retried = (target.consecutiveFailures ?? 0) >= 2;
      const limitMs = Math.max((retried ? 2 : 3) * everyMs, t.apiCronStaleFloorMs);
      let restarted = false;
      if (!(ageMs > limitMs)) {
        if (target.lastOkAt !== null) continue; // a 2xx inside the limit: evaluated clear
        const failed = target.outcome != null && target.outcome !== "ok";
        if (failed) {
          openRows ??= new Set((await selectOpenAlerts(db, { key: alertState.alertKey },
            eq(alertState.kind, "api_cron_stale"))).map((r) => r.key));
        }
        if (!failed || !openRows!.has(key)) {
          withheld.add(key);
          continue;
        }
        restarted = true;
      }
      const age = humanAge(Math.round(ageMs / 1000));
      alerts.push({
        key,
        kind: "api_cron_stale",
        severity: target.everySeconds <= 300 ? "critical" : "warning",
        title: restarted
          ? `The ${target.target} pass still fails since the schedule restarted ${age} ago`
          : target.lastOkAt === null
          ? `The ${target.target} pass has not answered since the schedule started ${age} ago`
          : `The ${target.target} pass last ran ${age} ago`,
        detail:
          (target.inProcess
            ? `The worker runs its ${target.target} pass itself every ${humanAge(target.everySeconds)}, ` +
              `and its last good run was `
            : `The worker pokes the API host's ${target.target} pass every ` +
              `${humanAge(target.everySeconds)}, and its last 2xx answer was `) +
          `${restarted ? `not seen in the ${age} since the schedule restarted, and it was stale before`
            : target.lastOkAt === null ? `never, in the ${age} since the schedule started` : `${age} ago`} ` +
          `(limit ${humanAge(Math.round(limitMs / 1000))}).` +
          (target.outcome ? ` Its last attempt ended '${target.outcome}'` +
            `${target.consecutiveFailures ? `, ${target.consecutiveFailures} failure(s) in a row` : ""}.` : "") +
          (target.inProcess
            ? ` failed is the platform refusing the read (TF_SIGNAL_VERCEL_TOKEN and TF_SIGNAL_VERCEL_TEAM_ID ` +
              `on the worker); error is the database refusing the pass; no outcome at all is a poll that ` +
              `stopped. The worker's platform_signal_pass log lines name it.`
            : ` http_401 is a TF_API_CRON_SECRET the API host does not accept; http_404 an API host ` +
              `with no TF_ALERT_SECRET; no outcome at all is a schedule that stopped. The worker's ` +
              `api_cron_failed log lines and /health apiCron name it.`),
        count: 1,
        oldestSeconds: Math.round(ageMs / 1000),
        cls: "incident",
        affectedAccounts: null,
        fixHref: "/worker",
        signature: `stale|${target.outcome ?? "none"}`,
      });
    }
  } else {
    markUnread("api_cron_stale", "no_reader");
  }

  // 19. The platform-signals poller stopped writing. `api_5xx_rate` says "not measured" over an
  // empty window; this says the measuring stopped. Armed by the first row: an empty table says
  // nothing, and only a running poller empties it (it prunes on every pass).
  try {
    const sources = await db
      .select({
        provider: platformSignals.provider,
        project: platformSignals.project,
        newest: sql<Date>`max(${platformSignals.fetchedAt})`,
        lastComplete: sql<Date | null>`max(${platformSignals.windowStart}) filter (where not ${platformSignals.truncated})`,
      })
      .from(platformSignals)
      .groupBy(platformSignals.provider, platformSignals.project);
    const expected = activeSource ? sources.filter(matchesActive) : sources;
    if (activeSource && expected.length === 0) {
      expected.push({ provider: activeSource.provider, project: activeSource.project, newest: activeSource.since, lastComplete: null });
    }
    for (const s of expected) {
      const lastComplete = s.lastComplete === null ? 0 : new Date(s.lastComplete as unknown as string).getTime() + SIGNAL_BUCKET_MS;
      const latest = activeSource ? new Date(Math.max(activeSource.since.getTime(), lastComplete)) : new Date(s.newest as unknown as string);
      const darkSeconds = secondsBetween(now, latest);
      if ((darkSeconds ?? 0) * 1000 <= t.signalSourceDarkMs) continue;
      alerts.push({
        key: `signal_source_dark:${s.provider}:${s.project}`,
        kind: "signal_source_dark",
        severity: "warning",
        title: `The error rate of ${s.project} has not been measured for ${humanAge(darkSeconds)}`,
        detail:
          `The newest ${s.provider} reading for ${s.project} was fetched ${humanAge(darkSeconds)} ago ` +
          `(threshold ${humanAge(Math.round(t.signalSourceDarkMs / 1000))}), so api_5xx_rate is ` +
          `measuring nothing. If api_cron_stale:platform_signals is also firing, the worker's poll ` +
          `is failing. Check the active service identity and the worker's signal credential.`,
        count: 1,
        oldestSeconds: darkSeconds,
        cls: "incident",
        affectedAccounts: null,
        fixHref: "/reliability",
        signature: "dark",
      });
    }
  } catch (err) {
    const code = (err as { code?: string })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code !== "42501") throw err;
    markUnread("signal_source_dark", "refused");
  }

  // 20. The billing plane's own failures, as `POST /v1/ops` states them: a cron pass past its bound,
  // each billing alert, and this driver failing to read either. The plane judges `stale` and the
  // severity; both are taken as sent. A reading that did not look clears nothing: a refused or
  // unreachable plane leaves its fact rows open (an unpaged one is still claimed) until the
  // unconfirmed clock, a plane without the route states no reader, and a truncated list is partial.
  let planeOps: PlaneOpsState = "off";
  let planeOpsFault: PlaneOpsFault | null = null;
  if (planeRead === null) {
    markUnread("plane_pass_stale", "no_reader");
    markUnread("billing_alert", "no_reader");
    markUnread("plane_ops_unreadable", "no_reader");
  } else {
    const reading = await planeRead;
    planeOps = reading.state;
    if (reading.state === "read") {
      for (const p of reading.answer.passes) {
        if (!p.stale) continue;
        const lastDone = p.lastDoneAt === null ? null : secondsBetween(now, new Date(p.lastDoneAt));
        const lastRun = p.lastOutcomeAt === null ? null : secondsBetween(now, new Date(p.lastOutcomeAt));
        alerts.push({
          key: `plane_pass_stale:${p.name}`,
          kind: "plane_pass_stale",
          severity: p.severity === "critical" ? "critical" : "warning",
          title: `The billing plane's ${p.name} pass has not completed in ${humanAge(p.ageSeconds)}`,
          detail:
            `The billing plane's ${p.name} pass last completed ` +
            (lastDone !== null ? `${humanAge(lastDone)} ago`
              : p.recorded ? "never since the plane began watching it"
              : "never since the plane started (it holds no state for this pass)") +
            `, past its bound of ${humanAge(p.staleAfterSeconds)}: two scheduled runs are missing. ` +
            (p.lastOutcome === null
              ? "It has not run since then."
              : `Its last run ended '${p.lastOutcome}' ${humanAge(lastRun)} ago` +
                (p.failureStreak > 0 ? `, ${p.failureStreak} failure(s) in a row since its last completion` : "") +
                (p.lastErrorClass !== null ? `, last error class ${p.lastErrorClass}` : "") + ".") +
            " skipped_locked is another plane instance holding the pass's lock; failed and timed_out " +
            "are the pass itself. The plane's own log lines carry the rest.",
          count: 1,
          oldestSeconds: p.ageSeconds,
          cls: p.severity === "signal" ? "signal" : "incident",
          affectedAccounts: null,
          fixHref: "/reliability",
          signature: `stale|${p.lastOutcome ?? "none"}`,
        });
      }
      for (const a of reading.answer.alerts) {
        const first = secondsBetween(now, new Date(a.firstAt));
        const newest = `the newest ${humanAge(secondsBetween(now, new Date(a.lastAt)))} ago`;
        alerts.push({
          key: `billing_alert:${a.key}`,
          kind: "billing_alert",
          // `signal` is shown and never paged: recorded at warning, delivered to nobody.
          severity: a.severity === "critical" ? "critical" : "warning",
          ...(a.key === "events_failed"
            ? {
              title: a.count === 1
                ? "1 billing delivery failed to apply and is still failed"
                : `${a.count} billing deliveries failed to apply and are still failed`,
              detail: `${a.count} billing deliveries received in the last 30 days failed to apply and are ` +
                `still failed (the first ${humanAge(first)} ago, ${newest}). The money they carry is not ` +
                `applied until they are, whether or not Stripe has stopped retrying.`,
            }
            : a.key === "unrecorded"
            ? {
              title: `The billing plane could not record ${a.count} billing alert(s)`,
              detail: `A billing plane process could not record ${a.count} billing alert(s) in the last 24h ` +
                `(${newest}), so their own entries are missing from this list. The plane's log lines name them.`,
            }
            : {
              title: `Billing alert ${a.key}, raised ${a.count} time(s)`,
              detail: `The billing plane raised ${a.key} ${a.count} time(s) in this episode, the first ` +
                `${humanAge(first)} ago and ${newest}` +
                (a.eventType !== null ? `, last on a ${a.eventType} event` : "") +
                ". A raise more than 24h after the previous one starts a new episode. The plane's " +
                "billing_alert log lines carry the ids; this alert carries none.",
            }),
          count: a.count,
          oldestSeconds: first,
          cls: a.severity === "signal" ? "signal" : "incident",
          affectedAccounts: null,
          fixHref: "/billing",
          signature: `billing|${a.severity}`,
          // A count that grows is the same incident; only a severity rise pages again.
          levels: [],
        });
      }
      if (reading.answer.alertsTruncated) markUnread("billing_alert", "partial");
    } else if (reading.state === "unsupported") {
      markUnread("plane_pass_stale", "no_reader");
      markUnread("billing_alert", "no_reader");
    } else {
      planeOpsFault = {
        status: reading.state === "refused" ? reading.status : null,
        field: reading.state === "unreadable" ? reading.field : null,
      };
      markUnread("plane_pass_stale", "refused");
      markUnread("billing_alert", "refused");
      if (opts.driver) {
        // THE COUNT LIVES IN THE ROW: the API arm is serverless and its memory dies with the
        // instance. A good read resolves the row, so a flap starts again from one.
        const key = `plane_ops_unreadable:${opts.driver}`;
        const [open] = await selectOpenAlerts(db, { count: alertState.count }, eq(alertState.alertKey, key));
        const reads = Number(open?.count ?? 0) + 1;
        const what = reading.state === "refused"
          ? `POST /v1/ops answered ${reading.status}`
          : reading.state === "unreachable"
          ? "POST /v1/ops did not answer inside its budget"
          : `POST /v1/ops answered with an answer the reader refused whole at ${reading.field}`;
        const why = reading.state === "refused"
          ? (reading.status === 401 ? " 401 is a BILLING_PLANE_SECRET the plane does not accept."
            : reading.status === 503 ? " 503 is a plane whose database did not answer, or that runs without one."
            : "")
          : reading.state === "unreachable"
          ? " The plane is down, or this host cannot reach ENTITLEMENTS_URL."
          : " The plane sent something outside its wire contract, or an identifier where a closed code " +
            "belongs; nothing from the answer was kept.";
        alerts.push({
          key,
          kind: "plane_ops_unreadable",
          severity: reading.state === "unreadable" ? "warning" : "critical",
          title: reading.state === "unreadable"
            ? `The billing plane's ops answer is unreadable at ${reading.field}`
            : `The ${opts.driver} alert driver cannot read the billing plane's failures`,
          detail: `${what} to the ${opts.driver} alert driver, ${reads} read(s) in a row (it pages from ` +
            `${t.planeOpsUnreadableReads}).${why} Meanwhile plane_pass_stale and billing_alert are not read: ` +
            `their open rows stay open and close unconfirmed after ${humanAge(Math.round(UNCONFIRMED_AFTER(t) / 1000))}.`,
          count: reads,
          oldestSeconds: null,
          cls: reads >= t.planeOpsUnreadableReads ? "incident" : "signal",
          affectedAccounts: null,
          fixHref: "/reliability",
          signature: `${reading.state}|${reading.state === "refused" ? reading.status
            : reading.state === "unreadable" ? reading.field : "none"}`,
          levels: [],
        });
      }
    }
    if (!opts.driver) markUnread("plane_ops_unreadable", "no_reader");
  }

  // 21. A deleted account not fully erased. The largest takes hours at most, so a day means the
  // erasure is failing or not running. Counts and an age only, never which account.
  if (opts.driver === "worker") {
    const [late] = await db
      .select({ count: sql<number>`count(*)::int`, oldest: sql<Date | null>`min(${accounts.erasedAt})` })
      .from(accounts)
      .where(and(
        lt(accounts.erasedAt, new Date(now.getTime() - t.erasureOverdueMs)),
        sql`${accounts.erasureProgress}->>'complete' = 'false'`,
      ));
    const lateCount = Number(late?.count ?? 0);
    if (lateCount > 0) {
      const oldestSeconds = secondsBetween(now, new Date(late!.oldest as unknown as string));
      alerts.push({
        key: "erasure_overdue",
        kind: "erasure_overdue",
        severity: "warning",
        title: `${lateCount} deleted account${lateCount === 1 ? " is" : "s are"} not fully erased`,
        detail:
          `${lateCount} account(s) deleted more than ${humanAge(Math.round(t.erasureOverdueMs / 1000))} ago still ` +
          `have rows here; the oldest was deleted ${humanAge(oldestSeconds)} ago. Their owners were told the data ` +
          `is gone. The worker's account_erasure_progress lines and /health accountErasures say how much is ` +
          `left; account_erasure_slice_failed says why it stopped.`,
        count: lateCount,
        oldestSeconds,
        cls: "incident",
        affectedAccounts: lateCount,
        fixHref: "/worker",
      });
    }
  } else {
    markUnread("erasure_overdue", "no_reader");
  }

  return {
    alerts,
    scope: {
      driver: opts.driver, shards, stoppingWorkerDegradations, drainMuted, measuredWindows, unread, unreadReasons, withheld, selfPagerRefusing,
      planeOps, planeOpsFault,
    },
  };
}

/** How long a refusal is an incident; past it the row stands on the board as a signal until it is mended. */
const REFUSED_SIGN_IN_INCIDENT_MS = 12 * 60 * 60 * 1000;

/** One account's alert. The id is shortened where a person reads it, and nothing in it names a person. */
function refusedSignInAlert(a: RefusedSignInAccount, now: Date): Alert {
  const age = now.getTime() - a.since.getTime();
  const incident = age <= REFUSED_SIGN_IN_INCIDENT_MS;
  const one = a.mailboxes === 1;
  return {
    key: `sign_in_refused:${a.accountId}`,
    kind: "sign_in_refused",
    severity: incident ? "critical" : "warning",
    cls: incident ? "incident" : "signal",
    title: `${a.mailboxes} mailbox${one ? "" : "es"} of paying account ${a.accountId.slice(0, 8)} ${one ? "is" : "are"} refused at sign-in`,
    detail:
      `The provider has refused the stored sign-in for an hour or more, and no new mail arrives there. ` +
      `Provider: ${a.providers.join(", ")}. Refused since ${a.since.toISOString().slice(0, 16).replace("T", " ")} UTC. ` +
      `Only the person can sign in again; the mail about it goes to them by itself where it is switched on.`,
    count: a.mailboxes,
    oldestSeconds: Math.round(age / 1000),
    affectedAccounts: 1,
    fixHref: `/accounts/${a.accountId}`,
    signature: `${incident ? "incident" : "signal"}|${a.mailboxes}`,
    levels: [a.mailboxes],
  };
}

/**
 * The newest cloud migration this bundle ships with — the `when` of the journal's last entry. A
 * pinned constant rather than a read of the journal file, for two reasons: this module rules out
 * `node:fs` (the worker imports it and the desktop engine is bundled from these packages), and —
 * the load-bearing half — a constant compiled into the artifact is what makes `schema_behind`
 * host-local: a deployment carrying an older bundle carries an older constant and correctly says
 * nothing. `journal-split.test.ts` asserts this equals the journal's true maximum, so a migration
 * added without moving this line is a red test.
 */
export const CLOUD_JOURNAL_HEAD_WHEN = 1798304158063;

/** One project's summed traffic over the rule's window. */
export interface PlatformSignalWindow {
  provider: string;
  project: string;
  /**
   * Requests and 5xx summed over the COMPLETE buckets only — never over sampled ones.
   *
   * A sampled bucket's two counts are each a lower bound, but their RATIO is not, and the rate
   * threshold divides one by the other. Twenty errors in a sampled thousand crosses both floors
   * while ninety-nine thousand unseen successes put the true rate two orders of magnitude below
   * it, so a sampled window could page for a deployment having an ordinary day. Lower bounds are
   * safe in a numerator and unsafe in a quotient; the quotient is what this rule is.
   */
  requests: number;
  errors5xx: number;
  completeCounts: { requests: number; errors: number }[];
  /** True when ANY row in the window was sampled — the panel says so, the rule ignores them. */
  truncated: boolean;
  /**
   * How many COMPLETE buckets contributed. **Zero means this project has never been measured in
   * this window**, and it is what gates the rule: with no complete bucket there is no rate to
   * judge, so the rule stays silent and the board says "not measured". That covers a deployment
   * with no platform token, a poller that has never successfully run, and one whose every read
   * was sampled — three states that must not be distinguishable from a rate of zero, because
   * none of them is a measurement.
   */
  completeBuckets: number;
  /** How many buckets were excluded as sampled. Rendered, never summed into the rate. */
  sampledBuckets: number;
  /** Distinct reasons this window's samples stopped — see `SAMPLE_CAUSES`. */
  sampleCauses: string[];
  /** The newest `fetched_at` among the contributing rows — the panel's freshness stamp. */
  fetchedAt: Date;
}

/**
 * Sum `platform_signals` over the window, per project. One function for the rule and the board,
 * which is the point: the panel says "12 of 900 requests" and the rule pages on the same two
 * numbers, so the surface an operator reads and the condition that wakes them cannot drift. An
 * empty result is the unconfigured state, and callers must render it as "not measured", never
 * zero: a deployment with no platform token writes no rows, and the difference between "nobody
 * asked" and "we asked and nothing failed" is the whole reason this returns what exists instead
 * of a figure per known project.
 */

/**
 * The width of ONE row in `platform_signals`. The writer's `SIGNAL_WINDOW_MS`
 * (`platform-signals.ts`, beside this file) is defined as this constant, so the reader and the
 * writer share one number: a reader that assumed a different bucket width would align its cut to
 * a boundary the writer never uses, which is the same off-by-one-bucket this constant was added
 * to remove.
 */
export const SIGNAL_BUCKET_MS = 5 * 60 * 1000;

export async function platformSignalWindow(
  db: Tx, now: Date, windowMs: number,
): Promise<PlatformSignalWindow[]> {
  // The cut is aligned to a bucket boundary, not to `now`: the poller writes one row per closed
  // five-minute bucket, so a raw `now - 15min` cut lands mid-bucket and drops the oldest — ten
  // minutes of traffic under a rule that advertises fifteen, the absolute floor needing its
  // errors in two buckets and the rate computed over a short denominator. Flooring `now` to the
  // bucket makes the cut land exactly on a boundary. And the window is closed at both ends,
  // because two clocks write and read it: a lower bound alone admits a bucket the reader has not
  // reached — a poller a minute ahead persists the next bucket, and the sum then covers four
  // buckets described and thresholded as three; the extra bucket is partial by construction,
  // lifting the error ratio without the request count, and the direction of the mistake is a
  // false page.
  const bucketEnd = new Date(
    Math.floor(now.getTime() / SIGNAL_BUCKET_MS) * SIGNAL_BUCKET_MS,
  );
  const cut = new Date(bucketEnd.getTime() - windowMs);
  const rows = await db
    .select({
      provider: platformSignals.provider,
      project: platformSignals.project,
      // FILTERED to complete buckets — see the field's own note. `coalesce` because a project
      // whose every bucket was sampled sums to NULL here, and that project must read as zero
      // complete buckets rather than as a zero rate.
      requests: sql<number>`coalesce(sum(${platformSignals.requests}) filter (where not ${platformSignals.truncated}), 0)::int`,
      errors5xx: sql<number>`coalesce(sum(${platformSignals.errors5xx}) filter (where not ${platformSignals.truncated}), 0)::int`,
      truncated: sql<boolean>`bool_or(${platformSignals.truncated})`,
      completeCounts: sql<PlatformSignalWindow["completeCounts"]>`coalesce(jsonb_agg(jsonb_build_object(
        'requests', ${platformSignals.requests}, 'errors', ${platformSignals.errors5xx}
      )) filter (where not ${platformSignals.truncated}), '[]'::jsonb)`,
      completeBuckets: sql<number>`count(*) filter (where not ${platformSignals.truncated})::int`,
      sampledBuckets: sql<number>`count(*) filter (where ${platformSignals.truncated})::int`,
      // WHICH causes made this window's samples. Distinct, because three buckets stopped for the
      // same reason is one sentence for the operator, not three; and an array rather than one
      // value because they can genuinely differ inside a window — a poll that hit its page
      // budget on the oldest bucket and the settle margin on the newest is telling you two
      // different things, and picking one to render would hide the other.
      sampleCauses: sql<string[]>`coalesce(array_agg(distinct ${platformSignals.sampleCause})
        filter (where ${platformSignals.sampleCause} is not null), '{}')`,
      // FILTERED like the sums above it, and for the same reason. A sampled bucket contributes
      // no requests and no errors, so letting its `fetched_at` win the max reported figures as
      // freshly read whose newest CONTRIBUTING data was older — the stamp describing a row that
      // was deliberately excluded from the numbers beside it. `coalesce` to the unfiltered max
      // so a project whose every bucket was sampled still has a timestamp to render; its
      // `completeBuckets` is zero, so the board says "not measured" rather than trusting it.
      fetchedAt: sql<Date>`coalesce(
        max(${platformSignals.fetchedAt}) filter (where not ${platformSignals.truncated}),
        max(${platformSignals.fetchedAt})
      )`,
    })
    .from(platformSignals)
    .where(sql`${platformSignals.windowStart} >= ${cut.toISOString()}::timestamptz
      and ${platformSignals.windowStart} < ${bucketEnd.toISOString()}::timestamptz`)
    .groupBy(platformSignals.provider, platformSignals.project);
  return rows.map((r) => ({
    provider: r.provider,
    project: r.project,
    requests: Number(r.requests ?? 0),
    errors5xx: Number(r.errors5xx ?? 0),
    completeCounts: r.completeCounts,
    truncated: r.truncated === true,
    completeBuckets: Number(r.completeBuckets ?? 0),
    sampledBuckets: Number(r.sampledBuckets ?? 0),
    sampleCauses: (r.sampleCauses ?? []) as string[],
    fetchedAt: new Date(r.fetchedAt as unknown as string),
  }));
}

/* ════════════════════════════════════════════════════════════════════════════════════════
   Delivery
   ════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * What one sink has to say about one delivery attempt. `ok` alone was the whole contract until a
 * configured webhook refused every delivery for months and the logs could only say
 * `failedSinks:["webhook"]` — true, useless, and indistinguishable between a dead URL, a 429, a
 * DNS failure and a value with quotes baked in. `error` is the missing half: a short diagnostic
 * the sink is responsible for making safe to log. Whatever a sink puts in `error` is written to
 * the log, so a sink whose endpoint is a bearer credential must redact it first — {@link
 * webhookAlertSink} does, and its helper is the reference.
 */
export interface AlertDeliveryResult {
  ok: boolean;
  /** Why it failed, already redacted and bounded. Ignored when `ok`. */
  error?: string | null;
  /**
   * The closed code for what happened, beside the free-text {@link error}. The prose stays — "the
   * webhook refused" with no reason was the state this file spent months in — but prose is the
   * wrong thing for a machine: vendor-authored, unbounded, and it lands on `/health`, a surface
   * anybody can read. So every failure carries both: a token a guard can assert on and an
   * endpoint can publish, and a sentence a human can diagnose from. Optional, derived when a sink
   * omits it (`ok ? "ok" : "refused"`), so every existing sink and test fake stays valid.
   */
  outcome?: AlertSinkOutcome;
}

/**
 * What happened to one delivery through one sink — a closed set, because it is published on
 * `/health` and asserted on by guards. `ok` — the vendor accepted. `misconfigured` — built from
 * values it cannot use; refuses every delivery saying which (set-but-unusable, not the same state
 * as unset). `refused` — the vendor answered non-2xx: its network path is fine; it said no.
 * `unreachable` — no answer at all: DNS, TCP, TLS — the shape of the measured blackhole outage,
 * worth its own token precisely because it looks identical to `refused` in prose. `timeout` —
 * still open at the sink's own deadline. `threw` — the sink violated its never-throws contract
 * and `deliver` caught it.
 */
export type AlertSinkOutcome =
  | "ok"
  | "misconfigured"
  | "refused"
  | "unreachable"
  | "timeout"
  | "threw";

/**
 * Classify a value that came out of a sink's `catch` into a closed {@link AlertSinkOutcome}.
 *
 * Shared by every sink so that "the host blackholes us" reads as the same token whichever arm
 * hit it — the whole point of a closed code is that two sinks cannot spell one condition two
 * ways. An abort is the sink's own deadline (`nodePostJson` aborts at 8 s); everything else
 * that never reached an HTTP status is `unreachable`, which is the honest verdict for a
 * transport that produced no answer.
 */
export function classifyTransportError(err: unknown): AlertSinkOutcome {
  const e = err as { name?: unknown };
  // `AbortError` is what an `AbortController` deadline produces; `TimeoutError` is what
  // `AbortSignal.timeout` produces. Neither is a refusal — nobody said no.
  const name = typeof e?.name === "string" ? e.name : "";
  if (name === "AbortError" || name === "TimeoutError") return "timeout";
  return "unreachable";
}

/**
 * Where an alert goes. One method, and it never throws — the same contract as `MailerPort.send`,
 * for the same reason: a sink that throws would abort the pass, and the second sink — the one
 * that might actually have reached a human — would never run. A sink reports its own failure by
 * resolving `false`, or an {@link AlertDeliveryResult} that also says why. The bare boolean is
 * still valid and not deprecated: `mailAlertSink` has nothing to add beyond "the mailer refused",
 * and a sink that would only stringify an exception it has not vetted for secrets is better off
 * saying nothing.
 */
export interface AlertSink {
  readonly name: string;
  /**
   * `"mail"`: a quota-bound inbox. The pass hands it pages only, at most one per kind per window
   * (`alert-mail-policy.ts`), and never a resolution. Absent: a pager, which gets every incident —
   * the loud default. Decided here and never by `name`, which two unrelated sinks may share.
   */
  readonly channel?: "mail";
  /**
   * The host could not build this arm (`alert_sink_unavailable`): it refuses every delivery.
   * Known dead rather than unexercised — see {@link refusingAlertSink}.
   */
  readonly unusable?: boolean;
  notify(alerts: readonly Alert[], ctx: AlertNotifyContext): Promise<boolean | AlertDeliveryResult>;
  /** Optional: the daily summary of incidents. Same never-throws contract; bytes from the digest alone. */
  notifyDigest?(digest: AlertDigest, ctx: AlertNotifyContext): Promise<boolean | AlertDeliveryResult>;
  /**
   * Optional: say once that a condition which paged has stayed resolved past the flap floor.
   * Same never-throws contract. A retry must be byte-identical, so the text is built from the
   * notice alone — never from `ctx.now` or `ctx.source`.
   */
  notifyResolved?(
    notices: readonly ResolutionNotice[], ctx: AlertNotifyContext,
  ): Promise<boolean | AlertDeliveryResult>;
}

/** One resolution worth announcing: fixed for its (key, resolvedAt), so every retry is equal. */
export interface ResolutionNotice {
  key: string;
  kind: string;
  openedAt: string;
  resolvedAt: string;
  /** Confirmed pages this occurrence sent. */
  pages: number;
}

export interface AlertNotifyContext {
  /** `worker` / `api` — which driver observed this. */
  source: string;
  environment: string;
  now: Date;
}

/**
 * One JSON POST. `body` is the response text and is OPTIONAL — a fake that returns only a
 * status is still a valid `PostJson`, which is what keeps every existing test fake compiling.
 *
 * `headers` was added for `resendAlertSink` (`alert-mail.ts`), whose credential travels in an
 * `Authorization` header rather than in the URL path. Optional and LAST, so every existing
 * two-parameter fake remains assignable — a function taking fewer parameters satisfies a type
 * taking more, which is the property the widening leans on.
 */
export type PostJson = (
  url: string, body: string, headers?: Record<string, string>,
) => Promise<{ status: number; body?: string }>;

/**
 * Production `PostJson` over `fetch`, with a hard timeout. Injected so tests never open a socket.
 *
 * The RESPONSE TEXT is read on a refusal and only on a refusal. Every service this sink can
 * point at explains itself in that body — ntfy answers `{"code":42204,...}`, Slack answers
 * `invalid_token`, Discord answers a JSON error — and without it a rejection is a bare number
 * whose cause takes a deploy to learn. It is capped here rather than at the caller so a sink
 * pointed at something that answers megabytes cannot turn an alert into a memory event; the
 * read shares the same abort signal, so a server that stalls mid-body still times out.
 */
export const nodePostJson: PostJson = async (url, body, headers) => {
  const ac = new AbortController();
  const timer = setTimeout(() => { ac.abort(); }, 8000);
  try {
    // The JSON media type is this seam's CONTRACT (`PostJson` — one JSON POST), so a caller
    // cannot move it: caller headers first, the fixed content-type last, and any caller copy
    // stripped case-insensitively — header names are case-insensitive at the wire, so a
    // `Content-Type` beside our `content-type` would have combined into an invalid
    // `application/json, text/plain` rather than overriding cleanly.
    const merged: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers ?? {})) {
      if (k.toLowerCase() === "content-type") continue;
      merged[k] = v;
    }
    merged["content-type"] = "application/json";
    const res = await fetch(url, {
      method: "POST",
      headers: merged,
      body,
      signal: ac.signal,
    });
    if (res.status >= 200 && res.status < 300) return { status: res.status };
    let text: string | undefined;
    try { text = (await res.text()).slice(0, 300); } catch { /* a body we cannot read is not the story */ }
    return { status: res.status, body: text };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Make a failure sentence safe to log. The endpoint is a credential for most of what this sink
 * targets: an ntfy topic, a Slack hook path and a Discord webhook token are bearer secrets
 * carried in the URL path, and `fetch` failures and error bodies quote the request. The host is
 * kept — `ENOTFOUND` and `ECONNREFUSED` are the diagnosis and the host is not the secret — the
 * path is not. Bounded to 200 characters because this lands in every `alert_notified` line, and
 * an observability field that can be arbitrarily long is a log bill, not a diagnostic.
 */
export function redactEndpoint(raw: string, endpoint: string): string {
  let out = raw.replace(/\s+/g, " ").trim();
  let origin = "";
  let path = "";
  try { const u = new URL(endpoint); origin = u.origin; path = u.pathname; } catch { /* see below */ }
  // Longest match first: the whole URL collapses to its ORIGIN plus a masked path, so a reader
  // still learns which service refused. An endpoint that would not even parse has no origin to
  // keep and is masked whole — that value is itself the fault, and `webhookAlertSink` names it.
  if (endpoint) out = out.split(endpoint).join(origin ? `${origin}/<redacted>` : "<endpoint>");
  if (path.length >= 4) out = out.split(path).join("/<redacted>");
  return out.length > 200 ? `${out.slice(0, 200)}…` : out;
}

/**
 * The generic webhook sink — one JSON POST, no vendor SDK. The sink the worker uses: no
 * `packages/services` import, nothing beyond `fetch`. The payload carries a `text` field and a
 * structured `alerts` array — enough for ntfy, a Slack or Discord incoming webhook, or PagerDuty
 * Events; the operator sets `TF_ALERT_WEBHOOK_URL`. Unset means null and the pass has one fewer
 * sink. Set-but-unusable is not unset, and it used to look like it: a value that is not an
 * http(s) URL — classically quotes baked into an env value — made `fetch` throw into a bare
 * `false` forever. The URL is parsed once, here; a bad value produces a sink that refuses every
 * delivery with that stated reason.
 */
export function webhookAlertSink(url: string | undefined, post: PostJson = nodePostJson): AlertSink | null {
  if (!url || url.trim().length === 0) return null;
  const endpoint = url.trim();

  let parsed: URL | null = null;
  try { parsed = new URL(endpoint); } catch { parsed = null; /* reported as configError just below */ }
  const configError = parsed === null
    ? "TF_ALERT_WEBHOOK_URL is set but is not a parseable URL (surrounding quotes or whitespace in the value?)"
    : (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      ? `TF_ALERT_WEBHOOK_URL is set but its scheme is '${parsed.protocol}', not http(s)`
      : null;
  if (configError) {
    return {
      name: "webhook",
      notify: () => Promise.resolve({ ok: false, error: configError, outcome: "misconfigured" }),
    };
  }

  const send = async (render: () => string): Promise<AlertDeliveryResult> => {
    try {
      const res = await post(endpoint, render());
      if (res.status >= 200 && res.status < 300) return { ok: true, outcome: "ok" };
      return {
        ok: false,
        outcome: "refused",
        error: redactEndpoint(
          `HTTP ${res.status}${res.body ? ` — ${res.body}` : ""}`, endpoint,
        ),
      };
    } catch (err) {
      // A sink NEVER throws: the other sink must still get its chance. It does now say what
      // happened — `AbortError` (the 8 s timeout), `TypeError: fetch failed` with an
      // `ENOTFOUND`/`ECONNREFUSED` cause, a TLS failure — because "the webhook refused" with
      // no reason attached is the state this whole file spent months in.
      const e = err as { name?: string; message?: string; cause?: { message?: string; code?: string } };
      const cause = e?.cause?.code ?? e?.cause?.message ?? "";
      const text = `${e?.name ?? "Error"}: ${e?.message ?? String(err)}${cause ? ` (${cause})` : ""}`;
      return { ok: false, outcome: classifyTransportError(err), error: redactEndpoint(text, endpoint) };
    }
  };
  return {
    name: "webhook",
    notify: (alerts, ctx) => send(() => JSON.stringify({
      // `text`/`title` are what a chat webhook renders; everything else is ignored by
      // the ones that do not understand it and consumed by the ones that do.
      title: `ohmail ${ctx.environment}: ${alerts.length} alert(s)`,
      text: renderAlertText(alerts, ctx),
      source: ctx.source,
      environment: ctx.environment,
      firedAt: ctx.now.toISOString(),
      alerts: alerts.map((a) => ({
        key: a.key, kind: a.kind, severity: a.severity,
        title: a.title, detail: a.detail, count: a.count, oldestSeconds: a.oldestSeconds,
      })),
    })),
    // Built from the notices and the environment alone, so every retry posts the same bytes.
    notifyResolved: (notices, ctx) => send(() => JSON.stringify({
      title: `ohmail ${ctx.environment}: ${notices.length} resolved`,
      text: renderResolvedText(notices, ctx.environment),
      environment: ctx.environment,
      resolved: notices.map((n) => ({
        key: n.key, kind: n.kind, openedAt: n.openedAt, resolvedAt: n.resolvedAt, pages: n.pages,
      })),
    })),
  };
}

/** The plain-text body every sink can fall back to. Counts and ages only — never mail. */
export function renderAlertText(alerts: readonly Alert[], ctx: AlertNotifyContext): string {
  const head = `ohmail ${ctx.environment} — ${alerts.length} alert(s) firing (observed by ${ctx.source})`;
  const body = alerts.map((a) => `• [${a.severity}] ${a.title}\n  ${a.detail}`).join("\n");
  return `${head}\n\n${body}`;
}

/** The resolved notice's plain text, from the notices alone: no clock, no driver (see the mail's). */
export function renderResolvedText(notices: readonly ResolutionNotice[], environment: string): string {
  const head = `ohmail ${environment} — resolved: ${notices.map((n) => n.key).join(", ")}`;
  const body = notices.map((n) => `• ${n.key} (${n.kind}) — firing since ${n.openedAt}, resolved at ` +
    `${n.resolvedAt}, paged ${n.pages} time(s). It has stayed resolved since.`).join("\n");
  return `${head}\n\n${body}`;
}

/**
 * Every sink is tried; the pass reports which accepted and why the rest did not. `errors` holds
 * one `"<sink>: <reason>"` entry per sink that refused and said something. A flat array, not a
 * record keyed by sink name — and the reason is not taste: the logger's field census
 * (`ALLOWED_FIELDS` in `packages/core/src/log.ts`) gates keys at every depth, so `{ webhook:
 * "HTTP 429" }` would have had `webhook` dropped as an unknown field and the line would carry an
 * empty object; array elements inherit their parent key's verdict. A sink that throws in spite of
 * its contract is caught here and gets the exception's own text — the one reason not vetted by a
 * sink, so it is labelled `threw:` for a reader.
 */
export async function deliver(
  sinks: readonly AlertSink[],
  alerts: readonly Alert[] | ((sink: AlertSink) => readonly Alert[]),
  ctx: AlertNotifyContext,
): Promise<DeliveryReport> {
  const delivered: string[] = [];
  const failed: string[] = [];
  const errors: string[] = [];
  const outcomes: SinkOutcome[] = [];
  for (const sink of sinks) {
    let ok = false;
    let error: string | null = null;
    let outcome: AlertSinkOutcome | null = null;
    try {
      const out = await sink.notify(typeof alerts === "function" ? alerts(sink) : alerts, ctx);
      if (typeof out === "boolean") ok = out;
      else { ok = out.ok; error = out.error ?? null; outcome = out.outcome ?? null; }
    } catch (err) {
      ok = false;
      outcome = "threw";
      error = `threw: ${(err as { message?: string })?.message ?? String(err)}`.slice(0, 200);
    }
    // A sink that says nothing about its outcome still gets a code: the bare `boolean` return
    // is not deprecated, so the DEFAULT has to be honest rather than absent. `refused` is the
    // conservative reading of a failure that declined to explain itself — it claims only that
    // the delivery did not happen, never that the network was at fault.
    outcomes.push({ sink: sink.name, ok, outcome: outcome ?? (ok ? "ok" : "refused"), error });
    if (ok) { delivered.push(sink.name); continue; }
    failed.push(sink.name);
    if (error) errors.push(`${sink.name}: ${error}`);
  }
  return { delivered, failed, errors, outcomes };
}

/** One sink's verdict on one delivery attempt, as {@link deliver} saw it. */
export interface SinkOutcome {
  sink: string;
  ok: boolean;
  outcome: AlertSinkOutcome;
  /** The sink's own stated reason, already redacted by the sink. Null when it said nothing. */
  error: string | null;
}

export interface DeliveryReport {
  delivered: string[];
  failed: string[];
  errors: string[];
  /** One entry per sink ATTEMPTED, in sink order. The per-sink half of the same story. */
  outcomes: SinkOutcome[];
}

/* ════════════════════════════════════════════════════════════════════════════════════════
   The pass — evaluate, remember, notify, resolve
   ════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * How long one pass's CLAIM on a notification survives before another pass may take it.
 *
 * See {@link runAlertPass}. It bounds the only window in which a page can be lost: a driver
 * that claims an alert and then dies before delivering it. Two minutes is long enough to
 * cover the slowest possible delivery (two sinks × the 8 s webhook timeout, plus a Resend
 * round trip) by a wide margin, and short enough that a killed pass costs one cycle rather
 * than the full one-hour repeat interval.
 */
export const DEFAULT_CLAIM_TTL_MS = 2 * 60 * 1000;

/**
 * How many consecutive full-delivery failures make a configured sink an emergency. The worker
 * passes every 60 s and a pass that delivers nothing releases its claim, so a firing alert
 * against a broken sink retries every 60 s — three consecutive failures is about three minutes of
 * continuous refusal across three independent attempts. Lower, and a single transient — one 502,
 * one DNS blip — emits the loudest ERROR this file has, which is how an emergency signal gets
 * filtered. Higher, and the escalation drifts past the one-hour repeat — the first page of an
 * incident already lost before anyone is told the pager is broken. A count of attempts, not
 * minutes, so it holds for the external observer too.
 */
export const DEFAULT_SINK_FAILURE_ESCALATION = 3;

/**
 * The caller-owned memory behind "N consecutive failures". The caller's object, not a table: a
 * streak is a property of one long-lived driver's experience of one sink, and the worker holds it
 * for the life of its leadership — the scope over which "three in a row" means anything. Postgres
 * would buy durability across a restart and cost a migration plus another table on the admin
 * grant, for a counter whose worst-case loss is three minutes of escalation latency. A serverless
 * driver accumulates only while warm, so the observer escalates less reliably than the worker —
 * the right way round. {@link runAlertPass} MUTATES this; passed rather than returned so a caller
 * cannot forget to store it back.
 */
export interface DeliveryStreak {
  /** Per driver while schema skew prevents using the normal mail policy rows. */
  schemaBehindSince?: number;
  schemaMailedAt?: number;
  /**
   * Consecutive delivery ATTEMPTS that asked every usable arm and not one accepted. An attempt
   * that asked only some arms (a re-page the mail window held from the mail arm, an incident whose
   * mail verdict is the digest, a digest only the mail arm gets) neither counts nor clears.
   */
  consecutiveFailures: number;
  /** Whether the current streak has already been escalated. One ERROR per streak, then hourly. */
  escalated: boolean;
  /**
   * ISO of the last escalation of the current streak, null between streaks. A streak that holds
   * escalates again once this is {@link UNDELIVERABLE_REPEAT_MS} old: with every arm down, that
   * line is the last signal left, and once per streak let it scroll away. Optional, so a streak
   * object built by an older bundle still reads.
   */
  escalatedAt?: string | null;
  /**
   * ISO of this process's last self-probe ({@link selfProbe}): one per repeat window, so an arm
   * still broken is asked once an hour, not on every pass while the other driver's mail is held.
   */
  probedAt?: string | null;
  /**
   * The same memory, per sink — needed the moment a second vendor existed. The global counter is
   * cleared by ANY success: right while one arm's failure was total failure, silently inverted
   * with two — an arm that has refused every delivery for a month keeps its streak cleared by the
   * other arm's successes, so the deployment reports a healthy pager and has exactly one working
   * arm: the single-vendor state it just paid to leave, now invisible. Redundancy you cannot
   * observe is one arm and a false belief. So each sink keeps its own streak, and losing one arm
   * while the other delivers is its own named alarm ({@link SinkDegradation}) rather than a
   * silence.
   */
  sinks: Record<string, SinkStreak>;
}

/** One sink's experience of this driver, across passes. See {@link DeliveryStreak.sinks}. */
export interface SinkStreak {
  /** Consecutive delivery attempts THIS sink refused. Cleared by its own success only. */
  consecutiveFailures: number;
  /** Whether this sink's current streak has been reported. One report per streak. */
  escalated: boolean;
  /** The closed code from its most recent attempt, or null — it has never been attempted. */
  lastOutcome: AlertSinkOutcome | null;
  /** ISO of the last delivery this sink ACCEPTED, or null — it has never delivered one. */
  lastOkAt: string | null;
  /** Delivery attempts made through this sink. `0` is not health; it is absence of evidence. */
  attempts: number;
}

export function newSinkStreak(): SinkStreak {
  return { consecutiveFailures: 0, escalated: false, lastOutcome: null, lastOkAt: null, attempts: 0 };
}

export function newDeliveryStreak(): DeliveryStreak {
  return { consecutiveFailures: 0, escalated: false, escalatedAt: null, sinks: {} };
}

/** How often a standing full-delivery failure escalates again. See {@link DeliveryStreak.escalatedAt}. */
export const UNDELIVERABLE_REPEAT_MS = 60 * 60 * 1000;

/** Emitted on the ONE pass where a streak crosses the threshold. */
export interface SinkEscalation {
  consecutiveFailures: number;
  /** The sinks that refused on the crossing attempt. */
  sinks: string[];
  /** `"<sink>: <reason>"` for each that said anything. Flat — see {@link deliver}. */
  errors: string[];
}

/**
 * One arm of the pager is dead and the pages are still landing. Emitted on the one pass where an
 * individual sink's own streak crosses the threshold while something else delivered; {@link
 * SinkEscalation} is the other half — every arm down — and the two are deliberately disjoint
 * alarms for two different faults. This one is the quieter fault and the more dangerous posture:
 * nothing is failing that a human can feel, and the next vendor outage is now total — reported at
 * ERROR anyway, because the cost of learning it during the outage is the whole reason a second
 * arm exists. Not emitted on a pass where nothing delivered: that pass belongs to {@link
 * SinkEscalation}, and two alarms for one silence is how a real one gets filtered.
 */
export interface SinkDegradation {
  sink: string;
  consecutiveFailures: number;
  /** The closed code from the crossing attempt. */
  outcome: AlertSinkOutcome;
  /** This sink's own stated reason, already redacted by it. Null when it said nothing. */
  error: string | null;
  /** The sinks that DID accept — what redundancy is left, named rather than implied. */
  survivors: string[];
}

export interface AlertPassOptions extends EvaluateOptions {
  sinks?: readonly AlertSink[];
  /**
   * How long a still-firing CRITICAL alert waits before paging again. Default one hour.
   * Non-critical tiers hold for {@link renotifyUnchangedMs} while their signature is
   * unchanged; a signature change re-pages every tier immediately.
   */
  repeatMs?: number;
  /**
   * How long an UNCHANGED standing non-critical alert waits before paging again. Default
   * {@link DEFAULT_ALERT_RENOTIFY_UNCHANGED_MS} (24 h). "Unchanged" is the alert's
   * {@link Alert.signature} matching the one recorded at the last notification.
   */
  renotifyUnchangedMs?: number;
  /**
   * Where the consecutive-failure count for this driver lives. Omit and the pass still
   * reports every failure, but nothing escalates — an occasional one-shot caller has no
   * streak to speak of.
   */
  deliveryStreak?: DeliveryStreak;
  /** Consecutive failures before escalating. Default {@link DEFAULT_SINK_FAILURE_ESCALATION}. */
  escalateAfter?: number;
  /**
   * How long this pass's claim on a notification lasts if the pass never finishes. Default
   * {@link DEFAULT_CLAIM_TTL_MS}. Tests set it small to make lease expiry observable.
   */
  claimTtlMs?: number;
  /** Default {@link DEFAULT_CRITICAL_HOURLY_PAGES}. */
  criticalHourlyPages?: number;
  /** Default {@link DEFAULT_ALERT_FLAP_FLOOR_MS}. */
  flapFloorMs?: number;
  /** The first read's deadline. Default `ALERT_DB_FIRST_READ_MS`; tests set it small. */
  firstReadMs?: number;
  /**
   * The evaluation's deadline, every rule read included. Default `ALERT_DB_EVALUATE_MS`; the API
   * route passes what is left of it after the staff handle, so it counts from the request's start.
   */
  evaluateMs?: number;
  source?: string;
  environment?: string;
}

export interface AlertPassResult {
  now: string;
  /** Keys this pass announced as resolved (the resolution held past the flap floor). */
  resolutionsTold: string[];
  /**
   * Claimed keys whose MAIL the policy held: the kind's window already holds an accepted mail (or
   * another driver's is in flight). `retryAt` is when the window ends. Pagers still got them.
   */
  mailHeld: Array<{ alertKey: string; kind: string; retryAt: string | null }>;
  /** The daily digest a mail sink accepted on this pass, or null. */
  digest: AlertDigest | null;
  /** Everything currently wrong. */
  firing: Alert[];
  /** The subset this pass actually notified about (new, or past the repeat interval). */
  notified: Alert[];
  /** Alert keys that were firing and are not any more. */
  resolved: string[];
  /** Open rows no evaluation confirmed for their kind's horizon, closed with no notice owed. */
  closedUnconfirmed: string[];
  delivered: string[];
  failedSinks: string[];
  /** `"<sink>: <reason>"` for each refusal that stated one. Empty when nothing refused. */
  sinkErrors: string[];
  /** True when there were alerts to send and not one sink was CONFIGURED. */
  undeliverable: boolean;
  /**
   * Consecutive delivery attempts, including this one, that asked every usable arm and in which
   * no sink accepted. `0` when this pass delivered, and unchanged when this pass had nothing to
   * deliver or asked only some arms — an absence of attempts is not evidence of health, so it
   * neither counts nor clears.
   */
  sinkFailureStreak: number;
  /**
   * Non-null on the ONE pass where the streak reaches the threshold. The caller logs this at
   * ERROR: a CONFIGURED sink that refuses everything is the same state as no sink at all, and
   * it was the one the original `undeliverable` flag could not see.
   */
  escalate: SinkEscalation | null;
  /** One entry per delivery attempted on THIS pass (pages per sink, then any digest). */
  sinkOutcomes: SinkOutcome[];
  /**
   * The arms that just crossed their OWN failure threshold while the page still landed
   * elsewhere — redundancy lost, silently, which is the failure a second vendor is bought to
   * prevent and the one adding it creates. Empty on almost every pass. See
   * {@link SinkDegradation}.
   */
  sinkDegraded: SinkDegradation[];
  /**
   * Every CONFIGURED sink's standing health, whether or not this pass attempted it — the
   * snapshot `/health` publishes. A sink that has never been attempted appears with
   * `attempts: 0`, because an arm nobody has exercised is not evidence of anything and the
   * surface has to say so rather than leave it out.
   */
  sinkHealth: AlertSinkHealth[];
  /** The rules this pass did not read and why, sorted: a rule listed here cleared nothing. */
  unread: Array<{ kind: AlertKind; reason: UnreadReason }>;
  /** What this pass's read of the billing plane's `/v1/ops` came to (`off`: no reader stated). */
  planeOps: PlaneOpsState;
  /** The failed read's status or field path, for the host's `plane_ops_state` line; else null. */
  planeOpsFault: PlaneOpsFault | null;
}

/**
 * The `plane_ops_state` line a host writes when its driver's reading changed (`last` is the host's
 * own memory, updated here): info for a read, warn for anything else. `off` writes nothing, since
 * the host's boot line said so. Closed fields only: a state, a status, a field path.
 */
export function planeOpsStateLine(
  last: { key: string | null },
  result: Pick<AlertPassResult, "planeOps" | "planeOpsFault">,
): { level: "info" | "warn"; fields: { state: string; status?: number; reason?: string } } | null {
  if (result.planeOps === "off") return null;
  const status = result.planeOpsFault?.status ?? null;
  const field = result.planeOpsFault?.field ?? null;
  const key = `${result.planeOps}|${status ?? ""}|${field ?? ""}`;
  if (last.key === key) return null;
  last.key = key;
  return {
    level: result.planeOps === "read" ? "info" : "warn",
    fields: { state: result.planeOps, ...(status !== null ? { status } : {}), ...(field !== null ? { reason: field } : {}) },
  };
}

/** An evaluation's unread rules as a closed, sorted list. */
function unreadListOf(scope: EvaluationScope): Array<{ kind: AlertKind; reason: UnreadReason }> {
  return [...scope.unreadReasons].map(([kind, reason]) => ({ kind, reason }))
    .sort((a, b) => a.kind.localeCompare(b.kind));
}

/** One sink's standing health, as published. Closed codes only — see {@link sinkHealthOf}. */
export interface AlertSinkHealth {
  name: string;
  /** Its most recent closed code, or null — never attempted. */
  outcome: AlertSinkOutcome | null;
  consecutiveFailures: number;
  attempts: number;
  lastOkAt: string | null;
}

/**
 * The standing health of every configured sink — the shape `/health` publishes. Driven off the
 * sink list rather than the streak record, so an arm never attempted is present with `attempts:
 * 0` instead of absent: "not in the list" and "in the list, never exercised" read identically and
 * mean opposite things, and the second is the state a freshly-configured second vendor is in for
 * its first quiet hour. No prose: every field is a name, a closed code, a count or a timestamp —
 * the sink's own `error` sentence is vendor-authored and unbounded and stays in the log line,
 * where a drain gates it.
 */
export function sinkHealthOf(
  sinks: readonly AlertSink[], streak: DeliveryStreak | undefined,
): AlertSinkHealth[] {
  return sinks.map((sink) => {
    const s = streak?.sinks?.[sink.name];
    // An arm that could not be built is known dead from boot, not "never exercised".
    if (sink.unusable) {
      return {
        name: sink.name,
        outcome: "misconfigured" as const,
        consecutiveFailures: Math.max(s?.consecutiveFailures ?? 0, DEFAULT_SINK_FAILURE_ESCALATION),
        attempts: s?.attempts ?? 0,
        lastOkAt: null,
      };
    }
    return {
      name: sink.name,
      outcome: s?.lastOutcome ?? null,
      consecutiveFailures: s?.consecutiveFailures ?? 0,
      attempts: s?.attempts ?? 0,
      lastOkAt: s?.lastOkAt ?? null,
    };
  });
}

/**
 * THE PAGER'S OWN VERDICT, published on both hosts' `/health` as `pager`. `unarmed`: no arm at
 * all. `dead`: every arm has refused a full streak. `ok` otherwise, an arm never attempted
 * included (absence of evidence, which `alertSinks` beside it shows). A field and never a 503: a
 * dead pager must not restart a worker that syncs, nor fail a deploy on its own. With every arm
 * down this and the hourly `alerts_undeliverable` line are the only signals left.
 */
export type PagerVerdict = "ok" | "unarmed" | "dead";

export function pagerVerdictOf(
  arms: ReadonlyArray<Pick<AlertSinkHealth, "consecutiveFailures">>,
  threshold: number = DEFAULT_SINK_FAILURE_ESCALATION,
): PagerVerdict {
  if (arms.length === 0) return "unarmed";
  return arms.every((a) => a.consecutiveFailures >= threshold) ? "dead" : "ok";
}

/**
 * The arm a host composes when building a sink THREW: present and refusing, so `/health`, the
 * pager verdict and `alert_sink_degraded` see a broken arm instead of a missing one. `error` is
 * the host's own fixed sentence, never the exception's text. Marked `unusable`: `/health` reads it
 * misconfigured at a full streak, and the pass's stamp does not count it, so a driver left with
 * only such arms records no usable sink: the other driver lists it as "none", never as refusing.
 */
export function refusingAlertSink(name: string, error: string): AlertSink {
  return { name, unusable: true, notify: () => Promise.resolve({ ok: false, outcome: "misconfigured", error }) };
}

/**
 * Run one full pass: evaluate, reconcile against `alert_state`, notify what is new or overdue,
 * clear what resolved. Two drivers write this table, so "have we paged yet?" is a race: the
 * decision to notify is a CLAIM — row lock, due decision, one UPDATE, zero I/O; the loser reads
 * the committed lease and stays quiet. A claim writes only the lease;
 * `notified_at`/`notified_signature` move only on the guarded confirm, so a failed delivery and a
 * crashed pass are one state: the row minus an expired lease. No transaction is held across
 * delivery; settles are guarded by the pass's own lease; a crash costs at most `claimTtlMs`.
 * Delivery failures never throw; a DB failure propagates.
 */

/**
 * Advance the in-memory sink streak for one delivery attempt, and say what it escalated. A
 * function and not inline, which it was: two paths deliver — the ordinary pass, and the
 * schema-behind path that delivers without persisting because the table it would persist into is
 * the one missing a column. The second originally reported a zero streak and undefined health,
 * making a sink that refuses those pages invisible: attempts never advanced, no escalation fired,
 * and `/health` published stale sink health while every page about a half-finished deploy was
 * refused. Only the database write differs between the paths; the delivery and its outcome are
 * real in both, so the accounting is shared rather than copied.
 */
function accountDelivery(
  streak: DeliveryStreak | undefined,
  sinks: readonly AlertSink[],
  outcomes: readonly SinkOutcome[],
  delivered: readonly string[],
  failed: readonly string[],
  errors: readonly string[],
  now: Date,
  opts: AlertPassOptions,
): { escalate: SinkEscalation | null; sinkDegraded: SinkDegradation[] } {
    let escalate: SinkEscalation | null = null;
    const sinkDegraded: SinkDegradation[] = [];
    const threshold = opts.escalateAfter ?? DEFAULT_SINK_FAILURE_ESCALATION;
    if (streak && sinks.length > 0) {
      // A streak object built before per-sink memory existed — a stale compiled `dist/` in
      // another package is the reachable way to get one — would make every read below throw on
      // `undefined`. An observability feature may never be the thing that breaks the pass.
      if (!streak.sinks) streak.sinks = {};

      // ── each ARM's own memory, kept whatever the aggregate did ────────────────────────────
      for (const o of outcomes) {
        const per = (streak.sinks[o.sink] ??= newSinkStreak());
        per.attempts += 1;
        per.lastOutcome = o.outcome;
        if (o.ok) {
          per.consecutiveFailures = 0;
          per.escalated = false;
          per.lastOkAt = now.toISOString();
        } else {
          per.consecutiveFailures += 1;
        }
      }

      if (delivered.length > 0) {
        // ANY success clears the AGGREGATE, including a success on a different sink than the one
        // failing: the question this answers is "did an alert reach a human", not "is every sink
        // well". That second question is the per-arm loop above, and it is asked here — a pass
        // that delivered is exactly the pass on which a dead arm would otherwise be invisible.
        streak.consecutiveFailures = 0;
        streak.escalated = false;
        streak.escalatedAt = null;
        for (const o of outcomes) {
          if (o.ok) continue;
          const per = streak.sinks[o.sink];
          if (!per || per.escalated || per.consecutiveFailures < threshold) continue;
          per.escalated = true;
          sinkDegraded.push({
            sink: o.sink,
            consecutiveFailures: per.consecutiveFailures,
            outcome: o.outcome,
            error: o.error,
            survivors: [...delivered],
          });
        }
      } else if (sinks.every((s) => s.unusable || outcomes.some((o) => o.sink === s.name))) {
        // EVERY USABLE ARM WAS ASKED and none accepted: only that is "alerts reach nobody". An
        // attempt that asked some of them (a re-page the mail window held from the mail arm, an
        // incident whose mail verdict is the digest, a digest only the mail arm gets) says nothing
        // about the arms it did not ask, so it neither counts nor escalates; counted, one dead
        // pager arm beside a mail arm that delivers read as a pager reaching nobody. The per-arm
        // counters above moved either way. The database streak applies the same rule to the
        // whole pass, notices included (`stampOf` in `runAlertPass`).
        streak.consecutiveFailures += 1;
        // Once per streak, and again every hour it holds: with every arm down this ERROR is the
        // last signal there is. A streak escalated without a stamp (an older object) re-arms now.
        const lastAt = streak.escalatedAt ? Date.parse(streak.escalatedAt) : Number.NaN;
        const due = !streak.escalated || !Number.isFinite(lastAt)
          || now.getTime() - lastAt >= UNDELIVERABLE_REPEAT_MS;
        if (streak.consecutiveFailures >= threshold && due) {
          streak.escalated = true;
          streak.escalatedAt = now.toISOString();
          escalate = { consecutiveFailures: streak.consecutiveFailures, sinks: [...failed], errors: [...errors] };
        }
        // Per-arm reports are deliberately NOT emitted here — see {@link SinkDegradation}. The
        // per-arm counters above still advanced, and their `escalated` flags are still false, so
        // an arm that stayed dead is named on the first pass the other one recovers.
      }
    }

  return { escalate, sinkDegraded };
}

/** The same accounting, for the last-resort page (`alert-last-resort.ts`), which writes no row. */
export const accountSinkDelivery = accountDelivery;

/* ════════════════════════════════════════════════════════════════════════════════════════
   THE ALERT-ROW FENCE — one rule, and every writer of `alert_state` goes through it
   ════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * No pass may write, delete or claim over a row a NEWER pass has stamped. A function, not a line
 * in three places: the fence was first a `setWhere` on the observation upsert alone — but the
 * invariant is about the ROW, and the upsert is only one way a pass touches it. The resolution
 * delete was unconditional, so an older pass erased a newer pass's observation and notification
 * record; the claim read the newer `last_seen_at` under its own lock and did not use it, so an
 * older pass could send its stale alert. The settle is fenced on the lease, a different question.
 * `alert-state-writers.test.ts` asserts by census that no other mutation of the table exists in
 * this file.
 */
/**
 * THE ONLY WAY TO READ OPEN ALERTS. Every reader of `alert_state` that means "what is wrong right
 * now" goes through this, and `alert-state-writers.test.ts` asserts by census that no other
 * select of the table exists. Resolution MARKS rather than deletes (cloud 0030), which gives the
 * observation write's insert branch something to fence against. The cost is that every reader now
 * shares a way to be wrong: a select that forgets `resolved_at IS NULL` renders resolved history
 * as live incidents — the board filling with things already fixed. One accessor, one predicate,
 * one place to get it right.
 */
export function selectOpenAlerts<T extends Record<string, AnyPgColumn>>(
  db: Tx, columns: T, extra?: SQL,
) {
  const open = isNull(alertState.resolvedAt);
  return db.select(columns).from(alertState).where(extra ? and(open, extra) : open);
}

/**
 * A MAIL POLICY ROW (`mail:<kind>`, `mail:digest`): born resolved at the epoch, `cls = 'signal'`,
 * so every open-alert reader, the close loop and the resolution notices skip it by their own
 * predicates. `notified_at` is the last mail a mail sink accepted for the window, `claimed_until`
 * the in-flight lease. The second select of the table, and it names its kind.
 */
export function selectMailPolicyRow(db: Tx, key: string) {
  return db.select({
    notifiedAt: alertState.notifiedAt,
    notifiedSignature: alertState.notifiedSignature,
    claimedUntil: alertState.claimedUntil,
  }).from(alertState).where(and(eq(alertState.alertKey, key), eq(alertState.kind, MAIL_POLICY_ROW_KIND)));
}

/**
 * THE DIGEST'S WINDOW: every incident row that opened, was seen or resolved after `since`, open
 * first, critical first, newest first. `cls = 'incident'` excludes signals and policy rows alike.
 */
export function selectDigestRows(db: Tx, since: Date) {
  const touched = sql`greatest(${alertState.openedAt}, ${alertState.lastSeenAt},
    coalesce(${alertState.resolvedAt}, '-infinity'::timestamptz))`;
  return db.select({
    key: alertState.alertKey, kind: alertState.kind, severity: alertState.severity,
    title: alertState.title, openedAt: alertState.openedAt, resolvedAt: alertState.resolvedAt,
  }).from(alertState)
    .where(and(eq(alertState.cls, "incident"), sql`${touched} > ${since.toISOString()}::timestamptz`))
    .orderBy(
      sql`${alertState.resolvedAt} is not null`, sql`${alertState.severity} <> 'critical'`,
      sql`${touched} desc`, alertState.alertKey,
    );
}

/**
 * THE LATEST EPISODE PER KEY, ONCE RESOLVED: rows resolved inside `[from, to)`, newest first,
 * policy rows excluded by kind. `alert_key` is the primary key, so an earlier episode of a key is
 * gone and a key that fired again is open (read through {@link selectOpenAlerts}). The fourth
 * select of the table; the title and detail are blank here by the resolution's own write.
 */
export function selectLatestResolvedAlerts(db: Tx, from: Date, to: Date, limit: number) {
  return db.select({
    key: alertState.alertKey, kind: alertState.kind, severity: alertState.severity, cls: alertState.cls,
    openedAt: alertState.openedAt, resolvedAt: alertState.resolvedAt, lastSeenAt: alertState.lastSeenAt,
    notifiedAt: alertState.notifiedAt, count: alertState.count,
  }).from(alertState)
    .where(and(
      isNotNull(alertState.resolvedAt),
      ne(alertState.kind, MAIL_POLICY_ROW_KIND),
      gte(alertState.resolvedAt, from),
      lt(alertState.resolvedAt, to),
    ))
    .orderBy(desc(alertState.resolvedAt), alertState.alertKey)
    .limit(limit);
}

/**
 * There is no prune, and that is the fix. The tombstone is what the observation write's INSERT
 * branch fences against: without the row, an older pass finds an empty table, inserts, and
 * re-opens a resolved incident. Two attempts to bound the tombstones both put that back — a
 * count, and a count plus an age horizon; both were wrong because a pass has no enforced deadline
 * and the lease is acquired after the observation write. Resolution already blanks the payload,
 * leaving a key, two stamps, a class and the notification record. Growth is bounded by distinct
 * keys, not traffic: `alert_key` is the primary key, so a flapping condition reuses one row. With
 * no prune, the blind role's DELETE has no remaining user (see `staff-grants.ts`).
 */

function notWrittenByANewerPass(at: Date) {
  const iso = at.toISOString();
  // ── BOTH STAMPS, AND THE SECOND ONE IS WHY THE TOMBSTONE WORKS ────────────────────────
  //
  // `last_seen_at` alone does not close the race the tombstone was added for. Resolution marks
  // the row and leaves `last_seen_at` where the last OBSERVATION put it, so an older pass
  // arriving after a newer pass resolved the key finds a stamp OLDER than its own `now`, passes
  // a last-seen-only fence, clears `resolved_at` and re-opens the incident — the resurrection,
  // reintroduced by the very column meant to prevent it. Keeping the row is what gives the fence
  // something to read; reading BOTH stamps is what makes it answer correctly.
  return sql`${alertState.lastSeenAt} <= ${iso}::timestamptz
    and coalesce(${alertState.resolvedAt}, '-infinity'::timestamptz) <= ${iso}::timestamptz`;
}

/**
 * Announce resolutions that held past the flap floor, one notice per key that paged. The claim is
 * one fenced UPDATE on the lease (the row lock serialises two drivers); a confirm spends the
 * occurrence's `notify_count`, so the same resolution is never told twice; a refusal releases the
 * lease and the next pass retries the identical notice. Sinks without `notifyResolved` are skipped.
 */
async function tellResolutions(
  db: Tx, sinks: readonly AlertSink[], ctx: AlertNotifyContext, floorAt: Date, leaseUntil: Date,
): Promise<{ told: string[]; accepted: Set<string>; refused: Set<string> }> {
  /** Which arms took or refused a notice: proof of reach for the pass's stamp. */
  const accepted = new Set<string>();
  const refused = new Set<string>();
  const tellers = sinks.filter((s) => typeof s.notifyResolved === "function");
  if (tellers.length === 0) return { told: [], accepted, refused };
  const horizon = new Date(floorAt.getTime() - RESOLUTION_NOTICE_HORIZON_MS);
  const owed = await db.update(alertState)
    .set({ claimedUntil: leaseUntil })
    .where(and(
      isNotNull(alertState.resolvedAt),
      lte(alertState.resolvedAt, floorAt),
      gt(alertState.resolvedAt, horizon),
      gt(alertState.notifyCount, 0),
      or(isNull(alertState.claimedUntil), lte(alertState.claimedUntil, ctx.now)),
      notWrittenByANewerPass(ctx.now),
    ))
    .returning({
      key: alertState.alertKey, kind: alertState.kind, openedAt: alertState.openedAt,
      resolvedAt: alertState.resolvedAt, pages: alertState.notifyCount,
    });
  const told: string[] = [];
  const iso = (d: unknown): string => new Date(d as string).toISOString();
  for (const row of [...owed].sort((a, b) => a.key.localeCompare(b.key))) {
    const notice: ResolutionNotice = {
      key: row.key, kind: row.kind, openedAt: iso(row.openedAt),
      resolvedAt: iso(row.resolvedAt), pages: Number(row.pages),
    };
    let ok = false;
    for (const sink of tellers) {
      let took = false;
      try {
        const out = await sink.notifyResolved!([notice], ctx);
        took = typeof out === "boolean" ? out : out.ok;
      } catch { /* never throws by contract; a thrown one is a refusal */ }
      (took ? accepted : refused).add(sink.name);
      if (took) ok = true;
    }
    await db.update(alertState)
      .set(ok ? { notifyCount: 0, claimedUntil: null } : { claimedUntil: null })
      .where(and(eq(alertState.alertKey, row.key), eq(alertState.claimedUntil, leaseUntil)));
    if (ok) told.push(row.key);
  }
  return { told, accepted, refused };
}

const EPOCH = new Date(0);

/**
 * Make the policy rows a pass may claim. Keyed on `alert_key` and nothing else: an existing row
 * is left exactly as it is, so the insert can never move a window.
 */
async function ensurePolicyRows(db: Tx, keys: readonly string[]): Promise<void> {
  await db.insert(alertState)
    .values(keys.map((alertKey) => ({
      alertKey, kind: MAIL_POLICY_ROW_KIND, severity: "warning", resolvedAt: EPOCH,
      cls: "signal" as const, notifyCount: 0,
    })))
    .onConflictDoNothing({ target: alertState.alertKey });
}

/** Lease one policy row, under the lock its caller holds, only if no other lease is live. */
async function claimPolicyRow(tx: Tx, key: string, leaseUntil: Date, now: Date): Promise<void> {
  await tx.update(alertState)
    .set({ claimedUntil: leaseUntil })
    .where(and(
      eq(alertState.alertKey, key), eq(alertState.kind, MAIL_POLICY_ROW_KIND),
      or(isNull(alertState.claimedUntil), lte(alertState.claimedUntil, now)),
    ));
}

/**
 * Settle one policy row this pass leased: a mail sink ACCEPTED (`notified_at` moves, the window
 * restarts) or it did not (the lease goes and nothing else, so the next pass is admitted).
 */
async function settlePolicyRow(
  db: Tx, key: string, leaseUntil: Date, accepted: { now: Date; signature: string | null } | null,
): Promise<void> {
  await db.update(alertState)
    .set(accepted
      ? {
        notifiedAt: accepted.now, claimedUntil: null,
        ...(accepted.signature ? { notifiedSignature: accepted.signature } : {}),
      }
      : { claimedUntil: null })
    .where(and(eq(alertState.alertKey, key), eq(alertState.claimedUntil, leaseUntil)));
}

/**
 * The daily digest: one claim on `mail:digest`, due 24 h after the last digest a mail sink
 * accepted, refused on an empty window and, for a week, on one that only repeats the last. Returns
 * what was sent, or null.
 */
async function sendDigest(
  db: Tx, sinks: readonly AlertSink[], ctx: AlertNotifyContext, leaseUntil: Date,
): Promise<{ digest: AlertDigest | null; outcomes: SinkOutcome[] }> {
  const tellers = sinks.filter((s) => s.channel === "mail" && typeof s.notifyDigest === "function");
  if (tellers.length === 0) return { digest: null, outcomes: [] };
  const now = ctx.now;
  const digest = await db.transaction(async (tx): Promise<AlertDigest | null> => {
    const [row] = await selectMailPolicyRow(tx, DIGEST_POLICY_KEY).limit(1).for("update");
    if (!row) return null;
    const lease = row.claimedUntil ? new Date(row.claimedUntil as unknown as string) : null;
    if (lease !== null && lease.getTime() > now.getTime()) return null;
    const stamped = row.notifiedAt ? new Date(row.notifiedAt as unknown as string) : null;
    const last = stamped !== null && stamped.getTime() <= now.getTime() + MAIL_CLOCK_SKEW_MS ? stamped : null;
    const due = last === null || last.getTime() <= now.getTime() - DIGEST_INTERVAL_MS;
    if (!due) return null;
    const since = last ?? new Date(now.getTime() - DIGEST_INTERVAL_MS);
    const rows = await selectDigestRows(tx, since);
    if (rows.length === 0) return null;
    if (last !== null && digestOnlyRepeats(rows, last, now)) return null;
    await claimPolicyRow(tx, DIGEST_POLICY_KEY, leaseUntil, now);
    return renderDigestInput(rows, since, now);
  });
  if (digest === null) return { digest: null, outcomes: [] };
  // Each attempt is accounted like a page's, so an arm that refuses only digests still shows.
  const outcomes: SinkOutcome[] = [];
  for (const sink of tellers) {
    try {
      const out = await sink.notifyDigest!(digest, ctx);
      const ok = typeof out === "boolean" ? out : out.ok;
      const error = typeof out === "boolean" ? null : out.error ?? null;
      const code = typeof out === "boolean" ? null : out.outcome ?? null;
      outcomes.push({ sink: sink.name, ok, outcome: code ?? (ok ? "ok" : "refused"), error });
    } catch (err) {
      outcomes.push({
        sink: sink.name, ok: false, outcome: "threw",
        error: `threw: ${(err as { message?: string })?.message ?? String(err)}`.slice(0, 200),
      });
    }
  }
  const ok = outcomes.some((o) => o.ok);
  await settlePolicyRow(db, DIGEST_POLICY_KEY, leaseUntil, ok ? { now, signature: null } : null);
  return { digest: ok ? digest : null, outcomes };
}

/** The columns {@link unpagedUnevaluated} reads off an open `alert_state` row. */
interface OpenAlertRow {
  alertKey: string; kind: string; notifyCount: number | null; lastSeenAt: unknown;
  cls: string | null; severity: string; title: string | null; detail: string | null;
  count: number | null; affectedAccounts: number | null; fixHref: string | null;
}

/**
 * OPEN INCIDENTS NOBODY WAS TOLD ABOUT, THAT THIS PASS COULD NOT LOOK AT. Claiming only `firing`
 * left such a row unpaged for good once its rule stopped reading it: the 2026-09-23 `api_5xx_rate`
 * opened, its claim did not deliver, the next windows were sampled ("not measured"), and nothing
 * claimed it again. These stay due until a page is confirmed, the rule clears them, or the
 * unconfirmed horizon closes them; rebuilt from the row, since this pass evaluated nothing for them.
 */
function unpagedUnevaluated(
  rows: readonly OpenAlertRow[], firingKeys: ReadonlySet<string>, scope: EvaluationScope,
  t: AlertThresholds, now: Date,
): Alert[] {
  const out: Alert[] = [];
  for (const r of rows) {
    if (firingKeys.has(r.alertKey) || r.cls !== "incident" || Number(r.notifyCount ?? 0) !== 0) continue;
    if (!Object.prototype.hasOwnProperty.call(ALERT_KIND_ARMS, r.kind)) continue;
    const arms = alertKindArms(r.kind);
    if (arms.evaluated(r.alertKey, scope)) continue;
    const seen = new Date(r.lastSeenAt as string).getTime();
    if (seen <= now.getTime() - arms.unconfirmedAfterMs(t)) continue; // the close loop takes it
    out.push(rebuiltFromRow(r, now));
  }
  return out;
}

/** An open row as an alert this pass may claim, though it evaluated nothing for it. */
function rebuiltFromRow(r: OpenAlertRow, now: Date): Alert {
  const seen = new Date(r.lastSeenAt as string).getTime();
  return {
    key: r.alertKey,
    kind: r.kind as AlertKind,
    severity: r.severity === "critical" ? "critical" : "warning",
    title: r.title ?? r.detail ?? r.kind,
    detail: `${r.detail ?? ""}${r.detail ? " " : ""}(last measured ${humanAge(secondsBetween(now, new Date(seen)))} ago)`,
    count: Number(r.count ?? 1),
    oldestSeconds: null,
    cls: "incident",
    affectedAccounts: r.affectedAccounts,
    fixHref: r.fixHref,
  };
}

/**
 * THE REPAIRED ARM'S PROOF. The database streak resets only on a delivery, and once the other
 * driver has paged `alert_driver_undeliverable:<this driver>` nothing is left for this driver to
 * deliver: the alarm outlived the fault. While this driver's own recorded streak is at the line,
 * its pass carries that row itself whenever the row is due again, past the mail window. A repaired
 * arm delivers it, the streak resets and the other driver clears the row on its next pass; a
 * still-broken arm refuses it, at most once per re-page window, and nobody is paged.
 */
function selfProbe(
  rows: readonly OpenAlertRow[], scope: EvaluationScope, usable: number, t: AlertThresholds, now: Date,
): Alert | null {
  if (!scope.driver || !scope.selfPagerRefusing || usable === 0) return null;
  const r = rows.find((x) => x.alertKey === `alert_driver_undeliverable:${scope.driver}`);
  if (!r || r.cls !== "incident") return null;
  const seen = new Date(r.lastSeenAt as string).getTime();
  if (seen <= now.getTime() - alertKindArms(r.kind).unconfirmedAfterMs(t)) return null;
  return rebuiltFromRow(r, now);
}

export async function runAlertPass(db: Tx, opts: AlertPassOptions = {}): Promise<AlertPassResult> {
  const now = opts.now ?? new Date();
  const repeatMs = opts.repeatMs ?? DEFAULT_ALERT_REPEAT_MS;
  const renotifyUnchangedMs = opts.renotifyUnchangedMs ?? DEFAULT_ALERT_RENOTIFY_UNCHANGED_MS;
  const claimTtlMs = opts.claimTtlMs ?? DEFAULT_CLAIM_TTL_MS;
  const sinks = opts.sinks ?? [];
  const delay = productionMailDelayMs(opts.environment);
  const t: AlertThresholds = { ...DEFAULT_ALERT_THRESHOLDS, ...opts.thresholds };
  const usable = sinks.filter((s) => !s.unusable);
  // `alert_sink_degraded` reads this driver's own arms, as the last delivery left them; an arm
  // that could not be built counts as a full refusal streak from boot.
  const sinkStreaks: SinkStreakReading | undefined = opts.sinkStreaks ?? (opts.deliveryStreak
    ? {
      sinks: sinks.map((s) => s.name),
      streaks: Object.fromEntries(sinks.map((s) => {
        const cur = opts.deliveryStreak!.sinks?.[s.name];
        return [s.name, s.unusable
          ? { consecutiveFailures: Math.max(cur?.consecutiveFailures ?? 0, t.driverUndeliverableStreak), attempts: Math.max(cur?.attempts ?? 0, 1) }
          : { consecutiveFailures: cur?.consecutiveFailures ?? 0, attempts: cur?.attempts ?? 0 }];
      })),
    }
    : undefined);
  // The first read under a deadline and the `preflight` tag: a database that is gone fails the
  // pass in bounded time with an error the last-resort page can classify. The whole evaluation
  // under a deadline too: a database too slow for the rule reads fails the pass (`evaluate`, the
  // deadline's code) instead of running it into the API platform's limit, where nothing is caught.
  // Only the reads: what the pass writes and delivers afterwards is not under it.
  const firstReadMs = opts.firstReadMs ?? ALERT_DB_FIRST_READ_MS;
  const { alerts: firing, scope } = await evaluationUnderDeadline(() => evaluateAlertsWithScope(db, {
    ...opts, sinkStreaks, usableSinks: opts.usableSinks ?? usable.length,
  }, (read) => readAlertDatabase("preflight", read, firstReadMs)), opts.evaluateMs ?? ALERT_DB_EVALUATE_MS);

  // The database is older than this bundle: deliver, do not persist. `alert_state` is one of the
  // tables the older schema lacks columns for — the preflight's marker IS a column this function
  // writes on every observation — so the ordinary path would raise 42703 while recording the
  // finding that explains the outage. This path hands the alert straight to the sinks and touches
  // no table. The long-lived driver keeps the confirmation clock until a healthy read.
  const memory = opts.deliveryStreak;
  if (isSchemaBehind(firing)) {
    if (memory) memory.schemaBehindSince ??= now.getTime();
    const since = memory?.schemaBehindSince ?? now.getTime();
    const mailDue = !delay || (now.getTime() - since >= delay &&
      now.getTime() - (memory?.schemaMailedAt ?? -Infinity) >= mailCooldownMs("schema_behind"));
    const arms = sinks.filter((sink) => sink.channel !== "mail" || mailDue);
    const ctx: AlertNotifyContext = {
      source: opts.source ?? "api",
      environment: opts.environment ?? "production",
      now,
    };
    const { delivered, failed, errors, outcomes } = await deliver(arms, firing, ctx);
    if (memory && arms.some((sink) => sink.channel === "mail" && delivered.includes(sink.name))) {
      memory.schemaMailedAt = now.getTime();
    }
    // The SAME accounting the ordinary path runs — only the database write is skipped here.
    const behindStreak = opts.deliveryStreak;
    const behindAcct = accountDelivery(
      behindStreak, sinks, outcomes, delivered, failed, errors, now, opts,
    );
    // This pass cannot record that it ran, and pretending otherwise was the defect. A
    // `recordAlertPass` call stood here, added to stop the other arm reporting this one dark. It
    // could not work: in both states this path exists for, the write is impossible — if cloud
    // 0030 is not applied, `alert_pass_runs` does not exist; if it is applied but the hardening
    // script was not re-run, the blind role lacks the grant. `recordAlertPass` swallows the error
    // by contract, so the call looked like a fix, changed nothing, and left the false page it was
    // written to prevent. The honest response is not to record a liveness this arm cannot prove:
    // `alert_driver_dark`'s detail now tells the operator what the page might mean.
    return {
      now: now.toISOString(),
      firing,
      notified: arms.length ? firing : [],
      // NOTHING IS RESOLVED FROM HERE, and that is not an omission. This pass could not read
      // `alert_state` at all, so it knows nothing about what was open — and "I could not look"
      // must never be spelled as "it cleared", which is the same rule the scoped-kind exemption
      // above enforces for a rule an arm declines to evaluate.
      resolved: [],
      closedUnconfirmed: [],
      resolutionsTold: [],
      mailHeld: [],
      digest: null,
      delivered,
      failedSinks: failed,
      sinkErrors: errors,
      undeliverable: sinks.length === 0,
      // ── THE STREAK IS STILL ACCOUNTED FOR, EVEN THOUGH NOTHING IS PERSISTED ────────
      //
      // Only the DATABASE write is skipped here; the delivery is real and its outcome is real.
      // Reporting a zero streak and an undefined health made a sink that refuses these pages
      // invisible: its attempts never advanced, no escalation ever fired, and `/health` kept
      // publishing stale or zero sink health while every page about a half-finished deploy was
      // being refused. A pager that cannot deliver the schema alert is precisely the pager
      // somebody needs to know about, so the in-memory streak the caller handed us is advanced
      // exactly as the ordinary path advances it.
      sinkFailureStreak: behindStreak?.consecutiveFailures ?? 0,
      escalate: behindAcct.escalate,
      sinkOutcomes: outcomes,
      sinkDegraded: behindAcct.sinkDegraded,
      sinkHealth: sinkHealthOf(sinks, behindStreak),
      unread: unreadListOf(scope),
      // Not asked: the pass stopped at the preflight.
      planeOps: "off",
      planeOpsFault: null,
    };
  }

  if (memory) delete memory.schemaBehindSince;
  const firingKeys = new Set(firing.map((a) => a.key));

  const existing = await selectOpenAlerts(db, {
    alertKey: alertState.alertKey,
    kind: alertState.kind,
    notifiedAt: alertState.notifiedAt,
    notifiedSignature: alertState.notifiedSignature,
    notifyCount: alertState.notifyCount,
    lastSeenAt: alertState.lastSeenAt,
    cls: alertState.cls,
    severity: alertState.severity,
    title: alertState.title,
    detail: alertState.detail,
    count: alertState.count,
    affectedAccounts: alertState.affectedAccounts,
    fixHref: alertState.fixHref,
  });
  const byKey = new Map(existing.map((r) => [r.alertKey, r]));
  const carried = unpagedUnevaluated(existing, firingKeys, scope, t, now);
  const probedAt = opts.deliveryStreak?.probedAt ? Date.parse(opts.deliveryStreak.probedAt) : Number.NaN;
  const probe = opts.deliveryStreak && !(now.getTime() - probedAt < repeatMs)
    ? selfProbe(existing, scope, usable.length, t, now) : null;
  /** Keys carried as this driver's own proof of reach: past the mail window, see {@link selfProbe}. */
  const probeKeys = new Set<string>(probe ? [probe.key] : []);
  if (probe && !carried.some((a) => a.key === probe.key)) carried.push(probe);

  // No same-key escalation arm by severity flip alone — that existed for one pass's lifetime and
  // was twice discarded: without carried state it lacked the claim's three properties
  // (page-at-once, retry-after-failure, crash-survival). A tier that must page immediately is a
  // tier with its own key (`sync_lag:critical`): a new key's first observation has `notified_at`
  // NULL, which the ordinary claim pages at once. What does exist is the ESCALATION arm:
  // `notified_signature` holds the firing's CONFIRMED peak (written only by the guarded confirm;
  // a claim writes nothing but its lease), so a failed delivery retries and a crashed pass costs
  // `claimTtlMs`, not the interval. A severity rise passes the peak and pages once the floor
  // passes — through the claim, not around it. A fall never passes it.

  // ── record the observation (opened_at survives an UPSERT; last_seen_at advances) ──────
  //
  // BEFORE the claim, not after: the claim is an UPDATE, so the row has to exist for a first
  // observation to be claimable at all.
  const flapFloorMs = opts.flapFloorMs ?? DEFAULT_ALERT_FLAP_FLOOR_MS;
  const floorAt = new Date(now.getTime() - flapFloorMs);
  const reopenedAfterFloor = sql`(${alertState.resolvedAt} is not null
    and ${alertState.resolvedAt} <= ${floorAt.toISOString()}::timestamptz)`;
  // ONE STATEMENT FOR EVERY FIRING ALERT. The conflict arm reads each row's own values through
  // `excluded`, so it is the per-alert statement it always was, sent once. A key observed twice in one
  // pass keeps its LAST observation, as two statements in a row did.
  const observed = [...new Map(firing.map((a) => [a.key, a])).values()];
  const incoming = (c: string) => sql.raw(`excluded.${c}`);
  const demoted = sql`(${alertState.cls} = 'incident' and ${incoming("cls")} = 'signal')`;
  // A brief recovery keeps the original confirmation clock. Only a still-firing
  // critical incident can mail, and a full delay in the clear starts a new episode.
  const clearedBy = new Date(now.getTime() - delay);
  const restartClock = delay ? sql`(${reopenedAfterFloor} or
    (${incoming("severity")} = 'critical' and ${incoming("cls")} = 'incident' and
      ((${alertState.resolvedAt} is not null and ${alertState.resolvedAt} <= ${clearedBy.toISOString()}::timestamptz) or
       ${alertState.severity} <> 'critical' or ${alertState.cls} <> 'incident' or
       (${incoming("kind")} = 'sync_lag' and coalesce(${alertState.affectedAccounts}, 0) < ${SYNC_LAG_PAGE_ACCOUNTS}
        and ${incoming("affected_accounts")} >= ${SYNC_LAG_PAGE_ACCOUNTS}))))` : reopenedAfterFloor;
  if (observed.length > 0) {
    await db
      .insert(alertState)
      .values(observed.map((alert) => ({
        alertKey: alert.key,
        kind: alert.kind,
        severity: alert.severity,
        openedAt: now,
        lastSeenAt: now,
        notifyCount: 0,
        detail: alert.detail,
        // BOTH CLASSES ARE RECORDED HERE. A signal opens, updates and resolves its row exactly
        // as an incident does — it is on the board, it carries an `opened_at` an operator can
        // age, and it clears by itself. The class changes what happens at DELIVERY and nothing
        // else; a signal that was not written down would be an observation nobody could act on
        // later, which is not the same thing as one that does not page.
        cls: alertClass(alert),
        affectedAccounts: alert.affectedAccounts ?? null,
        fixHref: alert.fixHref ?? null,
        // WHAT THE RULE SAID, so no reader has to invent it. Every surface that reads this table
        // rather than evaluating — a driverless console read, the two driver-keyed rules, the
        // role-scoped one — used to reconstruct these two: the count as a hardcoded 1, the title
        // as the detail's first sentence.
        title: alert.title,
        count: alert.count,
      })))
      .onConflictDoUpdate({
        target: alertState.alertKey,
        // `cls` IS, and it has to be: the promoting rules (`sync_lag`, `storage_at_cap`) compute
        // their class from a population that moves between passes, so a condition that spreads
        // from two accounts to twenty must become an incident on the row a human is looking at
        // and not only in the pass's return value. The class is in those rules' signatures too,
        // so the promotion re-pages rather than inheriting the signal's confirmation.
        set: {
          // A CONDITION THAT FIRES AGAIN RE-OPENS ITS ROW. The fence above has already refused
          // every pass older than the resolution, so reaching here means this observation is
          // genuinely newer than the mark — the same key, wrong again, and open again.
          resolvedAt: null,
          lastSeenAt: now,
          severity: incoming("severity"),
          detail: incoming("detail"),
          kind: incoming("kind"),
          cls: incoming("cls"),
          affectedAccounts: incoming("affected_accounts"),
          fixHref: incoming("fix_href"),
          title: incoming("title"),
          count: incoming("count"),
          // A demotion ENDS the occurrence: stamp, signature and count go, so a later promotion
          // is a first observation the claim pages at once — kept, a key that paged, dropped to a
          // signal and came back compared equal and the second outage paged nobody for a day.
          // A re-open past the flap floor ends it too (new `opened_at`, no history). A re-open
          // INSIDE the floor keeps push history even if critical mail needs a new clock.
          openedAt: sql`case when ${restartClock}
            then ${now.toISOString()}::timestamptz else ${alertState.openedAt} end`,
          notifiedAt: sql`case when ${reopenedAfterFloor} or ${demoted}
            then null else ${alertState.notifiedAt} end`,
          notifiedSignature: sql`case when ${reopenedAfterFloor} or ${demoted}
            then null else ${alertState.notifiedSignature} end`,
          notifyCount: sql`case when ${reopenedAfterFloor} or ${demoted}
            then 0 else ${alertState.notifyCount} end`,
          // ── AND THE LEASE GOES WITH THEM, WHICH IS THE CONCURRENT HALF ──────────────
          //
          // Clearing the history alone is not enough while two drivers overlap. The settle that
          // follows a delivery is guarded ONLY by `claimed_until = <the lease this pass took>`,
          // so an incident sender still in flight when the condition demotes will match that
          // guard afterwards and write its OLD INCIDENT SIGNATURE back onto the row that is now
          // a signal — restoring exactly the suppression the lines above just removed, with no
          // pass having done anything wrong. Dropping the lease makes that settle match nothing,
          // which is the outcome it should have: it is confirming a page for a condition that
          // has since stopped being one.
          claimedUntil: sql`case when ${alertState.resolvedAt} is not null
              or (${alertState.cls} = 'incident' and ${incoming("cls")} = 'signal')
            then null else ${alertState.claimedUntil} end`,
        },
        // The observation fence: a stale pass may not overwrite a newer one. Two drivers overlap,
        // and their evaluations can land out of order. Unconditionally, that reorders the world
        // in both directions, each a real page: a stale signal landing after a promotion demotes
        // the row and clears the notification state and lease of a live incident — the promotion
        // just paged is un-paged and treated as first-seen; a stale incident landing after a
        // demotion resurrects a cleared condition and pages a human. `last_seen_at` is this
        // pass's own `now`, exactly the observation's age. The fence keeps the newest observation
        // and makes an older one a no-op — also why the claim re-reads `cls` under its lock
        // rather than trusting what it evaluated.
        setWhere: notWrittenByANewerPass(now),
      });
  }

  // Claim the notifications this pass may send: one short transaction per firing alert — `SELECT
  // … FOR UPDATE`, the due decision, one UPDATE, zero I/O. An active lease refuses every arm —
  // another driver's page is in flight. Three arms make an alert due, judged from the last
  // CONFIRM: never notified; the tier's interval passed; or it ESCALATES past the firing's peak
  // and the confirm is at least `claimTtlMs` old (the stale-evaluation floor; a row with no peak
  // escalates nothing, so a deploy pages no standing alert). The peak persists only on a confirm
  // — written at claim time it was the crash hole: a pass dying mid-delivery suppressed the retry
  // for the tier interval. Only incidents are claimed: a signal never takes a lease, never stamps
  // `notify_count` — those fields record "a human was told", and writing them would make a later
  // promotion read as already delivered.
  const leaseUntil = new Date(now.getTime() + claimTtlMs);
  const hourlyPages = opts.criticalHourlyPages ?? DEFAULT_CRITICAL_HOURLY_PAGES;

  // ── THE MAIL POLICY, a channel layer over the claim (`alert-mail-policy.ts`) ───────────
  //
  // Asked only where a `channel: "mail"` sink exists. A PAGE kind's window is a policy row: born
  // resolved, so no reader of open alerts sees it. Inside the key's claim transaction the policy
  // row is locked FIRST, then the key (both drivers, same order). A due key whose window holds
  // an accepted mail is HELD: pushed to every pager, mailed nobody, and confirmed only by a
  // pager's accept; with no pager asked it is released and due again next pass.
  const mailSinks = sinks.filter((s) => s.channel === "mail");
  const policyKeys = new Set<string>();
  // What this pass may claim: what fires, and the unpaged incidents it could not evaluate.
  const claimable = [...firing, ...carried];
  if (mailSinks.length > 0) {
    for (const a of claimable) {
      if (probeKeys.has(a.key)) continue;
      if (alertClass(a) === "incident" && mailVerdictOf(a) === "page") policyKeys.add(policyKeyOf(a));
    }
    if (mailSinks.some((s) => typeof s.notifyDigest === "function")) policyKeys.add(DIGEST_POLICY_KEY);
  }
  if (policyKeys.size > 0) await ensurePolicyRows(db, [...policyKeys]);
  /** Policy rows this pass leased, with the severity rank its confirm records. */
  const wonPolicy = new Map<string, number>();

  /** Due keys whose window is another pass's in-flight mail: left unclaimed this pass. */
  const waiting: Array<{ alertKey: string; kind: string; retryAt: string | null }> = [];
  /** Each claimed alert with the peak its confirm will record and what its mail does. */
  const claimed: Array<{ alert: Alert; mailOnly: boolean; peak: string; mail: "page" | "hold" | "none"; retryAt: Date | null }> = [];
  for (const alert of claimable) {
    if (alertClass(alert) !== "incident") continue;
    // The stale-evaluation floor for the escalation arm — see the header bullet.
    const changeBefore = new Date(now.getTime() - claimTtlMs);
    const probing = probeKeys.has(alert.key);
    const verdict: MailVerdict | null = mailSinks.length > 0 ? mailVerdictOf(alert) : null;
    const eligible = !delay || (alert.severity === "critical" && firingKeys.has(alert.key)
      && !scope.drainMuted?.has(alert.key));
    const pkey = verdict === "page" && eligible && (!probing || delay > 0) ? policyKeyOf(alert) : null;
    type Won = { mailOnly: boolean; peak: string; mail: "page" | "hold" | "none"; retryAt: Date | null };
    /** Due, but the window is another pass's in-flight mail: not claimed, asked again next pass. */
    let waitingUntil: Date | null = null;
    const won = await db.transaction(async (tx): Promise<Won | null> => {
      const [policy] = pkey ? await selectMailPolicyRow(tx, pkey).limit(1).for("update") : [];
      const [cur] = await selectOpenAlerts(tx, {
        openedAt: alertState.openedAt,
        notifiedAt: alertState.notifiedAt,
        notifiedSignature: alertState.notifiedSignature,
        claimedUntil: alertState.claimedUntil,
        // THE PERSISTED CLASS, read under the lock — see the check below.
        cls: alertState.cls,
        lastSeenAt: alertState.lastSeenAt,
        // A critical's interval depends on how many pages this occurrence already sent.
        notifyCount: alertState.notifyCount,
      }, eq(alertState.alertKey, alert.key))
        .limit(1)
        .for("update");
      if (!cur) return null; // resolved underneath this pass — nothing to page
      // ── THE CLASS IS RE-READ UNDER THE LOCK, NOT TAKEN FROM THIS PASS'S MEMORY ────────
      //
      // The loop above skips signals using `alertClass(alert)` — this pass's OWN evaluation,
      // computed before the lock was taken. With two drivers overlapping that is a stale read:
      // pass A evaluates an incident, pass B demotes the same key to a signal and clears its
      // notification state (which a demotion must do, or a later promotion is suppressed), and
      // A then enters this transaction, sees `notified_at = null`, and pages for a condition
      // that has since stopped being one. The row is the authority precisely because it is the
      // thing both passes serialise on; the in-memory class is only a hint about what to try.
      if (cur.cls === "signal") return null;
      // ── AND THE ROW'S STAMP, WHICH THIS TRANSACTION ALREADY HAD IN HAND ───────────────
      //
      // `lastSeenAt` was selected under the lock and then ignored. An older pass can lose its
      // observation upsert to a newer one — correctly, that fence works — and still arrive here
      // first, claiming the row and delivering ITS text: the older count, the older detail. The
      // newer pass then finds the lease held and stays quiet, so the operator gets exactly one
      // page and it is the stale one. The row's stamp is the authority here for the same reason
      // the class is.
      const stamped = cur.lastSeenAt
        ? new Date(cur.lastSeenAt as unknown as string).getTime()
        : null;
      if (stamped !== null && stamped > now.getTime()) return null;
      const heldUntil = cur.claimedUntil ? new Date(cur.claimedUntil as unknown as string) : null;
      if (heldUntil !== null && heldUntil.getTime() > now.getTime()) return null; // in flight
      const notifiedAt = cur.notifiedAt ? new Date(cur.notifiedAt as unknown as string) : null;
      // First page plus two hourly reminders, then daily; a worsening pages at once, a fall never.
      const hourly = alert.severity === "critical" && Number(cur.notifyCount ?? 0) < hourlyPages;
      const dueBefore = new Date(now.getTime() - (hourly ? repeatMs : renotifyUnchangedMs));
      const due =
        notifiedAt === null ||
        notifiedAt.getTime() <= dueBefore.getTime() ||
        (escalates(cur.notifiedSignature, alert) && notifiedAt.getTime() <= changeBefore.getTime());
      const confirmAt = new Date(cur.openedAt.getTime() + delay);
      const confirmed = !delay || (eligible && confirmAt <= now);
      // Push can already have succeeded. The mail window still comes due independently.
      if (!due && !(delay && confirmed && pkey)) return null;
      // The mail verdict, under the policy row's lock: a page when no other lease is live and
      // the window is empty or expired, or the severity rose past what it mailed.
      let mail: Won["mail"] = verdict === "page" ? (probing && !delay ? "page" : "hold") : "none";
      let retryAt: Date | null = null;
      if (!confirmed) {
        retryAt = eligible ? confirmAt : null;
      } else if (pkey !== null && (wonPolicy.has(pkey) || !policy)) {
        mail = "page";
        wonPolicy.set(pkey, Math.max(wonPolicy.get(pkey) ?? 0, severityRankOf(alert.severity)));
      } else if (pkey !== null && policy) {
        const lease = policy.claimedUntil ? new Date(policy.claimedUntil as unknown as string) : null;
        // A stamp past the skew tolerance states no mail: only a wrong clock writes one, and
        // honoured it would hold a first page for as long as the clock was wrong.
        const stamped = policy.notifiedAt ? new Date(policy.notifiedAt as unknown as string) : null;
        const last = stamped !== null && stamped.getTime() <= now.getTime() + MAIL_CLOCK_SKEW_MS ? stamped : null;
        const cooldown = mailCooldownMs(alert.kind);
        const rank = severityRankOf(alert.severity);
        const leased = lease !== null && lease.getTime() > now.getTime();
        const expired = last === null || last.getTime() <= now.getTime() - cooldown;
        const rose = rank > storedRankOf(policy.notifiedSignature);
        if (!leased && (expired || rose)) {
          mail = "page";
          await claimPolicyRow(tx, pkey, leaseUntil, now);
          wonPolicy.set(pkey, expired ? rank : Math.max(rank, storedRankOf(policy.notifiedSignature)));
        } else if (expired || rose) {
          // Held ONLY by another pass's in-flight mail: no claim, so if that mail fails this key
          // is due again at the lease's end rather than after its whole repeat interval.
          if (delay && due) retryAt = lease;
          else {
            waitingUntil = lease;
            return null;
          }
        } else {
          retryAt = new Date(last!.getTime() + cooldown);
        }
      }
      if (!due && mail !== "page") return null;
      // THE LEASE AND NOTHING ELSE — see the peak bullet above: a claim that wrote the peak
      // would suppress a crashed escalation page for the whole tier interval. `notified_at` and
      // `notified_signature` move only on the guarded confirm.
      await tx
        .update(alertState)
        .set({ claimedUntil: leaseUntil })
        .where(and(
          eq(alertState.alertKey, alert.key),
          notWrittenByANewerPass(now),
        ));
      return { mailOnly: !due, peak: raisedPeak(cur.notifiedSignature, alert), mail, retryAt };
    });
    if (won !== null) claimed.push({ alert, ...won });
    if (won !== null && probing) opts.deliveryStreak!.probedAt = now.toISOString();
    else if (waitingUntil !== null) {
      waiting.push({ alertKey: alert.key, kind: alert.kind, retryAt: (waitingUntil as Date).toISOString() });
    }
  }
  const mailHeld = [...claimed.filter((c) => c.mail === "hold").map((c) => ({
    alertKey: c.alert.key, kind: c.alert.kind, retryAt: c.retryAt?.toISOString() ?? null,
  })), ...waiting];
  /** What each sink is handed: a pager everything claimed, a mail sink its pages only. */
  const listFor = new Map<AlertSink, Alert[]>(sinks.map((s) => [s, s.channel === "mail"
    ? claimed.filter((c) => c.mail === "page").map((c) => c.alert)
    : claimed.filter((c) => !c.mailOnly).map((c) => c.alert)]));
  const attempted = sinks.filter((s) => (listFor.get(s) ?? []).length > 0);
  const toNotify = claimed.map((c) => c.alert)
    .filter((a) => attempted.some((s) => listFor.get(s)!.includes(a)));

  // Resolve what is no longer true — MARK, not delete: an INSERT cannot be fenced against a row
  // that is not there, so an older pass paused before its observation write recreated and paged
  // an incident a newer pass had just resolved. Each open row closes by its kind's arms
  // ({@link ALERT_KIND_ARMS}): CLEARED when this pass evaluated the key and it did not fire, or
  // UNCONFIRMED when no evaluation has confirmed it for the kind's horizon — a row the other arm
  // opened and nothing evaluates any more closes by the clock, never by hand. An unconfirmed close
  // owes no resolution notice (`notify_count` 0): nobody saw the condition clear.
  const closes: Array<{ key: string; how: "cleared" | "unconfirmed"; before: Date }> = [];
  for (const r of existing) {
    if (firingKeys.has(r.alertKey) || scope.stoppingWorkerDegradations?.has(r.alertKey)) continue;
    const arms = alertKindArms(r.kind);
    const before = new Date(now.getTime() - arms.unconfirmedAfterMs(t));
    if (arms.evaluated(r.alertKey, scope)) closes.push({ key: r.alertKey, how: "cleared", before });
    else if (new Date(r.lastSeenAt as unknown as string).getTime() <= before.getTime()) {
      closes.push({ key: r.alertKey, how: "unconfirmed", before });
    }
  }
  // `resolved` and `closedUnconfirmed` are built from the rows the database actually marked:
  // every write is fenced, and a pass may only report what happened, never what it asked for.
  const resolved: string[] = [];
  const closedUnconfirmed: string[] = [];
  for (const { key, how, before } of closes) {
    // A tombstone keeps the key, the stamps and the notification record, and blanks every column
    // that can carry an id (`fix_href = "/accounts/<uuid>"`): the erasure ruling rested on rows
    // leaving when their condition stopped. The fence needs the key, `last_seen_at` and
    // `resolved_at`; a re-open inside the flap floor continues the occurrence from the rest.
    await db.update(alertState)
      .set({
        resolvedAt: now,
        claimedUntil: null,
        fixHref: null,
        detail: null,
        title: null,
        affectedAccounts: null,
        ...(how === "unconfirmed" ? { notifyCount: 0 } : {}),
      })
      .where(and(
        eq(alertState.alertKey, key),
        notWrittenByANewerPass(now),
        // An unconfirmed close re-asks the confirmation under the write: a pass that confirmed the
        // row since this one read it has made it confirmed, and the close must match nothing.
        ...(how === "unconfirmed"
          ? [sql`${alertState.lastSeenAt} <= ${before.toISOString()}::timestamptz`]
          : []),
      ))
      .returning({ alertKey: alertState.alertKey })
      .then((rows) => {
        if (rows.length > 0) (how === "cleared" ? resolved : closedUnconfirmed).push(key);
      });
  }

  const resolutions = await tellResolutions(db, sinks, {
    source: opts.source ?? "api", environment: opts.environment ?? "production", now,
  }, floorAt, leaseUntil);
  const resolutionsTold = resolutions.told;
  const streak = opts.deliveryStreak;
  /**
   * What the pass stamps: every arm that took or refused ANY delivery (page, digest, resolution),
   * so a recovered pager clears its recorded streak on its next delivery of any kind. The streak
   * moves only when this pass asked EVERY usable arm and each one refused (`refusedAll`): a pass
   * that asked some of them (a resolution notice only a pager arm takes, a re-page the mail window
   * held from the mail arm, an incident whose mail verdict is the digest, a digest only the mail
   * arm gets) says nothing about the arms it did not ask, and counted it paged a driver whose mail
   * delivers as one reaching nobody. Only arms it can deliver through are counted: a driver left
   * with none (none set, or none that could be built) stamps zero, which records its streak as 0
   * and reads "none" to the other driver, so a refusal streak never outlives the arms it counted.
   */
  const stampOf = (took: Iterable<string>, refusedBy: Iterable<string>) => {
    const ok = new Set([...took, ...resolutions.accepted]);
    const bad = new Set([...refusedBy, ...resolutions.refused]);
    const refusedAll = usable.length > 0 && ok.size === 0 && usable.every((s) => bad.has(s.name));
    return { delivered: ok.size, failedSinks: bad.size, refusedAll, sinksConfigured: usable.length };
  };
  // The daily digest goes after this pass's pages, so a page is never second in the inbox. Its
  // attempt moves the sink streaks like a page's does.
  const digestNow = async () => {
    const sent = await sendDigest(db, mailSinks, {
      source: opts.source ?? "api", environment: opts.environment ?? "production", now,
    }, leaseUntil);
    if (sent.outcomes.length === 0) return { ...sent, escalate: null, sinkDegraded: [] as SinkDegradation[] };
    const errs = sent.outcomes.filter((o) => !o.ok && o.error).map((o) => `${o.sink}: ${o.error}`);
    const acct = accountDelivery(streak, sinks, sent.outcomes,
      sent.outcomes.filter((o) => o.ok).map((o) => o.sink), sent.outcomes.filter((o) => !o.ok).map((o) => o.sink),
      errs, now, opts);
    return { ...sent, ...acct };
  };

  if (claimed.length === 0) {
    const { digest, outcomes: digestOutcomes, escalate: digestEscalate, sinkDegraded: digestDegraded } =
      await digestNow();
    // THE QUIET PASS IS THE ONE THAT MOST HAS TO BE RECORDED. A driver whose deployment is
    // healthy delivers nothing for weeks, and if only delivering passes wrote a row then a
    // healthy driver and a dead one would leave identical evidence — which is the entire failure
    // `alert_pass_runs` exists to close, reproduced inside the write that closes it.
    await recordAlertPass(db, {
      driver: opts.driver,
      now,
      firing: firing.length,
      ...stampOf(digestOutcomes.filter((o) => o.ok).map((o) => o.sink), digestOutcomes.filter((o) => !o.ok).map((o) => o.sink)),
    });
    // Nothing was ATTEMPTED, so the streak is neither advanced nor cleared. A quiet hour is
    // not evidence that the pager works — that was the whole shape of the bug this reports.
    return {
      now: now.toISOString(), firing, notified: [], resolved, closedUnconfirmed, resolutionsTold,
      mailHeld, digest,
      delivered: [], failedSinks: [], sinkErrors: [], undeliverable: false,
      sinkFailureStreak: streak?.consecutiveFailures ?? 0, escalate: digestEscalate,
      sinkOutcomes: digestOutcomes, sinkDegraded: digestDegraded,
      // Published on a pass that attempted nothing, and that is the point: standing health is
      // what the last ATTEMPT established, and a quiet pass neither confirms nor disturbs it.
      sinkHealth: sinkHealthOf(sinks, streak),
      unread: unreadListOf(scope),
      planeOps: scope.planeOps ?? "off",
      planeOpsFault: scope.planeOpsFault ?? null,
    };
  }

  const ctx: AlertNotifyContext = {
    source: opts.source ?? "api",
    environment: opts.environment ?? "production",
    now,
  };
  const { delivered, failed, errors, outcomes } = await deliver(attempted, (s) => listFor.get(s)!, ctx);
  /** `outcomes` is in `attempted` order, one per sink. */
  const accepted = new Set(attempted.filter((_, i) => outcomes[i]?.ok === true));

  // ── the streak, and the ONE escalation it is allowed ──────────────────────────────────
  //
  // A pass with no sink configured does NOT count here. That state already reports itself on
  // every single pass through `undeliverable`, which is louder than this is; folding the two
  // together would mean the no-sink alarm goes quiet after its first escalation. They are
  // deliberately disjoint alarms for two different faults: nothing configured, and
  // everything configured and refusing.
  // A pass whose every claim was HELD from the only sink attempted nothing: no streak moves.
  const { escalate, sinkDegraded } = attempted.length > 0
    ? accountDelivery(streak, sinks, outcomes, delivered, failed, errors, now, opts)
    : { escalate: null, sinkDegraded: [] };

  // Settle every claim: CONFIRM if something accepted, otherwise RELEASE. Guarded by
  // `claimed_until = <this pass's lease>` so a pass settles only its own claim — a row resolved
  // under this pass (the mark clears `claimed_until`) or claimed by another driver after expiry
  // matches nothing, and doing nothing is right. Releasing keeps a misconfigured webhook
  // self-correcting rather than a silent hole; `notify_count` moves only on a confirm, so it
  // counts pages a sink actually accepted. A CONFIRM lands `notified_at` and the raised peak
  // together — the row then says "this bad, told at this time". A RELEASE clears the lease
  // and nothing else: the claim wrote nothing else, so the row is byte-identical to before and
  // the retry re-fires by construction — the exact state an expired lease (a crashed pass)
  // leaves, which makes the crash path and the failed-delivery path one case.
  for (const { alert, peak, mailOnly } of claimed) {
    // CONFIRM only when a sink that was handed this alert accepted it. A mail the policy held,
    // with no pager asked, is RELEASED: confirmed, it read as told with nothing sent, and the row
    // was not due again for the other driver's pager. Released, it is due next pass and mails
    // when the window opens.
    const asked = attempted.filter((s) => listFor.get(s)!.includes(alert));
    const confirmed = asked.some((s) => accepted.has(s));
    const settle = confirmed && !mailOnly
      ? {
        notifiedAt: now,
        notifiedSignature: peak,
        notifyCount: sql`${alertState.notifyCount} + 1`,
        claimedUntil: null,
      }
      : { claimedUntil: null };
    await db
      .update(alertState)
      .set(settle)
      // The one writer NOT fenced on the stamp, and why. The stamp fence protects observations —
      // what the world looks like — from being written backwards. This write records what THIS
      // PASS DID: it delivered, at a signature, and the row must remember that. Its correct fence
      // is the LEASE — "am I still the pass that owns this delivery" — strictly narrower. Fencing
      // on the stamp as well was tried and reverted, because it is wrong in the ordinary case:
      // delivery takes seconds, the other arm observes the same live condition and advances
      // `last_seen_at` — correctly — and the settle would be refused, `notified_at` staying null,
      // the next pass paging a human about a condition just paged. `alert-state-writers.test.ts`
      // names this site and this reason, so the census stays honest about four writers and three
      // stamp fences.
      .where(and(eq(alertState.alertKey, alert.key), eq(alertState.claimedUntil, leaseUntil)));
  }
  // The policy rows move only on a mail sink's ACCEPT; a refusal or a rate limit releases them.
  const mailAccepted = attempted.some((s) => s.channel === "mail" && accepted.has(s));
  for (const [key, rank] of wonPolicy) {
    await settlePolicyRow(db, key, leaseUntil, mailAccepted ? { now, signature: `peak|${rank}` } : null);
  }
  const digestRun = await digestNow();
  const digest = digestRun.digest;

  await recordAlertPass(db, {
    driver: opts.driver,
    now,
    firing: firing.length,
    ...stampOf(
      [...delivered, ...digestRun.outcomes.filter((o) => o.ok).map((o) => o.sink)],
      [...failed, ...digestRun.outcomes.filter((o) => !o.ok).map((o) => o.sink)],
    ),
  });

  return {
    now: now.toISOString(),
    firing,
    notified: toNotify,
    resolved,
    closedUnconfirmed,
    resolutionsTold,
    mailHeld,
    digest,
    delivered,
    failedSinks: failed,
    sinkErrors: errors,
    undeliverable: sinks.length === 0,
    sinkFailureStreak: streak?.consecutiveFailures ?? 0,
    escalate: escalate ?? digestRun.escalate,
    sinkOutcomes: [...outcomes, ...digestRun.outcomes],
    sinkDegraded: [...sinkDegraded, ...digestRun.sinkDegraded],
    sinkHealth: sinkHealthOf(sinks, streak),
    unread: unreadListOf(scope),
    planeOps: scope.planeOps ?? "off",
    planeOpsFault: scope.planeOpsFault ?? null,
  };
}

/** What one pass records about itself. See {@link recordAlertPass}. */
interface AlertPassRecord {
  driver: AlertDriver | undefined;
  now: Date;
  firing: number;
  /** Arms that accepted any delivery this pass: a page, the digest or a resolution notice. */
  delivered: number;
  /** Arms that refused one. */
  failedSinks: number;
  /**
   * This pass asked EVERY arm it can deliver through and each one refused: the one pass that adds
   * to the streak. A pass that asked only some of them leaves it; see `stampOf` in {@link runAlertPass}.
   */
  refusedAll: boolean;
  /**
   * How many sinks this arm can deliver through (an arm whose build threw is not counted). ZERO is
   * the finding — it cannot page anybody — and records the streak as 0.
   */
  sinksConfigured: number;
}

/**
 * Stamp this driver's pass on `alert_pass_runs` — the write `alert_driver_dark` reads — and the
 * day's gap row on `alert_driver_gaps`.
 * Best-effort, and the direction is deliberate: this never throws — a pass that died because its
 * own bookkeeping failed would be the observability code causing the outage it exists to report.
 * The residual, named: a driver whose row-write keeps failing while its passes succeed is
 * eventually reported dark by the other arm — a false page, the acceptable direction. A caller
 * with no `driver` writes nothing: a runbook `curl` recording itself as the API driver would hold
 * that driver's watch open while nothing was scheduled.
 */
export async function recordAlertPass(db: Tx, rec: AlertPassRecord): Promise<void> {
  if (!rec.driver) return;
  const at = sql`${rec.now.toISOString()}::timestamptz`;
  const refusedAll = rec.refusedAll ? 1 : 0;
  try {
    // ONE STATEMENT: the run stamp and the day's gap row (cloud 0048) land together or not at all.
    // `prev` locks the run row first, so a pass that waited behind another measures its gap from
    // that pass's stamp, not from the one its snapshot saw. The run upsert keeps its fence (an
    // older pass writes nothing: nothing serialises two passes of one driver, and a rewound row
    // reverts the streak), and the gap row follows the run row only when the fence admitted it.
    // A missing gap table or grant fails the stamp too, so the other arm reports this one dark.
    await db.execute(sql`
      with prev as materialized (
        select ${alertPassRuns.ranAt} as ran_at from ${alertPassRuns}
         where ${alertPassRuns.driver} = ${rec.driver}::text for update
      ), run as (
        insert into alert_pass_runs as r
          (driver, ran_at, firing, delivered, failed_sinks, sink_failure_streak, sinks_configured)
        select ${rec.driver}::text, ${at}, ${rec.firing}::int, ${rec.delivered}::int,
               ${rec.failedSinks}::int,
               case when ${rec.sinksConfigured}::int = 0 or ${rec.delivered}::int > 0 then 0
                    when ${refusedAll}::int = 1 then 1 else 0 end,
               ${rec.sinksConfigured}::int
          from (select 1) one left join prev on true
        on conflict (driver) do update set
          ran_at = excluded.ran_at, firing = excluded.firing, delivered = excluded.delivered,
          failed_sinks = excluded.failed_sinks,
          -- Counted here, not in a warm instance's memory: a delivery clears it, a pass that asked
          -- every usable arm and was refused by each adds one, any other pass leaves it, and a
          -- driver with no usable arm records 0 (a refusal never outlives the arms it counted).
          sink_failure_streak = case when excluded.sinks_configured = 0 or excluded.delivered > 0 then 0
            when ${refusedAll}::int = 1 then r.sink_failure_streak + 1
            else r.sink_failure_streak end,
          sinks_configured = excluded.sinks_configured
          where r.ran_at <= excluded.ran_at
        returning r.ran_at
      ), gap as (
        select run.ran_at,
               (select p.ran_at from prev p) as prev_at
          from run
      )
      insert into alert_driver_gaps as g (driver, day, passes, max_gap_s, max_gap_at)
      select ${rec.driver}::text, (gap.ran_at at time zone 'UTC')::date, 1,
             coalesce(round(extract(epoch from (gap.ran_at - gap.prev_at)))::int, 0),
             case when gap.prev_at is null then null else gap.ran_at end
        from gap
      on conflict (driver, day) do update set
        passes = g.passes + 1,
        max_gap_s = greatest(g.max_gap_s, excluded.max_gap_s),
        max_gap_at = case when excluded.max_gap_s > g.max_gap_s
          then excluded.max_gap_at else g.max_gap_at end`);
  } catch { /* see the header: the pass must outlive its own bookkeeping */ }
}

/** `alert_driver_gaps` keeps this many days (cloud 0048); the worker prunes after its pass. */
export const ALERT_DRIVER_GAP_RETENTION_DAYS = 100;

/** Delete gap rows older than the retention; returns how many went. */
export async function pruneAlertDriverGaps(
  db: Tx, now: Date, retentionDays: number = ALERT_DRIVER_GAP_RETENTION_DAYS,
): Promise<number> {
  const cut = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const res = await db
    .delete(alertDriverGaps)
    .where(sql`${alertDriverGaps.day} < (${cut.toISOString()}::timestamptz at time zone 'UTC')::date`);
  return Number((res as unknown as { count?: number; affectedRows?: number }).count
    ?? (res as unknown as { affectedRows?: number }).affectedRows ?? 0);
}

/** One driver's last recorded pass — what the Reliability panel renders for both arms. */
export interface AlertDriverStatus {
  driver: AlertDriver;
  /** null ⇒ this arm has NEVER recorded a pass, which is not the same as "it is fine". */
  ranAt: Date | null;
  firing: number;
  delivered: number;
  failedSinks: number;
  /**
   * Consecutive recorded passes of this arm that asked every sink it can deliver through and were
   * refused by each, counted by `recordAlertPass` in the database (any delivery clears it, a page,
   * the digest or a resolution notice; a quiet pass or one that asked only some arms leaves it; a
   * pass with no usable sink records 0),
   * so a serverless arm's streak survives its cold instances. `alert_driver_undeliverable` reads it.
   */
  sinkFailureStreak: number;
  /**
   * How many sinks this arm could deliver through on its last pass (an arm whose build threw is
   * not counted). ZERO means it CANNOT PAGE ANYBODY, and no
   * other field on this row can say so: an arm that never attempts a delivery never fails one,
   * so `sinkFailureStreak` sits at zero and reads exactly like a healthy arm.
   */
  /**
   * How many sinks the driver's last pass saw configured — NULL when it has never run.
   *
   * Zero and unknown are different diagnoses and were rendered as one. A driver with no
   * `alert_pass_runs` row had this fabricated to 0, so the panel said "no sinks" — a
   * misconfiguration you would go and fix — about an arm whose scheduler had simply never fired,
   * which is a dead cron and a different repair entirely. Zero is now reserved for a pass that
   * ran and counted none.
   */
  sinksConfigured: number | null;
  /**
   * The longest this arm went without a recorded pass over the last 30 days, in seconds: the
   * largest gap a pass ended (`alert_driver_gaps`) or the live one since its last pass, whichever
   * is longer. NULL when it cannot be said — the arm never ran, or the history was unreadable —
   * never 0, which would read as an arm that was never dark.
   */
  longestGap30dS: number | null;
}

/** The window {@link AlertDriverStatus.longestGap30dS} measures. */
export const ALERT_DRIVER_GAP_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Both drivers' standing status, ALWAYS two rows.
 *
 * Driven off the closed driver set rather than off what the table happens to hold, on
 * `sinkHealthOf`'s argument next door: an arm that has never recorded a pass must be PRESENT and
 * say "never", not be absent. "Not in the list" and "in the list, never run" read identically to
 * a person and mean opposite things, and the second is the state a newly-armed second driver is
 * in for its first quiet hour — and the state a driver that was configured and never once fired
 * stays in for ever.
 */
export async function alertDriverStatuses(db: Tx, now: Date = new Date()): Promise<AlertDriverStatus[]> {
  const history = await longestRecordedGaps(db, now);
  const rows = await db
    .select({
      driver: alertPassRuns.driver,
      ranAt: alertPassRuns.ranAt,
      firing: alertPassRuns.firing,
      delivered: alertPassRuns.delivered,
      failedSinks: alertPassRuns.failedSinks,
      sinksConfigured: alertPassRuns.sinksConfigured,
      sinkFailureStreak: alertPassRuns.sinkFailureStreak,
    })
    .from(alertPassRuns);
  const byDriver = new Map(rows.map((r) => [r.driver, r]));
  const drivers: readonly AlertDriver[] = ["worker", "api"];
  return drivers.map((driver) => {
    const r = byDriver.get(driver);
    return {
      driver,
      ranAt: r ? new Date(r.ranAt as unknown as string) : null,
      firing: Number(r?.firing ?? 0),
      delivered: Number(r?.delivered ?? 0),
      failedSinks: Number(r?.failedSinks ?? 0),
      sinkFailureStreak: Number(r?.sinkFailureStreak ?? 0),
      // NULL, not zero, when the driver has never written a row: see the field's own note.
      sinksConfigured: r ? Number(r.sinksConfigured ?? 0) : null,
      longestGap30dS: longestGapOf(r ? new Date(r.ranAt as unknown as string) : null, history, driver, now),
    };
  });
}

/** The largest gap each driver's passes ended inside the window, or null when unreadable. */
async function longestRecordedGaps(db: Tx, now: Date): Promise<Map<string, number> | null> {
  const since = new Date(now.getTime() - ALERT_DRIVER_GAP_WINDOW_MS);
  try {
    const rows = await db
      .select({ driver: alertDriverGaps.driver, gap: sql<number>`max(${alertDriverGaps.maxGapS})` })
      .from(alertDriverGaps)
      .where(sql`${alertDriverGaps.maxGapAt} >= ${since.toISOString()}::timestamptz`)
      .groupBy(alertDriverGaps.driver);
    return new Map(rows.map((r) => [r.driver, Number(r.gap ?? 0)]));
  } catch {
    // A host ahead of 0048, or a staff role not yet re-hardened: unknown, never "no gap".
    return null;
  }
}

function longestGapOf(
  ranAt: Date | null, history: Map<string, number> | null, driver: AlertDriver, now: Date,
): number | null {
  if (history === null || ranAt === null) return null;
  const live = Math.max(0, Math.round((now.getTime() - ranAt.getTime()) / 1000));
  return Math.max(live, history.get(driver) ?? 0);
}

/* ════════════════════════════════════════════════════════════════════════════════════════
   The heartbeat — written by the leader, read by everyone
   ════════════════════════════════════════════════════════════════════════════════════════ */

export interface HeartbeatInput {
  shardIndex: number;
  instanceId: string;
  shards: number;
  mailboxes: number;
  expected: number;
  accounts: number;
  quarantined: number;
  awaitingSignIn?: number;
  degraded: boolean;
  /**
   * When this process's classifier circuit FIRST opened in its current unbroken run of trips, or
   * null while it is closed. The worker computes it from its own in-process breaker; it is the
   * only route by which `ai_provider_down` can see that mail is being filed rules-only.
   */
  aiCircuitOpenSince: Date | null;
  /**
   * When the beating process last saw the AI provider ANSWER — null/absent if it never has. The
   * field that makes `aiCircuitOpenSince: null` readable: that null is two states in one value —
   * the provider is fine, or this process has not asked yet — and a worker that just replaced
   * another mid-outage is always in the second. Without it the writer had to guess, and the guess
   * (trusting a null from the instance the row already named) cleared an outage nobody observed
   * to end. Optional; absent means no evidence — the safe direction: a caller that knows nothing
   * leaves an inherited outage standing.
   */
  aiProviderOkAt?: Date | null;
  lastCycleAt: Date | null;
  startedAt: Date;
}

/**
 * Stamp this leader's pulse — the CLAIMING write: it UPSERTS, overwrites `instance_id` and asserts
 * `leader = true`, whoever the row named before. The row IS "the leader of shard N" and the write
 * fence reads it, so a claim is written ONCE per takeover and only by the process that holds shard
 * N's advisory lock: the always-on worker claims through {@link claimHeartbeat}, which asks the
 * database for that lock in the same transaction, and the cron backstop calls this directly, right
 * after it took the lock. Everything after the claim is a {@link refreshHeartbeat}: a beat that
 * could claim let a leader whose lock was gone take the row back from its lawful successor.
 * Best-effort: a missed beat is at worst a false alarm; a cycle aborted over bookkeeping is a real
 * outage caused by observability code.
 */
export async function writeHeartbeat(db: Tx, input: HeartbeatInput, now: Date = new Date()): Promise<void> {
  await db
    .insert(workerHeartbeats)
    .values({
      shardIndex: input.shardIndex,
      instanceId: input.instanceId,
      leader: true,
      shards: input.shards,
      mailboxes: input.mailboxes,
      expected: input.expected,
      accounts: input.accounts,
      quarantined: input.quarantined,
      awaitingSignIn: input.awaitingSignIn ?? 0,
      degraded: input.degraded,
      // A row that did not exist has no earlier stamp to preserve, so the INSERT branch is the
      // simple half. The `onConflictDoUpdate` below carries the case that matters.
      degradedSince: input.degraded ? now : null,
      aiCircuitOpenSince: input.aiCircuitOpenSince,
      lastCycleAt: input.lastCycleAt,
      startedAt: input.startedAt,
      beatAt: now,
    })
    .onConflictDoUpdate({
      target: workerHeartbeats.shardIndex,
      set: {
        instanceId: input.instanceId,
        leader: true,
        shards: input.shards,
        mailboxes: input.mailboxes,
        expected: input.expected,
        accounts: input.accounts,
        quarantined: input.quarantined,
        awaitingSignIn: input.awaitingSignIn ?? 0,
        degraded: input.degraded,
        stoppingAt: null,
        // A degraded successor inherits the fault's original age. A healthy claim starts clean.
        // Older workers can still leave a stop marker in degraded_since while degraded is false.
        degradedSince: sql`case
          when ${input.degraded} is not true then null
          when ${workerHeartbeats.degraded} is not true and ${workerHeartbeats.degradedSince} is not null then ${now.toISOString()}::timestamptz
          when ${workerHeartbeats.degradedSince} is null then ${now.toISOString()}::timestamptz
          else ${workerHeartbeats.degradedSince} end`,
        // The circuit's age is a property of the outage, not the process. The rule measures from
        // the first trip of the current run, and this write used to overwrite the stamp with
        // whatever the beating worker held in memory — a replacement worker holds nothing, so a
        // deploy mid-outage restarted the ten-minute clock. Both stamps present: keep the
        // earlier, so a handover keeps the outage's true age. Only the incoming one: take it.
        // Incoming NULL: clear only on evidence this process has had an answer —
        // `aiProviderOkAt`, stamped by the breaker's own close; the first version cleared on a
        // null from the instance the row already named. An intervening success ends the held
        // outage, tested BEFORE the `least()` arm: one beat can carry a new trip and the success
        // that preceded it — `least()` is right only while the outage is continuous.
        aiCircuitOpenSince: sql`case
          when ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz is null and ${input.aiProviderOkAt ? input.aiProviderOkAt.toISOString() : null}::timestamptz is not null
            then null
          when ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz is null
            then ${workerHeartbeats.aiCircuitOpenSince}
          when ${workerHeartbeats.aiCircuitOpenSince} is null
            then ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz
          when ${input.aiProviderOkAt ? input.aiProviderOkAt.toISOString() : null}::timestamptz is not null
           and ${input.aiProviderOkAt ? input.aiProviderOkAt.toISOString() : null}::timestamptz > ${workerHeartbeats.aiCircuitOpenSince}
            then ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz
          else least(${workerHeartbeats.aiCircuitOpenSince}, ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz) end`,
        // The last FINISHED pass is the shard's, not the process's: a leader that has not finished
        // one yet keeps its predecessor's, so "nothing fetched since" stays true across a restart.
        lastCycleAt: sql`coalesce(${input.lastCycleAt ? input.lastCycleAt.toISOString() : null}::timestamptz, ${workerHeartbeats.lastCycleAt})`,
        startedAt: input.startedAt,
        beatAt: now,
      },
    });
}

/**
 * The session a claim rests on: the backend that took the shard's advisory lock, the lock's key, and
 * that session's own mark (the two keys of an advisory lock only it holds). The pid alone is not the
 * session: behind a session pooler a backend is handed to the next client with its pid unchanged.
 */
export interface HeartbeatLock { pid: number; key: bigint; mark: readonly [number, number] }

/**
 * Claim the shard's row for a takeover, IF the database agrees that the session `lock` names holds
 * the shard's advisory lock: one transaction, {@link writeHeartbeat} FIRST, the question after, and
 * the write rolled back on a no. False means the lock is not that session's (it never was, or its
 * session has ended) and nothing was written. The row is whom the write fence lets write, so it may
 * only ever follow the lock; a process's own belief that it leads is not asked.
 *
 * The order is the point. Asked first, a claim that was held between its two statements (a pool
 * session gone silent) wrote on an answer that was no longer true, over the claim of the successor
 * that had taken the lock meanwhile. Written first, the claim holds the row while it asks: a
 * successor's claim waits behind it, so whatever this one's answer is, the successor's lands after.
 * That wait ends with this transaction, which the pool's `idle_in_transaction_session_timeout` bounds.
 *
 * `pg_locks` is read in this database: the lock in the key form of the one-argument
 * `pg_try_advisory_lock(bigint)`, the mark in the two-argument form.
 */
export async function claimHeartbeat(
  db: Tx, input: HeartbeatInput, lock: HeartbeatLock, now: Date = new Date(),
): Promise<boolean> {
  try {
    await db.transaction(async (tx) => {
      await writeHeartbeat(tx, input, now);
      const raw = await tx.execute(sql`
        select count(*) = 2 as held from pg_locks
        where locktype = 'advisory' and granted and pid = ${lock.pid}
          and database = (select oid from pg_database where datname = current_database())
          and ((objsubid = 1 and ((classid::bigint << 32) + objid::bigint) = ${lock.key.toString()}::bigint)
            or (objsubid = 2 and classid::bigint = ${lock.mark[0]} and objid::bigint = ${lock.mark[1]}))`) as unknown;
      const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown })?.rows ?? []) as Array<{ held: boolean }>;
      if (rows[0]?.held !== true) tx.rollback();
    });
    return true;
  } catch (err) {
    if (err instanceof TransactionRollbackError) return false;
    throw err;
  }
}

/** What a refresh may move. Identity (`shards`, `startedAt`) is fixed by the claiming write. */
export type HeartbeatRefresh = Omit<HeartbeatInput, "shards" | "startedAt">;

/**
 * Renew a pulse this instance already owns: every beat after the claim, on the worker's queue and
 * off it (the timer that keeps a leader draining one long first sync from looking dead). The guard
 * is in the statement: `WHERE shard_index = ? AND instance_id = ? AND leader = true`, and there is
 * no INSERT, so a renewal can never claim. It answers whether it matched: FALSE means the row names
 * another holder or was surrendered, which for the caller is a lost lock, never a reason to claim
 * again. `beat_at` and the counters move; `last_cycle_at` advances only on a cycle that actually
 * synced, keeping "alive but syncing nothing" distinct from "dead".
 */
export async function refreshHeartbeat(
  db: Tx, input: HeartbeatRefresh, now: Date = new Date(),
): Promise<boolean> {
  const renewed = await db
    .update(workerHeartbeats)
    .set({
      mailboxes: input.mailboxes,
      expected: input.expected,
      accounts: input.accounts,
      quarantined: input.quarantined,
      awaitingSignIn: input.awaitingSignIn ?? 0,
      // An in-flight pulse may finish after the stop marker. Keep the last observed fault state.
      degraded: sql`case when ${workerHeartbeats.stoppingAt} is not null
        then ${workerHeartbeats.degraded} else ${input.degraded} end`,
      degradedSince: sql`case
        when ${workerHeartbeats.stoppingAt} is not null then ${workerHeartbeats.degradedSince}
        when ${input.degraded} is not true then null
        when ${workerHeartbeats.degraded} is not true or ${workerHeartbeats.degradedSince} is null then ${now.toISOString()}::timestamptz
        else ${workerHeartbeats.degradedSince} end`,
      // The same four cases as the claiming write, and it has to be here too: a leader draining
      // one long first sync refreshes for minutes without reaching that path. Being pinned to one
      // instance is NOT enough to read a null as recovery — the instance a takeover installed is
      // pinned too, and it may never have called the provider. Only `aiProviderOkAt` clears.
      // The same five arms as the claiming write, in the same order and for the same reason: a
      // recorded success ends the outage the row is holding, so it is tested before `least()`.
      aiCircuitOpenSince: sql`case
        when ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz is null and ${input.aiProviderOkAt ? input.aiProviderOkAt.toISOString() : null}::timestamptz is not null
          then null
        when ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz is null
          then ${workerHeartbeats.aiCircuitOpenSince}
        when ${workerHeartbeats.aiCircuitOpenSince} is null
          then ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz
        when ${input.aiProviderOkAt ? input.aiProviderOkAt.toISOString() : null}::timestamptz is not null
         and ${input.aiProviderOkAt ? input.aiProviderOkAt.toISOString() : null}::timestamptz > ${workerHeartbeats.aiCircuitOpenSince}
          then ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz
        else least(${workerHeartbeats.aiCircuitOpenSince}, ${input.aiCircuitOpenSince ? input.aiCircuitOpenSince.toISOString() : null}::timestamptz) end`,
      lastCycleAt: sql`coalesce(${input.lastCycleAt ? input.lastCycleAt.toISOString() : null}::timestamptz, ${workerHeartbeats.lastCycleAt})`,
      beatAt: now,
    })
    .where(and(
      eq(workerHeartbeats.shardIndex, input.shardIndex),
      eq(workerHeartbeats.instanceId, input.instanceId),
      eq(workerHeartbeats.leader, true),
    ))
    .returning({ shardIndex: workerHeartbeats.shardIndex });
  return renewed.length > 0;
}

/** Who is surrendering: the shard, and the instance that must still own it to be allowed to. */
export type HeartbeatSurrender = Pick<HeartbeatInput, "shardIndex" | "instanceId">;

/**
 * Mark this shard as having no leader — called on a clean shutdown and a lost lock. Without it a
 * graceful stop leaves the last beat behind and the shard looks alive for the full
 * `leaderStaleMs` window. Fenced by instance id, for `refreshHeartbeat`'s reason: updating by
 * shard alone let a SURRENDER clobber somebody else's CLAIM — worker A loses its lock and queues
 * the clear behind an in-flight cycle; worker B claims the row; A's late surrender flips B's row,
 * whose guarded pulse then matches nothing — a live worker reported down. `AND instance_id = ?`
 * closes it: after a takeover the outgoing surrender matches no row. `AND leader = true`: a shard
 * already surrendered is not surrendered twice.
 */
export async function clearHeartbeat(
  db: Tx, who: HeartbeatSurrender, now: Date = new Date(),
): Promise<void> {
  await db
    .update(workerHeartbeats)
    .set({ leader: false, beatAt: now })
    .where(and(
      eq(workerHeartbeats.shardIndex, who.shardIndex),
      eq(workerHeartbeats.instanceId, who.instanceId),
      eq(workerHeartbeats.leader, true),
    ));
}

/**
 * Announce a clean stop without ending this takeover's leadership epoch. The worker writes this
 * before draining its current cycle, so the status reader can say "updating" while the write fence
 * still sees `leader = true`. The degradation episode remains on the row for the successor.
 */
export async function markHeartbeatStopping(
  db: Tx, who: HeartbeatSurrender, now: Date = new Date(),
): Promise<boolean> {
  const rows = await db
    .update(workerHeartbeats)
    .set({ stoppingAt: sql`coalesce(${workerHeartbeats.stoppingAt}, ${now.toISOString()}::timestamptz)`, beatAt: now })
    .where(and(
      eq(workerHeartbeats.shardIndex, who.shardIndex),
      eq(workerHeartbeats.instanceId, who.instanceId),
      eq(workerHeartbeats.leader, true),
    ))
    .returning({ shardIndex: workerHeartbeats.shardIndex });
  return rows.length > 0;
}

/* ════════════════════════════════════════════════════════════════════════════════════════
   The two operator queues the admin console renders
   ════════════════════════════════════════════════════════════════════════════════════════ */

/**
 * An `outbound_sends` row stuck in `pending`, identified by its id and age. Deliberately no draft
 * content, no recipient, no minted message id — the same projection the operator console's
 * `StaleSend` type declares. `idempotencyKey` is gone, and that is the point: it is the CLIENT's
 * `Idempotency-Key` header, verbatim — caller-chosen free text; a client that used a draft's
 * subject as its token would put subjects on a staff screen. Postgres requires SELECT privilege
 * on every column a statement references, so keeping it would force the column into the
 * `ohmail_admin` grant and reopen at the role level what the hardening closed at the render
 * level. `id` is 1:1 with the key.
 */
export interface StuckSendRow {
  id: string;
  accountId: string;
  status: string;
  createdAt: Date;
}

export async function listStuckSends(
  db: Tx, olderThan: Date, limit = 50,
): Promise<StuckSendRow[]> {
  const rows = await db
    .select({
      id: outboundSends.id,
      accountId: outboundSends.accountId,
      status: outboundSends.status,
      createdAt: outboundSends.createdAt,
    })
    .from(outboundSends)
    .where(and(eq(outboundSends.status, "pending"), lt(outboundSends.createdAt, olderThan)))
    .orderBy(outboundSends.createdAt)
    .limit(limit);
  return rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt as unknown as string) }));
}

/**
 * Every live `alert_state` row — the console's "what is paging right now" list. Projected
 * explicitly, never `.select()`. The re-projection below already fixed the returned shape, so a
 * whole-row read leaked nothing — it was the drift shape: the SELECT decided what left the
 * database, the mapper decided what left the function, and only the second was reviewed. Add a
 * column that happens to carry a subject line, and it crosses the boundary the moment it exists —
 * no code change, nothing to notice. The staff-blindness rule is structural or it is nothing.
 * `listStuckSends` already did it this way; the pair is the argument.
 */
export async function listOpenAlerts(db: Tx): Promise<Array<{
  alertKey: string; kind: string; severity: string; openedAt: Date;
  lastSeenAt: Date; notifiedAt: Date | null; notifyCount: number; detail: string | null;
  cls: AlertClass; affectedAccounts: number | null; fixHref: string | null;
  /** What the rule said. NULL only for a row written before these columns existed. */
  title: string | null; count: number | null;
}>> {
  const rows = await selectOpenAlerts(db, {
      alertKey: alertState.alertKey,
      kind: alertState.kind,
      severity: alertState.severity,
      openedAt: alertState.openedAt,
      lastSeenAt: alertState.lastSeenAt,
      notifiedAt: alertState.notifiedAt,
      notifyCount: alertState.notifyCount,
      detail: alertState.detail,
      // The three columns the split renders (cloud 0030). Each is on the staff allowlist by
      // name, and this projection is still explicit for the reason the header gives — a column
      // added to `alert_state` must not cross the boundary just by existing.
      cls: alertState.cls,
      affectedAccounts: alertState.affectedAccounts,
      fixHref: alertState.fixHref,
      title: alertState.title,
      count: alertState.count,
    })
    .orderBy(alertState.openedAt);
  return rows.map((r) => ({
    alertKey: r.alertKey,
    kind: r.kind,
    severity: r.severity,
    openedAt: new Date(r.openedAt as unknown as string),
    lastSeenAt: new Date(r.lastSeenAt as unknown as string),
    notifiedAt: r.notifiedAt ? new Date(r.notifiedAt as unknown as string) : null,
    notifyCount: Number(r.notifyCount),
    detail: r.detail,
    // A row written before 0030 has the column's DEFAULT, not NULL, so this coalesce is for a
    // hand-inserted row and for PGlite fixtures rather than for a migration window. It falls to
    // `"incident"` on {@link AlertClass}'s rule: an unclassified row is one that pages.
    cls: r.cls === "signal" ? "signal" : "incident",
    affectedAccounts: r.affectedAccounts === null ? null : Number(r.affectedAccounts),
    fixHref: r.fixHref,
    title: r.title,
    count: r.count === null ? null : Number(r.count),
  }));
}

/** The resolved rows of {@link selectLatestResolvedAlerts}, timestamps normalised for both drivers. */
export async function listLatestResolvedAlerts(db: Tx, window: { from: Date; to: Date }, limit: number): Promise<Array<{
  key: string; kind: string; severity: string; cls: AlertClass; openedAt: Date; resolvedAt: Date;
  lastSeenAt: Date; notifiedAt: Date | null; count: number | null;
}>> {
  const rows = await selectLatestResolvedAlerts(db, window.from, window.to, limit);
  const at = (v: unknown): Date => new Date(v as string);
  return rows.map((r) => ({
    key: r.key, kind: r.kind, severity: r.severity, cls: r.cls === "signal" ? "signal" : "incident",
    openedAt: at(r.openedAt), resolvedAt: at(r.resolvedAt), lastSeenAt: at(r.lastSeenAt),
    notifiedAt: r.notifiedAt ? at(r.notifiedAt) : null, count: r.count === null ? null : Number(r.count),
  }));
}
