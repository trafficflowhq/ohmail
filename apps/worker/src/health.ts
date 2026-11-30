import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import type { AlertSinkHealth, PagerVerdict } from "@trafficflow/db/cloud";
import type { ApiCronTargetHealth } from "./api-cron.js";
import { MIN_SERVING_NOTHING_MAX_MS } from "./config.js";

/**
 * What the worker's health endpoint reports. It answers 200 in the STANDBY state as well as the leader
 * one for the length of a deploy (the platform kills anything else, and a killed hot spare can never
 * take over), bounded by {@link evaluateHealth}'s clock. It must not LIE the other way:
 * `lastCycleAt`/`lagSeconds` advance ONLY on a cycle that synced a mailbox (or had nothing to sync),
 * and `healthy` is FALSE for an instance that has not reached its database, for a leader with mailboxes
 * to serve that served none past the bound (with `expected`/`mailboxes`/`quarantined`/
 * `awaitingCredentials`/`truncated` published beside it), for one whose database has failed that long
 * and for one whose cycle has stopped moving. A platform gates a DEPLOYMENT on the 503; a running
 * instance acts on its own verdict (`supervisor.ts`). `kekFingerprint` + `kekActiveVersion` +
 * `kekVersionCount` are the KEK-drift tripwire from `kekEnvIdentity()` in `@trafficflow/core`; ALL
 * THREE must match (fingerprint covers the whole ring; `kekActiveVersion` persists as `key_version`). */
export interface HealthSnapshot {
  /**
   * WHICH BUILD IS ANSWERING — the commit sha, or `"dev"` when nothing said. Named `version`, not
   * `buildVersion`, so it is the same key the API publishes (the operator check compares two `/health`
   * bodies, and a differently-named field makes that a translation exercise). Until this existed a
   * worker deploy could only be confirmed out of band; the webapp is provable per chunk and the API
   * echoes `TF_BUILD_VERSION`, and this is the third host answering the same question. Resolution and
   * source order: {@link buildVersionOf} in `config.ts`.
   */
  version: string;
  /**
   * Why {@link version} is unknown, or null. It NEVER moves the verdict — see
   * `buildIdentityErrorOf` for why the API's 503 would be an outage here.
   */
  buildError: string | null;
  leader: boolean;
  standby: boolean;
  /** Mailboxes CONNECTED and in the sync rotation. */
  mailboxes: number;
  /** Accounts this process is responsible for (its shard). */
  accounts: number;
  /** Enabled mailboxes this process is SUPPOSED to serve, after the cap. */
  expected: number;
  /** Selected mailboxes currently detached with a retry backoff (status='error'). */
  quarantined: number;
  /** Selected mailboxes with no `imap` credential row yet — enabled but unsyncable. */
  awaitingCredentials: number;
  /** Enabled mailboxes dropped by `maxMailboxes`; nothing in this process serves them. */
  truncated: number;
  /**
   * Messages this process's mailboxes could not ingest on three or more attempts — recorded in
   * `message_failures`, still probed once per deployed build, and no longer plausibly one deploy
   * away from working. `WorkerStats.escalatedMessages` for the full argument.
   *
   * A COUNT, never a coordinate: the mailbox and the UID are in the database and in the worker's own
   * log, and neither belongs on an endpoint anybody can reach. It changes no verdict — a message the
   * parser refuses is not a reason to fail a deployment, and the platform gates deployments on this
   * endpoint.
   */
  escalatedMessages: number;
  /**
   * Something is wrong even if not fatal. Always accompanied by a {@link degradedReason} — the
   * two fields are one value, and the boolean is kept only because operator docs and probes name it.
   */
  degraded: boolean;
  /**
   * WHY it is degraded — a fixed token from {@link DegradedReason}, NEVER null while {@link degraded}
   * is true. That clause did not hold until the causes were named: `degradedReason` named only two of
   * six conditions, and a ROSTER SHORTFALL published `degraded: true, degradedReason: null` (measured
   * twice on real deploy probes), leaving the reader to derive the cause from `expected` vs `mailboxes`.
   * The invariant is now STRUCTURAL: {@link evaluateHealth} computes this token first and derives
   * `degraded` from it (`degraded === (degradedReason !== null)`), so a nameless degraded state cannot
   * be constructed. `test/health-verdict.test.ts` walks every cause and checks it anyway.
   */
  degradedReason: DegradedReason | null;
  /**
   * The mailboxes this shard is supposed to serve and is NOT serving, decomposed by cause. `expected`
   * minus `mailboxes` is already a subtraction anybody can do; what it never said is which of five
   * situations produced it, and those want five different responses — from "dual mode working" to "a
   * paying customer's mail is not syncing and no code path admits it". COUNTS ONLY: which mailbox is in
   * which bucket is in the worker's log and `mailboxes.sync_blocked_reason`, neither of which belongs
   * on an endpoint anybody can reach.
   */
  unserved: UnservedBreakdown;
  /**
   * How long THIS PROCESS'S DATABASE has been failing, or null while it is answering.
   *
   * Published for the same reason `waitingForLockSeconds` is: `degraded: true` with a token but
   * no clock cannot tell a two-second pooler blip from a twenty-minute outage, and those want
   * opposite responses. It is a memory read — `/health` touches no database, which for this field
   * is load-bearing rather than incidental, since the condition it reports is precisely the one in
   * which no database-backed surface can answer.
   */
  databaseFaultSeconds: number | null;
  /** The HTTP verdict: false ⇒ 503. */
  healthy: boolean;
  /** WHY it is 503 — a fixed token from {@link UnhealthyReason}, never a runtime string. */
  unhealthyReason: UnhealthyReason | null;
  /**
   * Seconds this instance has been standing by WITHOUT having won the lock, or null once it
   * has (a takeover in flight, or leadership). Published because `standby: true` alone
   * was the whole blind spot: five seconds of it is a rolling deploy and two hours of it is an
   * outage, and the field that told them apart did not exist.
   */
  waitingForLockSeconds: number | null;
  /**
   * Seconds this instance has been unable to reach its database, or null while it can: a start that
   * has had no answer yet, or a leader that gave its leadership up. Public on
   * `waitingForLockSeconds`' terms: it separates a blip from an outage and names nobody.
   */
  waitingForDatabaseSeconds: number | null;
  /** The code the last attempt failed with (an SQLSTATE or an errno), never a message; null while it can. */
  waitingForDatabaseCode: string | null;
  /** The lock is WON and the worker is still starting up — not a spare, not yet serving. */
  takingOver: boolean;
  lastCycleAt: string | null;
  lagSeconds: number | null;
  /** The last rotation's wall clock and the last completed tail walk's work time, in ms. */
  lastRotationMs: number | null;
  lastTailMs: number | null;
  /** Where a tail walk in progress is: section, account index, of how many. Null between walks. */
  tail: { section: string; account: number; of: number } | null;
  /** Ring fingerprint of EVERY loaded KEK version (`kekRingFingerprint`), not the active one. */
  kekFingerprint: string | null;
  /** The version new secrets are written under — the persisted `key_version`. */
  kekActiveVersion: number | null;
  /** How many KEK versions this host loaded: the active version minus those its ring declares retired. */
  kekVersionCount: number | null;
  /**
   * The SAME `kekEnvIdentity()` object the API host publishes under the same key, so the
   * risk-2 drift check is a literal `diff <(curl worker/health | jq .kek) <(curl api/health | jq .kek)`.
   *
   * The three flat fields above are kept because existing operator docs and tests name them,
   * but they are NOT diffable against the API: it nests `{active, count, fingerprint}` while
   * this publishes `kekActiveVersion` / `kekVersionCount` / `kekFingerprint`, so a plain diff
   * of two HEALTHY hosts showed three differences and the "just diff the two /health responses"
   * instruction was, strictly, wrong. This field makes it right.
   */
  kek: { active: number; count: number; fingerprint: string } | null;
  shard: { index: number; shards: number };
  topologyGuarded?: boolean;
  attaches?: { queued: number; running: number };
  /**
   * EVERY CONFIGURED PAGER ARM AND WHETHER IT IS ACTUALLY DELIVERING — one entry per arm, in compose
   * order. `[]` on a standby instance. The state it closes is the one the pager cannot report: an arm
   * that has refused every delivery since it was configured, beside one that works — `attempts: 0`
   * says "never exercised", not healthy. CLOSED CODES ONLY (`ok`/`misconfigured`/`refused`/
   * `unreachable`/`timeout`/`threw`); the vendor's error sentence stays in the gated log line, not on
   * this reachable endpoint. A memory read, so `/health` still touches no database.
   */
  alertSinks: AlertSinkHealth[];
  /**
   * THE PAGER'S OWN VERDICT over `alertSinks`: `ok`, `unarmed` (no arm) or `dead` (every arm has
   * refused a full streak). Null on a standby, which has composed no sinks. A field, never a 503:
   * a dead pager must not restart a worker that syncs perfectly, nor fail a deploy on its own.
   */
  pager: PagerVerdict | null;
  /**
   * THE API-CRON SCHEDULE, PER TARGET — the internal API routes this worker drives on a clock
   * (`api-cron.ts`: billing reconcile hourly, session reap and the SMTP SIZE back-fill daily).
   * Published because its predecessor (the API deployment's platform cron) failed by SAYING NOTHING
   * for three weeks: a schedule that stops must be a row going visibly stale (`lastOkAt` ageing past
   * `everySeconds`, a closed `outcome`), never an absence. `[]` where unconfigured, on shards > 0, and
   * on a standby. Closed codes and clocks only, a memory read, so `/health` touches no database.
   */
  apiCron: ApiCronTargetHealth[];
  heartbeatAt?: number | null;
  mailProgressAt?: number | null;
  calendarProgress?: { stalled: boolean; databaseFault: boolean; lastSettledAt: number | null } | null;
  /**
   * Whether the parked-accounts reader is composed (mail 0124, the wall). `absent` = no
   * `config.entitlements`, the self-host truth; the Cloud deploy gate asserts `composed`,
   * because an absent reader there means a refused account keeps syncing unnoticed. Derived
   * from config on a standby (nothing is composed yet, and what will be is a config fact).
   */
  parkedReader: "composed" | "absent";
  /** This process's database hop: a handshake on its pools verified chain and host name (`readDbTls`). */
  dbTls: boolean;
  /**
   * Present in the fatal state (a failed takeover, a refused start, a stuck cycle). The error's class
   * and code ({@link errorTokenOf}), or a sentence this product wrote: never a driver's message.
   */
  error?: string;
}

/**
 * THE KEYS ANYBODY MAY READ — the verdict, the build and KEK identity, and the pager and schedule
 * arms. An ALLOW-list, so a count added to the snapshot later is private by default: population
 * counts and the degraded clocks told a stranger how many accounts and mailboxes the service runs
 * and when sync degrades. The whole snapshot answers a request bearing
 * `WorkerConfig.healthDetailSecret`; the admin console reads the counts from `worker_heartbeats`.
 */
export const PUBLIC_HEALTH_KEYS = [
  "version", "buildError", "leader", "standby", "takingOver", "healthy", "unhealthyReason",
  "waitingForLockSeconds", "waitingForDatabaseSeconds", "waitingForDatabaseCode", "kekFingerprint", "kekActiveVersion", "kekVersionCount", "kek", "shard", "topologyGuarded",
  "alertSinks", "pager", "apiCron", "parkedReader", "dbTls", "error",
] as const satisfies readonly (keyof HealthSnapshot)[];

export type PublicHealth = Pick<HealthSnapshot, (typeof PUBLIC_HEALTH_KEYS)[number]>;

/** The snapshot as an unauthenticated caller reads it. */
export function publicHealth(snap: HealthSnapshot): PublicHealth {
  const out: Record<string, unknown> = {};
  for (const key of PUBLIC_HEALTH_KEYS) if (key in snap) out[key] = snap[key];
  return out as PublicHealth;
}

/**
 * An error as the endpoint may name it: its class and its code. A driver's message can carry the
 * database's host and port, and this endpoint answers anyone; the message stays in the log.
 */
export function errorTokenOf(err: unknown): string {
  if (err === null || typeof err !== "object") return "Error";
  const name = (err as { name?: unknown }).name;
  const code = (err as { code?: unknown }).code;
  const token = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9_]{1,64}$/.test(v) ? v : null);
  return [token(name) ?? "Error", token(code)].filter((t) => t !== null).join(" ");
}

/** `Authorization: Bearer <secret>`, compared over digests so neither length nor prefix leaks. */
function bearerMatches(header: string | undefined, secret: string): boolean {
  const presented = /^Bearer\s+(.+)$/i.exec(header ?? "")?.[1]?.trim() ?? "";
  if (presented === "") return false;
  const digest = (s: string): Buffer => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(presented), digest(secret));
}

/**
 * Why `/health` answers 503. A closed set, because it is published.
 *
 * · `fatal` — this instance refused or failed: a failed takeover, a refused start, a cycle that
 *   stopped moving. The process exits; a restart is the remedy.
 * · `serving_nothing` — a leader that has mailboxes to serve and has been serving none of them
 *   for longer than the bound.
 * · `stuck_cycle` — a leader with mailboxes connected whose cycle has not moved for
 *   {@link stuckCycleBoundMs}. The supervisor exits on it.
 * · `database_fault` — a leader whose own database has been failing for longer than the bound. A
 *   restart cannot help; past {@link stuckCycleBoundMs} the leader gives its leadership up and waits.
 * · `waiting_for_database` — an instance that has not reached its database: a start with no answer
 *   yet, or a leader that lost its lock or gave it up. It retries for as long as it takes.
 * · `waiting_for_lock` — an instance that has been unable to take the leader lock for longer
 *   than the bound. A rolling deploy produces five seconds of this; a wedge produces hours.
 */
export type UnhealthyReason =
  | "fatal" | "serving_nothing" | "stuck_cycle" | "database_fault" | "waiting_for_database" | "waiting_for_lock";

/**
 * Why `degraded` is true while nothing is unhealthy. A closed set, published, ranked so the cause
 * names the incident. `stale_cycle` — a connected leader whose last COMPLETED cycle is older than the
 * bound (invisible to `serving_nothing`, which needs `connected === 0`). `database_fault` — the
 * worker's own DB failing (a token because `expected`/`mailboxes`/`quarantined`/`truncated` read
 * healthy under it). `duty_gap` — enabled mailboxes in NO accounted-for bucket
 * (`roster_invariant_violated`), the one cause that is a BUG here. `roster_shortfall` — owed and
 * unserved for an accounted cause (`unserved` carries the breakdown). `at_capacity` — `maxMailboxes`
 * (`TF_MAX_MAILBOXES` or a shard). The unhealthy tokens are the FLOOR, ranked last. NOT a cause:
 * `organized_elsewhere:*` (see {@link UnservedBreakdown.standDown}). */
export type DegradedReason =
  | "database_fault"
  | "duty_gap"
  | "roster_shortfall"
  | "at_capacity"
  | "stale_cycle"
  | UnhealthyReason;

/**
 * The mailboxes this shard owes and is not serving, by cause. Sums to {@link UnservedBreakdown.total}.
 *
 * Computed over the DUTY (`served`) rather than as `expected - mailboxes`, so it stays exact while
 * the rotation and the roster disagree — which they do for the length of every roster pass.
 */
export interface UnservedBreakdown {
  /** Owed mailboxes not in the rotation, whatever the cause. INCLUDES {@link standDown}. */
  total: number;
  /** Detached behind a retry backoff (`status='error'`, a provider that keeps refusing). */
  quarantined: number;
  /** Enabled but with no `imap` credential row — nothing to dial with. */
  awaitingCredentials: number;
  /**
   * ANOTHER ORGANIZER HOLDS THE LEASE, AND THIS IS NOT A FAULT — the one bucket excluded from the
   * degraded calculus. Dual mode's invariant is EXACTLY ONE active organizer per mailbox, by a lease
   * in `ohmail/_meta`; a Cloud worker meeting a fresh `local` claim stands down (`status='disabled'`,
   * `disabled_reason='organized_elsewhere:local'`, zero passes) — the product working. Counting it
   * degraded was half the measured oscillation this field was added for (`13/13 degraded: false` ↔
   * `12/13 degraded: true`) and scales with desktop adoption. `index.ts`'s `SyncBlock` header records
   * the two lease populations differ: {@link leaseUnreadable} degrades (nothing syncing); a stand-down
   * does not (another organizer is, by design).
   */
  standDown: number;
  /**
   * The lease could not be READ — so this worker is not organizing the mailbox and cannot say
   * anybody else is. Unlike {@link standDown} that is a fault, and it degrades.
   */
  leaseUnreadable: number;
  /**
   * In no bucket at all: a mailbox whose attach is queued or running in the attach pool, which is
   * why this ALONE does not raise `duty_gap`. The durable verdict is the end-of-pass invariant check
   * in `index.ts` (`roster_invariant_violated`, which counts the pool as accounted for), and a
   * mailbox that is three seconds into its connect must not page anybody. It still counts toward
   * the shortfall, because it is one.
   */
  unaccounted: number;
}

/**
 * THE WORKER-SIDE DEGRADED CAUSES, as one named struct — the structural half of the invariant. Before
 * HEALTH-REASON this was a single `workerDegraded: boolean` ORing four conditions in `index.ts`, and
 * that anonymous true is exactly what made `degradedReason: null` reachable. There is now no anonymous
 * channel: `index.ts` builds this struct once, derives its own `degraded` (and the `worker_heartbeats`
 * column) from it via {@link anyDegradedCause}, and hands the SAME struct to {@link evaluateHealth} —
 * so heartbeat row and endpoint cannot disagree, and a fifth cause must be a named field here first.
 */
export interface DegradedCauses {
  /** The worker's own database is failing. */
  databaseFault: boolean;
  /** The end-of-roster-pass invariant found mailboxes in no accounted-for bucket. */
  dutyGap: boolean;
  /**
   * Owed mailboxes not being served, EXCLUDING stand-downs —
   * `unserved.total - unserved.standDown`. See {@link UnservedBreakdown.standDown}.
   */
  unserved: number;
  /**
   * Owed mailboxes another organizer holds. Published, and deliberately inert in the calculus;
   * it is here rather than only in the snapshot because {@link evaluateHealth} needs it to keep
   * the serving-nothing rule from firing on a shard whose whole duty is legitimately elsewhere.
   */
  standDown: number;
  /** Enabled mailboxes of this shard that `maxMailboxes` dropped (`WorkerStats.truncated`). */
  capacityDropped: number;
}

/** Whether any WORKER-side cause is present. The verdict's own clocks are not in scope here. */
export function anyDegradedCause(c: DegradedCauses): boolean {
  return c.databaseFault || c.dutyGap || c.unserved > 0 || c.capacityDropped > 0;
}

/** Everything {@link evaluateHealth} is allowed to know. No clock, no database, no I/O. */
export interface HealthInput extends DegradedCauses {
  /** ms epoch. Passed in, so the truth table is a pure function of its arguments. */
  now: number;
  /** The supervisor recorded a fatal: a failed takeover, a refused start, a stuck cycle. */
  fatal: boolean;
  leader: boolean;
  standby: boolean;
  /** The database has not answered this instance: neither leading nor a spare. */
  waiting: boolean;
  /** ms epoch at which it began waiting for the database, or null while it is not. */
  waitingSince: number | null;
  /** The lock is won; `startWorkerWithLock` has not returned yet. */
  takingOver: boolean;
  /** Enabled mailboxes of this shard that this process is supposed to serve. */
  expected: number;
  /** Mailboxes CONNECTED and in the rotation. */
  connected: number;
  /** ms epoch at which this instance entered standby. */
  standbySince: number;
  /** ms epoch at which it became leader, or null while it is not one. */
  leaderSince: number | null;
  /** The last cycle in which something actually synced (ms epoch), or null. */
  lastCycleAt: number | null;
  /** Up to when the cycle is known to have moved (`WorkerStats.cycleProgressAt`, ms epoch), or null. */
  cycleProgressAt: number | null;
  /** The last rotation's wall clock in ms, or null before the first. */
  lastRotationMs: number | null;
  /** ms epoch at which this process's own database started failing, or null while it answers. */
  databaseFaultSince: number | null;
  /** The bound both clocks are measured against (`WorkerConfig.servingNothingMaxMs`). */
  maxMs: number;
  /** How stale a COMPLETED cycle may go, mailboxes connected, before the verdict says
   *  `degraded` (`WorkerConfig.staleCycleMaxMs`). Never moves `healthy`. */
  heartbeatStalledSince?: number | null;
  calendarStalled?: boolean;
  calendarDatabaseFault?: boolean;
  watchIdleCycle?: boolean;
  hasAttachedMailbox?: boolean;
  quarantined?: number;
  staleCycleMaxMs: number;
  /** The floor of {@link stuckCycleBoundMs} (`WorkerConfig.stuckCycleMaxMs`). */
  stuckCycleMaxMs: number;
  pollIntervalMs: number;
}

/**
 * How long a cycle may stand still before it is stuck: the floor, or four of this shard's own
 * rotations and a poll when that is longer, so a shard that is slow by measurement is given its time.
 */
export function stuckCycleBoundMs(
  input: Pick<HealthInput, "stuckCycleMaxMs" | "lastRotationMs" | "pollIntervalMs">,
): number {
  return Math.max(input.stuckCycleMaxMs, 4 * (input.lastRotationMs ?? 0) + input.pollIntervalMs);
}

export interface HealthVerdict {
  healthy: boolean;
  /** Strictly `degradedReason !== null` — see {@link HealthSnapshot.degradedReason}. */
  degraded: boolean;
  /** The single most actionable cause, ranked. Never null while {@link degraded} is true. */
  degradedReason: DegradedReason | null;
  unhealthyReason: UnhealthyReason | null;
}

/**
 * THE VERDICT. Pure, so its truth table is a unit test. Two states reported 200 while nothing synced,
 * each a production outage. `leader: false, standby: true, mailboxes: 0` is a hot spare AND a worker
 * wedged in lock acquisition; the fix is a CLOCK (a deploy spare waits ~5 s). And `leader: true` with
 * zero of N was 503 only when a QUARANTINE was recorded — every other way of serving nothing answered
 * 200. The second rule has a GRACE PERIOD so it cannot lock the door on its own fix: on a COLD start an
 * instance is leader within seconds and an external outage would else instantly-503 the deploy, so
 * `maxMs` is above the health-check timeout (the platform accepts the deployment first). The clock is
 * `lastCycleAt ?? leaderSince`. It still cannot see a fast crash loop (detector is DB-side:
 * `worker_heartbeats.started_at` advancing while `last_cycle_at` does not). */
export function evaluateHealth(input: HealthInput): HealthVerdict {
  // THE STALE-CYCLE RULE — degraded; the stuck rule below is the one that answers 503. The serving-nothing rule requires
  // `connected === 0`, so a leader whose mailboxes are all attached but whose cycle stopped COMPLETING
  // was invisible (`healthy: true, degraded: false` however stale `lastCycleAt` went — measured
  // `lagSeconds: 560` during a cold backfill). This names that without touching the deploy-gate
  // verdict. Keyed on `lastCycleAt` ALONE, never the `?? leaderSince` fallback, so the one legitimate
  // long window — the first post-takeover cycle (~5 min) — cannot trip it. The bound
  // (8 min, `DEFAULT_STALE_CYCLE_MAX_MS`) clears that shape with margin.
  const staleCycle = input.leader && input.connected > 0 && input.lastCycleAt !== null
    && input.now - input.lastCycleAt >= input.staleCycleMaxMs;

  // THE RANKED CAUSE, AND `degraded` DERIVED FROM IT. This order is the whole change: it was a
  // two-arm ternary over six conditions where the four with no arm published `degraded: true,
  // degradedReason: null`. Ranked by which one NAMES THE INCIDENT, cause before symptom:
  // `database_fault` first (an outage produces stale cycles and shortfalls); `duty_gap` next (the one
  // BUG in this file's roster, meaning mail that will never sync); `roster_shortfall` (breakdown in
  // `unserved`); `at_capacity` (a deliberate `TF_MAX_MAILBOXES`/shard decision); `stale_cycle` last of
  // the real causes; and the unhealthy token as the FLOOR (a 503 body already carries `unhealthyReason`).
  // `degraded` is then DERIVED, not ORed — there is no expression that raises it without a name.
  const causeOf = (unhealthyReason: UnhealthyReason | null): DegradedReason | null =>
    input.databaseFault ? "database_fault"
      : input.dutyGap ? "duty_gap"
        : input.unserved > 0 ? "roster_shortfall"
          : input.capacityDropped > 0 ? "at_capacity"
            : staleCycle ? "stale_cycle"
              : unhealthyReason;

  const verdict = (unhealthyReason: UnhealthyReason | null): HealthVerdict => {
    const degradedReason = causeOf(unhealthyReason);
    return {
      healthy: unhealthyReason === null,
      degraded: degradedReason !== null,
      degradedReason,
      unhealthyReason,
    };
  };

  if (input.fatal) return verdict("fatal");

  // A LEADER THAT IS ALIVE AND DOES NO WORK SAYS SO. Two clocks, one word each, and the word decides
  // what anything outside does with the 503: a database that is away is not mended by a restart, a
  // cycle that stopped moving for no named reason is. The stuck clock is the cycle's own movement
  // (a rotation or a mailbox turn that ended, whatever its outcome, never later than the oldest turn
  // still running), from the takeover until the first: a rotation is one turn per mailbox and outlasts
  // any fixed bound on a large cold shard while its turns keep ending, and a mailbox that fails every
  // turn is the quarantine's to deal with, not a restart's.
  if (input.leader) {
    const stuckSince = input.cycleProgressAt ?? input.leaderSince;
    const stuck = (input.connected > 0 || input.watchIdleCycle) && stuckSince !== null
      && input.now - stuckSince >= stuckCycleBoundMs(input);
    // A fault only counts against a shard that owes mail: an empty one has no cycle to clear it.
    const failingFor = input.databaseFaultSince === null ? null : input.now - input.databaseFaultSince;
    const owes = input.expected - input.standDown > 0;
    if ((owes && failingFor !== null && failingFor >= input.maxMs)
      || (stuck && (input.databaseFault || input.heartbeatStalledSince != null))) {
      return verdict("database_fault");
    }
    if (input.calendarStalled) return verdict("stuck_cycle");
    if (input.calendarDatabaseFault) return verdict("database_fault");
    if (stuck) return verdict("stuck_cycle");
  }

  // WHAT THIS SHARD IS ACTUALLY OWED — `expected` minus the mailboxes another organizer legitimately
  // holds. The stand-down ruling (`UnservedBreakdown.standDown`) must reach this rule and not only the
  // degraded one, or it is a preference: a Cloud shard whose whole duty is organized by desktop
  // installs serves zero for a correct reason, and 503 there would refuse deployments over the product
  // working. Not a new policy — `expected: 0` has never been a fault — this only says a mailbox someone
  // else organizes is not what this worker owes. The window is short (a stand-down writes
  // `status='disabled'`, so the next roster pass drops it from `expected`).
  const owed = Math.max(0, input.expected - input.standDown);
  if (input.leader && owed > 0 && input.connected === 0) {
    const since = input.lastCycleAt ?? input.leaderSince;
    // Give a cold leader whose whole roster is in provider backoff the deployment grace.
    // Once a mailbox has joined the rotation, losing the whole roster uses the outage bound.
    const coldProviderBackoff = !input.hasAttachedMailbox && input.quarantined === owed;
    const bound = coldProviderBackoff ? Math.max(input.maxMs, MIN_SERVING_NOTHING_MAX_MS) : input.maxMs;
    if (since !== null && input.now - since >= bound) return verdict("serving_nothing");
  }

  // A takeover in flight is NOT waiting for the lock — it holds it, so the standby clock must not fire
  // on it. The exemption has no bound in this verdict: a takeover that WEDGES is indistinguishable
  // here from one working hard. It used to cover a first sync (`attach()` drained inline, so a
  // takeover spent MINUTES per mailbox — ~six measured in production — and at `maxMailboxes=64` that
  // was hours of green `/health`). Now attach is connect + lease + folders + kickstart + IDLE and
  // syncs nothing, so the window shrank from drain-time to connect-time (64 mailboxes × a hung dial is
  // still hours). The supervisor ends it: past `takeoverDeadlineMsOf` the process exits, 503 `fatal`.
  // Before that the detector is DB-side (`worker_heartbeats.started_at` advancing while
  // `last_cycle_at` does not).
  // Not healthy from its first answer, with no grace: nothing may take an instance that has not
  // reached its database for a working one, and no deployment goes live before its database answered.
  if (input.waiting) return verdict("waiting_for_database");

  if (input.standby && !input.takingOver && input.now - input.standbySince >= input.maxMs) {
    return verdict("waiting_for_lock");
  }

  return verdict(null);
}

export interface HealthServer {
  /** The bound port (resolved, so `port: 0` yields the ephemeral one in tests). */
  readonly port: number;
  close(): Promise<void>;
}

/**
 * A dependency-free `node:http` listener on `PORT`. Every path answers the same JSON
 * snapshot — a health check must never depend on getting the path right — and nothing
 * here touches the database, so a health probe can never add load or block on Postgres.
 */
export async function startHealthServer(
  opts: { port: number; snapshot: () => HealthSnapshot; detailSecret?: string | null },
): Promise<HealthServer> {
  const server = createServer((req, res) => {
    const snap = opts.snapshot();
    const full = opts.detailSecret ? bearerMatches(req.headers.authorization, opts.detailSecret) : false;
    const body = JSON.stringify({ ok: snap.healthy, ...(full ? snap : publicHealth(snap)) });
    res.writeHead(snap.healthy ? 200 : 503, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(body)),
    });
    res.end(req.method === "HEAD" ? undefined : body);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, () => { server.removeListener("error", reject); resolve(); });
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : opts.port;

  return {
    port,
    close() {
      return new Promise<void>((resolve) => {
        // Health checks use keep-alive; without this the close would wait for them.
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
