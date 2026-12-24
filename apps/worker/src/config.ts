import { parseCalendarRollout, type CalendarRollout } from "@ohmail/organizer/calendar-sync";
import { AsyncLocalStorage } from "node:async_hooks";
import { hostname } from "node:os";
import {
  keyProviderFromEnvOptional, kekFingerprintFromEnv, kekEnvIdentity, kekRetiredThroughFromEnv,
  makeAnthropicClient, makeHaikuClassifier, makeSonnetDrafter, makeOpusProposer,
  callCeilingMs, msDeviceEnv, organizerEnvironment, resolveCloudInstallId, blankRepairModeFrom,
  type BlankRepairMode, type KeyProvider, type ClassifierPort, type DraftPort, type WorkflowPort,
  type KekEnvIdentity, type Logger, type AnthropicCallReport,
} from "@trafficflow/core";
import {
  aiBootFields, aiProviderEnv, AiProviderEnvError, portsOf, transportFor, type AiProvider, type AiProviderEnv,
} from "@trafficflow/core/ai-provider-env";
import { transactionPoolerReason, sessionUrlRejection } from "@trafficflow/db";
import { pgTransportReason, railwaySignalSource } from "@trafficflow/db/cloud";
import {
  DEFAULT_ALERT_THRESHOLDS, msOAuthEnv, WORKER_POOL_MAX, SSE_DISABLED_REFUSAL, type HeartbeatGet, type PostJson,
} from "@trafficflow/db/cloud";
import { DEFAULT_SYNC_BATCH_MAX_MESSAGES, type MailboxAdapter, type ImapConfig } from "@trafficflow/core/adapters/imap";
import type { FolderSkipPort } from "@trafficflow/core/adapters/imap-types";
import { SsrfRefusal, assertPublicHttpUrlShape } from "@trafficflow/core/net";
import { buildIdentityOf, buildVersionOf, type BuildIdentitySource } from "./build-version.js";
import type { MailboxSelection } from "./mailboxes.js";
import type { ThreadBackfillPass } from "./thread-backfill.js";
import { dialHostGuardFromEnv, type DialHostGuard } from "./dial-host-guard.js";
import type { PlatformSignalConfig } from "./platform-signal-poll.js";
import type { ApiCronTarget } from "./api-cron.js";
import type { IngestRunBounds } from "@ohmail/organizer/sync";

/** Default self-hosted limit on this process's mailbox connections. */
export const DEFAULT_MAX_MAILBOXES = 64;
/** Shipped shard configuration: ONE shard (the seam exists, it is not used yet). */
export const DEFAULT_SHARDS = 1;
/**
 * How many mailboxes one cycle may be visiting at once. `cycle()` used to walk its rotation one at a
 * time, so EVERY mailbox waited out every other's bounded batch — measured twice on one shard: most
 * of the shard past the 15-minute `sync_lag` threshold during a backfill, and a 15.5-minute gap
 * between visits on a wake channel that answers in under a second. THREE, every term measured: the
 * POOL is the ceiling ({@link WORKER_POOL_MAX} minus {@link CYCLE_LANE_POOL_RESERVE}; postgres.js
 * QUEUES on an exhausted pool, so wider silently stops being concurrency); the SPEEDUP is bounded by
 * the slowest mailbox anyway (~782 s serial → ~260 s over three lanes, past which lanes buy nothing);
 * and one lane is RESERVED for mailboxes with no backlog ({@link CYCLE_FAST_LANES}). `1` restores the earlier serial walk, which the ordering guards that predate the lanes are pinned to.
 */
export const DEFAULT_CYCLE_LANES = 3;
/**
 * Pool connections NOT available to the rotation: the pulse (`beat`) and the alert pass, both of
 * which run off the cycle queue and must not queue behind a backfill for their connection —
 * the heartbeat row is the one thing that stays fresh while a cycle is long, and an alert pass
 * that cannot read cannot fire.
 */
export const CYCLE_LANE_POOL_RESERVE = 2;
/**
 * The hard ceiling on {@link WorkerConfig.cycleLanes}, DERIVED from the pool rather than written
 * beside it. A deployment that raises the pool raises this with it; one that sets
 * `TF_CYCLE_LANES=64` gets this number and a refusal, because the alternative is a worker that
 * reports 64-way concurrency while postgres.js serializes it five at a time.
 */
export const MAX_CYCLE_LANES = WORKER_POOL_MAX - CYCLE_LANE_POOL_RESERVE;
/**
 * Lanes a mailbox that OWES A BACKLOG may never occupy — the reservation that makes a fast lane a
 * fast lane. Without it, three cold backfills fill three lanes and a mailbox whose IDLE just fired is
 * behind a deep batch again (the 15.5-minute measurement with a smaller constant); with it, a mailbox
 * with nothing queued is never behind more than the ONE other quick mailbox in the reserved lane. ONE,
 * not more: at three lanes, reserving two would leave a single lane to drain every backfill and make
 * the deep-backlog case worse than the serial walk it replaces. The guard asserts BOTH directions.
 */
export const CYCLE_FAST_LANES = 1;
/**
 * How many mailboxes a roster pass may be ATTACHING at once (CLOUD-ROSTER-REATTACH-IS-SERIAL). A pass
 * attached one at a time, so one provider's slow dial (107 s on 2026-10-09) held every mailbox behind
 * it unconnected. Never more than one per provider host, so no provider sees a burst from us.
 */
export const DEFAULT_ATTACH_CONCURRENCY = 4;
/**
 * The ceiling on {@link DEFAULT_ATTACH_CONCURRENCY}. An attach is about ten short queries, so eight
 * keeps the expected pool share under one connection beside the lanes and the pulse.
 */
export const MAX_ATTACH_CONCURRENCY = 8;
/**
 * One attach's deadline, from its start. Above one full transport stall (connect + greeting + socket
 * inactivity, 150 s) so it never cuts a single command short of the transport's own timeout, and
 * below {@link DEFAULT_SYNC_BLOCK_GRACE_MS}. Past it the connection is force-closed and the mailbox
 * backs off as a `timeout`. A constant, not an environment variable.
 */
export const ATTACH_DEADLINE_MS = 180_000;
/**
 * How many extra turns one mailbox may earn inside a single cycle by being woken. Lanes shorten a
 * rotation, not a CYCLE: one `cycle()` entry runs until every mailbox has had its turn, so a mailbox
 * whose doorbell rings after its turn waits for the slowest lane (~254 s) — a large improvement on
 * 15.5 and still not what the wake channel promises. So an unserved wake may be re-admitted inside the
 * pass it already had a turn in, usually immediately because {@link CYCLE_FAST_LANES} holds a lane
 * back. BOUNDED: `servedIds` keeps a live queue FINITE and this is a hole in it, so a re-admission
 * spends the wake and this floors it too (a cycle that never ends is a roster pass that never runs).
 * FOUR is small — past it the wake leads the next pass, unless a lane on a bounded turn holds this
 * pass open anyway (`heldOpenByAnother`): then the extra turn costs the pass nothing. */
export const CYCLE_WAKE_REVISITS = 4;
/**
 * THE CYCLE TAIL'S TURN. The per-account passes run after the rotation as their own queue entry and
 * yield between slices: to a woken mailbox once a turn has run {@link TAIL_MIN_TURN_MS}, and to
 * everything queued once it has run {@link TAIL_TURN_BUDGET_MS} — under the 30 s roster interval.
 * The floor is what keeps a chatty IDLE from cutting the tail to one slice per wake; a settled tail
 * on the largest seeded lane account measured about two seconds.
 */
const TAIL_MIN_TURN_MS = 2_000;
const TAIL_TURN_BUDGET_MS = 20_000;
/** A tail section whose worst case exceeds this runs under an `until` clock of this length. */
export const TAIL_SLICE_BUDGET_MS = 3_000;

/** The turn a tail takes. A zero, a fraction or a floor above the budget refuses: a tail that
 *  yields before its first slice, or never, is not a setting. */
export function resolveTailTurn(
  requested: { minTurnMs?: number; turnBudgetMs?: number } | undefined,
): { minTurnMs: number; turnBudgetMs: number } {
  const minTurnMs = requested?.minTurnMs ?? TAIL_MIN_TURN_MS;
  const turnBudgetMs = requested?.turnBudgetMs ?? TAIL_TURN_BUDGET_MS;
  for (const [name, v] of [["minTurnMs", minTurnMs], ["turnBudgetMs", turnBudgetMs]] as const) {
    if (!Number.isInteger(v) || v < 1) {
      throw new WorkerConfigError("tailTurn", `tailTurn.${name} must be a positive integer (got ${v})`);
    }
  }
  if (minTurnMs > turnBudgetMs) {
    throw new WorkerConfigError("tailTurn", "tailTurn.minTurnMs may not exceed tailTurn.turnBudgetMs");
  }
  return { minTurnMs, turnBudgetMs };
}
/**
 * A BACKLOG TURN'S LENGTH. A pass ends only when its lanes return, so a full batch on a slow store,
 * minutes long, held every pass that long. Each mailbox's limit is steered toward this
 * by {@link nextTurnMessages}: long enough that a turn's fixed cost stays small beside its fetches.
 */
export const HEAVY_TURN_MS = 120_000;
/** The starting message limit for each newly attached mailbox. */
export const TURN_START_MESSAGES = 50;
/** Wait after each productive first-import turn before asking the provider again. */
export const FIRST_IMPORT_PAUSE_MS = 4_000;
/** Maximum pause after a slow, productive first-import turn. */
export const FIRST_IMPORT_MAX_PAUSE_MS = 15_000;
/** Leave room for fixed provider work such as SELECT and UID reads when sizing an import batch. */
export const FIRST_IMPORT_TURN_TARGET_MS = 45_000;
export const TURN_MIN_MESSAGES = 10;
export const TURN_MAX_MESSAGES = DEFAULT_SYNC_BATCH_MAX_MESSAGES;

/**
 * The next turn's message limit from the last completed one: a turn past `targetMs` shrinks to the
 * larger of half and the proportional share (never below {@link TURN_MIN_MESSAGES}); one that ended
 * early still owing mail grows to the smaller of double and the proportional share (never above
 * the provider ceiling, which defaults to {@link TURN_MAX_MESSAGES}); anything else keeps its limit.
 */
export function nextTurnMessages(
  asked: number, turnMs: number, targetMs: number, owedMore: boolean, maxMessages = TURN_MAX_MESSAGES,
): number {
  asked = Math.min(asked, maxMessages);
  const share = turnMs > 0 ? (asked * targetMs) / turnMs : Infinity;
  if (turnMs > targetMs) {
    return Math.max(TURN_MIN_MESSAGES, Math.floor(Math.max(asked / 2, share)));
  }
  if (owedMore && turnMs < targetMs) {
    return Math.min(maxMessages, Math.floor(Math.min(asked * 2, share)));
  }
  return asked;
}

/**
 * The target instead while another mailbox of the same account is attached: one cycle per account
 * keeps that mailbox out of every lane for the whole turn, so it is steered toward their revisit.
 */
export const SHARED_ACCOUNT_TURN_MS = 25_000;

function positiveTurnMs(field: "heavyTurnMs" | "sharedAccountTurnMs", v: number): number {
  if (!Number.isInteger(v) || v < 1) {
    throw new WorkerConfigError(field, `${field} must be a positive integer (got ${v})`);
  }
  return v;
}
/** The backlog turn's target; a zero, a fraction or a negative refuses. */
export function resolveHeavyTurnMs(requested: number | undefined): number {
  return positiveTurnMs("heavyTurnMs", requested ?? HEAVY_TURN_MS);
}
/** The backlog turn's target beside a mailbox of the same account, never above `heavyTurnMs`. */
export function resolveSharedAccountTurnMs(requested: number | undefined, heavyTurnMs: number): number {
  return Math.min(heavyTurnMs, positiveTurnMs("sharedAccountTurnMs", requested ?? SHARED_ACCOUNT_TURN_MS));
}
/** Standby lock-retry backoff — a hot spare re-tries every 15 s. */
export const DEFAULT_STANDBY_RETRY_MS = 15_000;
/**
 * The wait between two attempts to reach a database that is away: this base, doubled per attempt up
 * to the cap, each wait drawn from the upper half of its step so several instances do not dial a
 * recovering pooler together. THIRTY SECONDS at most: the worker leads again within that of the
 * database's return, and an outage of any length costs two dials a minute.
 */
export const DEFAULT_DB_WAIT_BASE_MS = 5_000;
export const DEFAULT_DB_WAIT_CAP_MS = 30_000;
/**
 * How long one step of first contact (the key-retirement gate's read; the lock session's dial and
 * its statements) may take before the supervisor ends that step's sessions and tries again. The
 * driver bounds the handshake alone (its connect timeout, 30 s): a session that completed it and was
 * then neither answered nor closed was waited on for ever, with no retry behind it. SIXTY SECONDS,
 * above the driver's bound, so a silent dial still fails by the driver's own word.
 */
export const DEFAULT_FIRST_CONTACT_DEADLINE_MS = 60_000;
/**
 * How long a leader that lost its lock, or gave its leadership up, may take to close what it holds
 * before it starts over. Past it the process exits: a pass that never returns (a statement on a
 * connection that neither answers nor closes) cannot be waited out, and a restart closes it.
 */
export const DEFAULT_SURRENDER_DEADLINE_MS = 120_000;
/**
 * How long an instance may SERVE NOTHING before `/health` stops calling it healthy. Three states are
 * measured against it (`evaluateHealth` in `health.ts`): an instance waiting for the leader lock this
 * long, a leader with mailboxes to serve that served none this long, and a leader whose own database
 * has failed this long. Before this bound the first two
 * answered 200 for ever (a wedge and a hot spare are the same snapshot; the second required a
 * quarantine on record), and an eight-minute outage went unannounced behind a green probe. TWO
 * MINUTES, load-bearing both ways: a measured deploy handover is ~5 s (so a hot spare is 23× inside
 * the bound and still 200 — kill that and no deployment can go active), and it is above the platform's
 * 60 s health-check timeout, so the platform's own clock fails a pathological deploy first ({@link MIN_SERVING_NOTHING_MAX_MS}).
 */
export const DEFAULT_SERVING_NOTHING_MAX_MS = 120_000;
/**
 * The floor `loadConfig` enforces on `TF_SERVING_NOTHING_MAX_MS`: the deploy manifest's
 * health-check timeout, in ms.
 *
 * Below it the health bound could fail a deploy that the platform would otherwise have allowed —
 * an instance would start answering 503 inside the window the platform is still waiting for its
 * first 200. The deploy manifest states as a fact that this cannot happen, and a knob that can make
 * a documented claim false is a knob with a floor. A programmatic `WorkerConfig` is NOT
 * clamped: the tests set milliseconds, and they are not deployments.
 */
export const MIN_SERVING_NOTHING_MAX_MS = 60_000;
/**
 * The ceiling on `TF_STANDBY_RETRY_MS`: the serving bound's own floor, so a spare asks for the lock at
 * least once inside any serving bound it can be given. It is also far below what a timer holds.
 */
export const MAX_STANDBY_RETRY_MS = MIN_SERVING_NOTHING_MAX_MS;
/**
 * How stale the leader's last COMPLETED cycle may go, with mailboxes connected, before `/health`
 * reports `degraded`. This bound never answers 503 ({@link DEFAULT_STUCK_CYCLE_MAX_MS} does): the
 * platform gates a deployment on this endpoint, so a slow cycle must not refuse a deploy; what it must stop doing is hiding. The blind
 * spot it closes: `serving_nothing` requires `connected === 0`, so a leader whose mailboxes were all
 * attached but whose cycle had stopped completing read `healthy: true` for ever (measured at
 * `lagSeconds: 560` during a cold backfill). EIGHT MINUTES, both ways: a first post-takeover cycle is
 * ~5 minutes and the rule keys on `lastCycleAt` (a COMPLETED cycle, so it cannot trip on the first),
 * and it stays below `syncLagMs` (15 min) so `/health` turns amber before the pager fires. Wall clock.
 */
export const DEFAULT_STALE_CYCLE_MAX_MS = 480_000;
/**
 * How long a leader's cycle may stand still, with mailboxes connected, before `/health` answers 503
 * `stuck_cycle` and the process exits for its host to start it again (`supervisor.ts`). The floor of
 * `stuckCycleBoundMs` in `health.ts`, which gives a shard four of its own rotations when that is
 * longer. TWENTY MINUTES: on 12 November 2026 every lane entered a statement the database never
 * answered and the worker ran for 22 minutes fetching nothing. Above the stale hint (8 min), the
 * `worker_degraded` page (10 min) and `sync_lag` (15 min), so a person is told before the process acts.
 */
export const DEFAULT_STUCK_CYCLE_MAX_MS = 1_200_000;
/**
 * The longest delay a timer holds: 2^31 - 1 ms, about 24.8 days. Node runs a longer one after 1 ms,
 * so a bound above it would be overdue the moment it is set.
 */
export const MAX_TIMER_MS = 2_147_483_647;
/** A bound as a timer can hold it. Applied where a bound is computed, so the log names the one in force. */
export function timerMs(ms: number): number {
  return Math.min(ms, MAX_TIMER_MS);
}
/**
 * How long a takeover (the lock is won, the worker is starting) may run before the process exits and
 * the lock goes with it. Not the stuck floor alone: a takeover waits for every mailbox's attach, each
 * bounded by {@link ATTACH_DEADLINE_MS} and run one after another per mail host, so a mail host that
 * hangs every dial makes an honest takeover longer than twenty minutes, and ending it there would
 * leave nobody's mail fetched for as long as that host is down. The bound is the floor plus that
 * worst case, so no honest takeover reaches it; one that waits on a statement its database never
 * answers no longer holds the lock for good. Managed workers can budget for their actual initial
 * roster once it is known.
 */
export function takeoverDeadlineMsOf(
  config: Pick<WorkerConfig, "takeoverDeadlineMs" | "stuckCycleMaxMs" | "maxMailboxes" | "attachDeadlineMs">,
  rosterSize = config.maxMailboxes ?? DEFAULT_MAX_MAILBOXES,
): number {
  return timerMs(config.takeoverDeadlineMs ?? (config.stuckCycleMaxMs ?? DEFAULT_STUCK_CYCLE_MAX_MS)
    + rosterSize * (config.attachDeadlineMs ?? ATTACH_DEADLINE_MS));
}
/**
 * `POLL_INTERVAL_MS`'s default and its band. Below the floor the shard's cycle is queued
 * continuously; at or above {@link DEFAULT_STALE_CYCLE_MAX_MS} an idle deployment reads
 * `degraded` between two healthy cycles. {@link pollIntervalMsFrom} refuses both at boot.
 */
export const DEFAULT_POLL_INTERVAL_MS = 60_000;
export const MIN_POLL_INTERVAL_MS = 1_000;
/** Health-server port when the platform does not inject `PORT`. */
export const DEFAULT_HEALTH_PORT = 8080;
/** How often the leader re-reads the mailbox roster: registrations, disables, deletions. */
export const DEFAULT_ROSTER_INTERVAL_MS = 30_000;
/**
 * How long a mailbox may go unserved before its row has to say so (mail 0029). A DURATION, not a
 * count of roster passes, so it cannot silently retune itself when {@link DEFAULT_ROSTER_INTERVAL_MS}
 * moves. Bounded on both sides: ABOVE the remedy it waits for — the lease detach, a poll and the
 * re-attaching roster pass ({@link assertGraceCoversItsRemedy}) — and BELOW
 * `DEFAULT_ALERT_THRESHOLDS.syncLagMs` (15 min), because the row is the only thing that can explain
 * the `sync_lag` alert. Both are asserted over the defaults (`config.test.ts`) and refused at boot
 * over the resolved values ({@link syncBlockGraceMsFrom}).
 */
export const DEFAULT_SYNC_BLOCK_GRACE_MS = 240_000;
/**
 * How long a cycle may keep failing to read the organizer lease before the mailbox is detached. In
 * one incident every served mailbox emitted over a hundred `sync_cycle_lease_unavailable` over most
 * of an hour and healed only on restart: `LeaseUnavailableError` is exempt from `maxSyncFailures` BY
 * CLASS (correct — an infrastructure fault must never write `status='error'`), so with nothing
 * bounding the exempt arm a permanently dead connection was retried for ever. Past this the runtime is
 * DETACHED, not quarantined, and the next pass re-attaches (attach IS reconnect). A DURATION, not a
 * count of cycles ({@link DEFAULT_SYNC_BLOCK_GRACE_MS}'s reason), and it must stay below `syncLagMs`
 * so the system heals before the alert (asserted in `config.test.ts`, refused by {@link leaseUnavailableDetachMsFrom}).
 */
export const DEFAULT_LEASE_UNAVAILABLE_DETACH_MS = 120_000;
/** How often the leader proves it still HOLDS its advisory lock (split-brain guard). */
export const DEFAULT_LOCK_HEARTBEAT_MS = 10_000;
/**
 * How many heartbeats in a row a leader may ask for a proof of its lock and get none before it treats
 * itself as not sure and stops leading, exactly as on a lost lock. A session that stays open while
 * nothing answers on it (a path that drops packets) never closes and never answers "not held", so
 * without this bound its leader believed for good while a successor took the lock. THREE: one answer
 * may come late and one rejected check is asked again at the next heartbeat, both inside the bound;
 * a session that cannot answer one read of `pg_locks` in thirty seconds is not carrying the cycle's
 * statements either.
 */
export const LOCK_UNPROVEN_HEARTBEATS = 3;
/**
 * `TF_LOCK_HEARTBEAT_MS`'s band. At the top, the heartbeats a leader may go unproven still fit in the
 * pager's window (`leaderStaleMs`, two minutes), so a leader that is not sure stops at about the time
 * the pager says nobody leads; one pulse a heartbeat also keeps a working leader's row far inside
 * that window. The floor keeps the proof bound a bound: at zero a leader would stand down at once.
 */
export const MIN_LOCK_HEARTBEAT_MS = 1_000;
export const MAX_LOCK_HEARTBEAT_MS = DEFAULT_ALERT_THRESHOLDS.leaderStaleMs / LOCK_UNPROVEN_HEARTBEATS;
/** First per-mailbox retry delay after a quarantine; doubles up to 16× (base 1 min → 16 min). */
export const DEFAULT_MAILBOX_RETRY_MS = 60_000;
/** Consecutive runtime sync failures before a mailbox is detached + quarantined. */
export const DEFAULT_MAX_SYNC_FAILURES = 3;
/**
 * How often the LEADER runs the alert pass.
 *
 * A minute, not a cycle: `pollIntervalMs` defaults to 60 s but is tuned per deployment and a
 * fast poll must not turn into a fast pager. The pass is four aggregate queries, so the cost
 * of running it every minute is negligible next to one IMAP cycle.
 */
export const DEFAULT_ALERT_INTERVAL_MS = 60_000;

export type QuietMode = "off" | "shadow" | "on";
export function quietConfigFrom(env: NodeJS.ProcessEnv) {
  function mode(name: string): QuietMode {
    const value = env[name]?.trim() ?? "off";
    if (value === "off" || value === "shadow" || value === "on") return value;
    throw new WorkerConfigError(name, name + " must be off, shadow or on");
  }
  function bounded(name: string, fallback: number, min: number, max: number) {
    const value = optInt(env, name, fallback);
    if (value < min || value > max) throw new WorkerConfigError(name, name + " is outside its permitted range");
    return value;
  }
  const rearm = env.TF_IMAP_IDLE_REARM ?? "0";
  if (rearm !== "0" && rearm !== "1") {
    throw new WorkerConfigError("TF_IMAP_IDLE_REARM", "TF_IMAP_IDLE_REARM must be zero or one");
  }
  const quietProfiles = (env.TF_QUIET_TURN_PROFILES ?? "").split(",").map(v => v.trim()).filter(Boolean);
  if (quietProfiles.some(v => v !== "dovecot")) {
    throw new WorkerConfigError("TF_QUIET_TURN_PROFILES", "TF_QUIET_TURN_PROFILES contains an unknown profile");
  }
  return {
    idleRearm: rearm === "1",
    quietFloorMs: bounded("TF_SYNC_KICK_QUIET_FLOOR_MS", 3000, 3000, 12000),
    quietTail: mode("TF_QUIET_TAIL"),
    quietTailFloorMs: bounded("TF_QUIET_TAIL_FLOOR_MS",300_000,60_000,600_000),
    quietTurn: mode("TF_QUIET_TURN"), quietProfiles,
    quietFullMs: bounded("TF_QUIET_FULL_MS", 600_000, 1, 900_000),
  };
}

/**
 * `TF_FOLDER_WATCH`: a second, listening connection per mailbox whose server offers RFC 5465
 * NOTIFY, so a change outside INBOX (a filed delivery, another device's flag or move) asks for a
 * visit in seconds instead of waiting for the poll. `shadow` opens the connections and counts what
 * would have woken; `on` wakes. Unset, empty, `0` and `off` are the same: no second connection.
 * See `apps/worker/src/start/folder-watch.ts`.
 */
export type FolderWatchMode = "off" | "shadow" | "on";
export function folderWatchFrom(env: NodeJS.ProcessEnv): FolderWatchMode {
  return switchFrom(env, "TF_FOLDER_WATCH");
}

/**
 * `TF_FOLDER_SKIP`: let a visit to a large mailbox leave a folder closed when the server states what
 * the last finished sweep stored for it. `shadow` still opens every folder and counts how often the
 * short cut would have hidden a change; `on` leaves them closed. Unset, empty, `0` and `off` are the
 * same: every folder is opened on every visit. See `packages/core/src/adapters/folder-skip.ts`.
 */
export type FolderSkipMode = "off" | "shadow" | "on";
export function folderSkipFrom(env: NodeJS.ProcessEnv): FolderSkipMode {
  return switchFrom(env, "TF_FOLDER_SKIP");
}

function switchFrom(env: NodeJS.ProcessEnv, name: string): "off" | "shadow" | "on" {
  const value = env[name]?.trim() ?? "";
  if (value === "" || value === "0" || value === "off") return "off";
  if (value === "shadow" || value === "on") return value;
  throw new WorkerConfigError(name, `${name} must be off, shadow or on`);
}

/**
 * `TF_FOLDER_WATCH_MAX`: the most listening connections one worker process holds. Each is a socket,
 * a file descriptor, about 40 KiB of heap before TLS, and one more connection to the provider; a
 * mailbox past the cap keeps the poll and is counted as `folder_watch_skipped`. Unset, empty and `0`
 * mean the default. Read only while the watch is shadow or on ({@link folderWatchConfigFrom}).
 */
export const DEFAULT_FOLDER_WATCH_MAX = 200;
export const MAX_FOLDER_WATCH_MAX = 100_000;
export function folderWatchMaxFrom(env: NodeJS.ProcessEnv): number {
  const value = env.TF_FOLDER_WATCH_MAX?.trim() ?? "";
  if (value === "" || value === "0") return DEFAULT_FOLDER_WATCH_MAX;
  const max = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(max) || max < 1 || max > MAX_FOLDER_WATCH_MAX) {
    throw new WorkerConfigError("TF_FOLDER_WATCH_MAX", `TF_FOLDER_WATCH_MAX must be a whole number from 1 to ${MAX_FOLDER_WATCH_MAX}`);
  }
  return max;
}

/** The switch, and the cap only when the switch is shadow or on: off ignores `TF_FOLDER_WATCH_MAX` entirely. */
export function folderWatchConfigFrom(env: NodeJS.ProcessEnv): { folderWatch: FolderWatchMode; folderWatchMax?: number } {
  const folderWatch = folderWatchFrom(env);
  return folderWatch === "off" ? { folderWatch } : { folderWatch, folderWatchMax: folderWatchMaxFrom(env) };
}

/**
 * `TF_GATE_RETURN`: whether the held letters of people the person knows go back to the Inbox, a
 * hundred a visit (`releaseKnownAtGate`). `off` stops the moves at the next start and takes none back;
 * people are still learned, and none of their new letters is held. Unset, empty and `on` are the
 * same; `0` is `off`.
 */
export type GateReturnMode = "off" | "on";
export function gateReturnFrom(env: NodeJS.ProcessEnv): GateReturnMode {
  const value = env.TF_GATE_RETURN?.trim() ?? "";
  if (value === "" || value === "on") return "on";
  if (value === "0" || value === "off") return "off";
  throw new WorkerConfigError("TF_GATE_RETURN", "TF_GATE_RETURN must be off or on");
}

export interface WorkerConfig extends Partial<ReturnType<typeof quietConfigFrom>> {
  /** See {@link folderWatchFrom}. Absent is off. */
  folderWatch?: FolderWatchMode;
  /** See {@link folderWatchMaxFrom}. Absent is {@link DEFAULT_FOLDER_WATCH_MAX}. */
  folderWatchMax?: number;
  /** One line of each routine kind per mailbox in this span (`repeated-lines.ts`). Zero writes every line. */
  repeatLogMs?: number;
  /** See {@link folderSkipFrom}. Absent is off. */
  folderSkip?: FolderSkipMode;
  meter?: boolean;
  costLogMs?: number;
  /** See {@link gateReturnFrom}. Absent is on. */
  gateReturn?: GateReturnMode;
  databaseUrl: string;          // session-mode / direct URL (NOT the transaction pooler)
  /**
   * Where this host asks about money, or `null` on a deployment that meters nothing. The organizer
   * charges AI actions, so it needs the same answer the API host does and reaches it the same way:
   * `ENTITLEMENTS_URL` + `BILLING_PLANE_SECRET`, present or absent as a WHOLE. `null` is a NAMED state,
   * not an unfinished composition — the spend call sites are handed `UNMETERED` and charge nothing, a
   * self-hosted or standalone install's truth. OPTIONAL, and ABSENT means the same as `null`: the one
   * place this interface collapses two states on purpose, because `loadConfig` always writes one of the
   * two and a config assembled in code is a test seam, with no third thing "unfinished" could mean.
   */
  entitlements?: {
    url: string; secret: string;
    /** Test-only, like the client's own `ttlMs`: `loadConfig` never writes it, so production
     *  keeps `ACCESS_TTL_MS`. A worker e2e that flips an account's verdict mid-run needs the
     *  flip observable inside its own budget rather than after a minute of cache. */
    accessTtlMs?: number;
  } | null;
  // accountId + mailboxId + imap are BOOTSTRAP-ONLY. The worker syncs ALL enabled mailboxes of ALL
  // accounts in its shard, reading credentials from `mailbox_credentials`. `accountId`
  // (`TF_ACCOUNT_ID`) CANNOT narrow the roster — it used to, and a stale production value would leave
  // every other account permanently unsynced (the silently-unsynced-second-account defect wearing a
  // different hat). It now only pairs with `mailboxId` to VALIDATE the legacy env mailbox during the
  // one-shot creds bootstrap and scopes the single-mailbox `reconcile-cron` backstop; `selectionOf()`
  // ignores it entirely. `mailboxId` + `imap`, when present, seed the legacy single mailbox's DB creds
  // exactly once, then are never read again.
  accountId?: string;
  mailboxId?: string;
  imap?: { host: string; port: number; secure: boolean; user: string; pass: string };
  smtp?: { host: string; port: number; secure: boolean; user?: string; pass?: string };
  /** Envelope-encryption provider used to DECRYPT per-mailbox creds. Injected
   *  in tests; otherwise built from the KEK env. The worker host holds KEK material
   *  (same trust level as the API). */
  keyProvider?: KeyProvider;
  /** The host's KEK RING identity — `{ active, count, fingerprint }`, surfaced verbatim
   *  by `/health` so the API host's and the worker host's key material can be COMPARED
   *  without either revealing any of it (a KEK drift is otherwise
   *  invisible until a mailbox is touched). All three fields must match; see
   *  `KekEnvIdentity` in `@trafficflow/core`. */
  kek?: KekEnvIdentity;
  /** `TF_KEK_RETIRED`: every key version at or below it left this host after a re-wrap. Absent or 0 ⇒
   *  nothing is retired. When set, the supervisor asks the database, before its health endpoint
   *  answers 200 and before the leader lock, whether a stored secret still names one of those versions,
   *  and refuses to start while one does (`kek-retirement-gate.ts`). */
  kekRetiredThrough?: number;
  pollIntervalMs: number;
  /** Disable provider IDLE without disabling the INBOX watch. */
  imapIdle?: boolean;
  sentDomain: string;
  /** Self-hosted roster limit. Also used to estimate the supervisor's takeover deadline. */
  maxMailboxes?: number;
  /**
   * How many mailboxes one `cycle()` may be visiting AT ONCE. Default
   * {@link DEFAULT_CYCLE_LANES}; `1` is the serial rotation exactly.
   *
   * CLAMPED on both paths by {@link resolveCycleLanes} — see there for why this knob, unlike the
   * millisecond ones on this interface, is not honoured verbatim for a programmatic config.
   * `loadConfig` refuses an out-of-range `TF_CYCLE_LANES` outright.
   */
  cycleLanes?: number;
  /**
   * How many mailboxes may be attaching at once. Default {@link DEFAULT_ATTACH_CONCURRENCY}, clamped
   * by {@link resolveAttachConcurrency}; `loadConfig` refuses an out-of-range `TF_ATTACH_CONCURRENCY`.
   */
  attachConcurrency?: number;
  /** TEST SEAM (never populated by `loadConfig`): one attach's deadline, {@link ATTACH_DEADLINE_MS}. */
  attachDeadlineMs?: number;
  /** Shard seam: total shards, and which one this process is. Defaults 1 / 0. */
  shards?: number;
  shardIndex?: number;
  /** Health server port. 0 ⇒ an ephemeral port (tests). */
  healthPort?: number;
  /** Standby lock-retry interval. `loadConfig` caps it at {@link MAX_STANDBY_RETRY_MS}; a direct
   *  config (tests) is unclamped. */
  standbyRetryMs?: number;
  /** How long an instance may serve nothing before `/health` reports 503.
   *  Default {@link DEFAULT_SERVING_NOTHING_MAX_MS}; `loadConfig` floors it at
   *  {@link MIN_SERVING_NOTHING_MAX_MS}, a direct config (tests) is unclamped. */
  servingNothingMaxMs?: number;
  /** How stale the last COMPLETED cycle may go, with mailboxes connected, before `/health`
   *  reports `degraded`. Default {@link DEFAULT_STALE_CYCLE_MAX_MS}. */
  staleCycleMaxMs?: number;
  /** How long the cycle may stand still before `/health` answers 503 and the process exits.
   *  Default {@link DEFAULT_STUCK_CYCLE_MAX_MS}. */
  stuckCycleMaxMs?: number;
  /** The wait between attempts to reach a database that is away: base and cap
   *  ({@link DEFAULT_DB_WAIT_BASE_MS}, {@link DEFAULT_DB_WAIT_CAP_MS}). */
  dbWaitBaseMs?: number;
  dbWaitCapMs?: number;
  /** One step of first contact's deadline ({@link DEFAULT_FIRST_CONTACT_DEADLINE_MS}). */
  firstContactDeadlineMs?: number;
  /** A takeover's bound; absent, {@link takeoverDeadlineMsOf} derives it. */
  takeoverDeadlineMs?: number;
  /** How long a surrendered leader may take to close what it holds ({@link DEFAULT_SURRENDER_DEADLINE_MS}). */
  surrenderDeadlineMs?: number;
  /** How often the leader RE-READS the roster so a mailbox registered (or disabled)
   *  after startup is picked up (or dropped) without a restart. */
  rosterIntervalMs?: number;
  /** The kick scan's floor; absent is `SYNC_KICK_EVERY_MS`. Test-only: no setting names it. */
  syncKickFloorMs?: number;
  /** Letters one slice of the agree's sweep moves; absent is the core's bound. Test-only. */
  agreeSweepSlice?: number;
  /** How often the leader proves it still holds its advisory lock (split-brain guard); after
   *  {@link LOCK_UNPROVEN_HEARTBEATS} of them without a proof it stops leading. `loadConfig` keeps it
   *  inside {@link MIN_LOCK_HEARTBEAT_MS} to {@link MAX_LOCK_HEARTBEAT_MS}; a direct config is unclamped. */
  lockHeartbeatMs?: number;
  /**
   * Mail 0029: how long a mailbox this process is NOT serving may stay unexplained before the worker
   * writes `sync_blocked_reason` on its row. Default {@link DEFAULT_SYNC_BLOCK_GRACE_MS}. It exists as
   * a grace so a rolling deploy, a leader handoff or one slow first `ensureFolders` does not stamp a
   * reason onto a mailbox about to attach perfectly well; it is bounded above by `syncLagMs`, because a
   * reason that lands after the alert cannot explain it. `loadConfig` REFUSES an env value at or above
   * that bound; a programmatic config (the tests, in milliseconds) is unclamped.
   */
  syncBlockGraceMs?: number;
  /**
   * How long `cycle()` may keep failing to READ the organizer lease for one mailbox before that
   * mailbox's runtime is detached so the next roster pass re-dials it. Default {@link
   * DEFAULT_LEASE_UNAVAILABLE_DETACH_MS}. A grace because a lease read genuinely fails transiently (a
   * provider blip, a `FETCH` refused once) and detaching on the first would cost a reconnect per
   * hiccup; bounded above by `syncLagMs` because the system must heal before the page. `loadConfig`
   * REFUSES an env value at or above that bound; a programmatic config (the tests, in milliseconds) is unclamped.
   */
  leaseUnavailableDetachMs?: number;
  /**
   * Exchange/M365 OAuth2 app-registration credentials, read from `MS_OAUTH_CLIENT_ID` /
   * `MS_OAUTH_CLIENT_SECRET` / `MS_OAUTH_TENANT`.
   *
   * Optional as a whole, and every field may be empty: a password-only deployment sets none of
   * them, and the worker still boots and syncs. The refusal for a MISSING client secret is
   * DEFERRED to the moment an oauth mailbox actually needs a token ({@link MicrosoftTokenProvider}),
   * where it is a NAMED `OAuthConfigError` rather than a boot failure — booting is not the place to
   * refuse, because a deployment with no oauth mailboxes yet has nothing wrong with it.
   */
  msOAuth?: { clientId: string; clientSecret: string; tenant: string; redirectUri?: string };
  /**
   * The Google client a Gmail mailbox signed in with Google renews its token through:
   * `OHCAL_GOOGLE_CLIENT_ID` / `OHCAL_GOOGLE_CLIENT_SECRET`, the API's names, read whether or not the
   * calendar is on (a calendar switch must not stop mail). `null` where the pair is not set: such a
   * mailbox then refuses by name at its first token, as a Microsoft one without its secret does.
   */
  googleMail?: { clientId: string; clientSecret: string } | null;
  /**
   * The public client — `MS_DEVICE_CLIENT_ID`, and why this worker needs it. A mailbox connected
   * through the device-code flow holds a refresh token issued by the PUBLIC application registration,
   * and a refresh token is only renewable by the client that obtained it — and this process is the
   * organizer on a self-hosted install, so it must renew those tokens for ever. Without this field it
   * presents the confidential registration's client id, Microsoft refuses, and `refreshAccessToken`
   * maps a rejected client to "provider unavailable" deliberately: nothing quarantines, nothing pages,
   * the mailbox simply stops receiving mail an hour after connecting. ABSENT is ordinary and not a
   * fault (no public client, no device-connected mailboxes; one that claims otherwise is refused BY NAME). No SECRET here.
   */
  msDevice?: { clientId: string; tenant: string };
  /**
   * The staging bucket this worker sweeps — or absent on a deployment with no object storage. The
   * hosted send stages attachment bytes into a private bucket and references them; `attachment_staging`
   * rows carry a 24-hour `expires_at`, and this is the half that makes the bytes and rows go away. It
   * belongs to this process (the worker is the single ELECTED writer). ABSENT ⇒ no sweep, and a
   * REPORTED state (a deployment that stages and does not sweep grows a bucket forever, logged once).
   * The variables are the API host's exactly, KIND FOR KIND (`TF_STORAGE_KIND` selects `supabase` or
   * `s3`, each block all-or-nothing): the worker MUST speak every kind the API mints into, because it
   * is the only process that deletes. The kind-less legacy SUPABASE trio stays valid (the managed contract).
   */
  attachmentStaging?: WorkerStagingStorage;
  /** Base per-mailbox retry delay after a quarantine (exponential, capped at 16×). */
  mailboxRetryMs?: number;
  /** Consecutive runtime sync failures before a mailbox is detached + quarantined. */
  maxSyncFailures?: number;
  /**
   * The blank repair's mode (`blank-repair.ts`), from `OHMAIL_BLANK_REPAIR`: `off`, `dry` or `apply`,
   * unset meaning apply. `dry` lets an operator read the counts before the first repair runs.
   */
  blankRepair?: BlankRepairMode;
  /**
   * How new letters are stored in runs (`sync.ts#SyncDeps.ingestRuns`), from `OHMAIL_INGEST_RUNS`:
   * unset is on, `off` stores every letter alone. `null` is off.
   */
  ingestRuns?: IngestRunBounds | null;
  /**
   * Whether the search backfill brings older documents to the shape with the words inside addresses,
   * host names and dotted names (`message-search.ts#searchIndexBackfillPass`), from
   * `TF_SEARCH_PARTS_REFILL` ({@link searchPartsRefillFrom}). Absent is off.
   */
  searchPartsRefill?: boolean;
  /**
   * THIS DEPLOYMENT'S POLICY ON THE HOSTS IT MAY DIAL, and unlike the seam below `loadConfig` DOES
   * populate it — from `TF_PROBE_ALLOW_PRIVATE`, the same variable the API reads for its add-time
   * probe. Every mailbox dial is assembled through it, so a stored server whose name has since
   * moved to an address this deployment will not connect to is refused instead of dialled, and one
   * it will connect to is dialled at the address that was just cleared. A caller that omits it
   * gets the SAME input read the same way (`dialHostGuardFromEnv`), never a silent dial by name.
   * See `dial-host-guard.ts`.
   */
  dialHostGuard?: DialHostGuard;
  /** TEST SEAM (never populated by `loadConfig`): build the mailbox adapter. Production
   *  always gets a real `ImapAdapter`. Tests inject a fake so post-connect failures,
   *  connection-count assertions and total sync death are drivable deterministically. */
  adapterFactory?: (
    cfg: ImapConfig,
    ctx: {
      accountId: string;
      mailboxId: string;
      /**
       * Hand this to the adapter so an ASYNCHRONOUS connection failure reaches the worker
       * instead of the process. It is on `ctx` rather than baked into the default factory
       * because a fake adapter has to be able to fire it: "the socket died and the OTHER
       * mailbox kept syncing" is the assertion an early crash-loop outage was missing, and it
       * cannot be written against a factory that never receives the callback.
       */
      onConnectionError: (err: unknown) => void;
      /** Set only while the folder watch is on: hand it to the adapter (`ImapAdapterOpts.onFolderWrite`). */
      onFolderWrite?: (path: string) => void;
      /** Set only while the folder skip is shadow or on: hand it to the adapter (`ImapAdapterOpts.folderSkip`). */
      folderSkip?: FolderSkipPort;
    },
  ) => MailboxAdapter;
  /** TEST SEAM (never populated by `loadConfig`): the thread backfill the cycle slices.
   *  Production always gets `runThreadBackfill`. A guard needs to hand the worker a pass that
   *  sleeps past the IMAP socket timeout, or one that throws, and watch neither reach the
   *  attach path nor the process's exit code — the two properties the placement fix exists for. */
  threadBackfill?: ThreadBackfillPass;
  /** TEST SEAM (never populated by `loadConfig`): the tail's turn, resolved by {@link resolveTailTurn}.
   *  Production takes the constants; a test cannot wait out twenty seconds. */
  tailTurn?: { minTurnMs?: number; turnBudgetMs?: number };
  /** Deterministic audit sampling in the isolated cost rig. */
  quietRandom?: () => number;
  /** TEST SEAM (never populated by `loadConfig`): the backlog turn's target, resolved by {@link resolveHeavyTurnMs}. */
  heavyTurnMs?: number;
  /** TEST SEAM (never populated by `loadConfig`): the same beside a mailbox of its account, by {@link resolveSharedAccountTurnMs}. */
  sharedAccountTurnMs?: number;
  /** TEST SEAM (never populated by `loadConfig`): awaited before every tail slice with its section
   *  name and account index, so an ordering test can park a slice and read the trace. */
  tailSliceHook?: (section: string, accountIndex: number) => Promise<void>;
  /**
   * The INJECTED ClassifierPort the routing pipeline's AI branch calls. The field an earlier comment
   * said did not exist yet. Absent ⇒ rules-only routing: no AI branch, no debit — still the shipped
   * behaviour of any deployment without an `ANTHROPIC_API_KEY`. It is NOT handed to `runSyncCycle`
   * directly: `index.ts` wraps it in the per-process CIRCUIT BREAKER (`ai-circuit.ts`) and passes
   * `circuit.port()` per cycle, so a model outage degrades to rules-only instead of stalling ingest
   * and quarantining mailboxes.
   */
  classifier?: WorkerClassifier;
  /** The INJECTED DraftPort the workflow runtime's `draft_reply` tool calls.
   *  A live model needs an Anthropic key = deployment config (like classify/draft),
   *  so this is optional: absent ⇒ a `draft_reply` step fails cleanly (reversible
   *  steps still drain). Tests inject a mock; a real drafter is wired by deployment. */
  drafter?: DraftPort;
  /** The INJECTED WorkflowPort the proposal cron uses to generate automation
   *  suggestions. A live Opus model = deployment config (like the drafter),
   *  so this is optional: absent ⇒ `unconfiguredProposer` proposes nothing (the cron
   *  runs cleanly, no suggestions). Tests inject a mock port. */
  proposer?: WorkflowPort;
  /**
   * The process-level usage reporter the three ports above share: the `ai_call` line, and the
   * per-call hooks that attribute a call to its account and action (`AiUsageRelay`). The worker
   * body arms it beside a real entitlements port. Absent on a rules-only deployment.
   */
  aiUsage?: AiUsageRelay;
  /** Which provider `loadConfig` armed the ports above with, or `null`; the boot line names it. */
  aiProvider?: AiProvider | null;
  /** Whether that provider's address is its default or one the operator set; never the address. */
  aiEndpoint?: "default" | "custom" | null;

  // ── Observability ───────────────────────────────────────────────────────────────────
  /**
   * Which process this is, in log lines and in the `worker_heartbeats` row. The platform supplies
   * `RAILWAY_REPLICA_ID`; falls back to the hostname, then to a random suffix, because an
   * unidentified instance makes "which one wrote this beat" unanswerable during a deploy —
   * the exact window in which two instances exist. In the row it is followed by `:` and eight hex
   * that are one takeover's own: the row is renewed and the write fence passed by that name, and
   * this id alone is a host's, not a leadership's.
   */
  instanceId?: string;
  /** `production` / `staging` — the first word of every alert, so nobody pages on staging. */
  environment?: string;
  /**
   * WHICH BUILD THIS PROCESS IS. The commit sha, or `"dev"` when nothing said.
   *
   * Published by `/health` so "is the fix actually running?" is answerable from OUTSIDE the
   * process. Before this the only claim available after a worker deploy was "the tree I
   * uploaded contained it" — the webapp is provable per chunk and the API echoes
   * `TF_BUILD_VERSION`, and the worker had neither, so confirming a deploy meant matching a
   * deployment UUID out of the platform CLI's listing against its own upload output. That is the deploy
   * TOOL agreeing with itself, which is the thing a build identity exists to stop accepting as evidence.
   */
  buildVersion?: string;
  /**
   * Why {@link buildVersion} is unknown, or null. Reported, never thrown — see
   * {@link buildIdentityError}.
   */
  buildError?: string | null;
  /**
   * Generic alert webhook (`TF_ALERT_WEBHOOK_URL`): ntfy.sh, a Slack/Discord hook, PagerDuty Events
   * v2 — anything that accepts a JSON POST. This is how the WORKER pages a human. It cannot use the
   * product's own mailer: the worker may import core + db only, and `MailService` lives in
   * `packages/services`; a JSON POST needs nothing but `fetch`, which is why the alert sink seam is
   * shaped this way. Unset ⇒ the worker still evaluates and LOGS alerts (structured, one line each)
   * but pages nobody, and `alerts_undeliverable` says so at warn level rather than failing silently.
   */
  alertWebhookUrl?: string;
  /**
   * The MAIL arm of the pager (`TF_ALERT_EMAIL`, armed with `RESEND_API_KEY` + `MAIL_FROM`). Added
   * when the webhook arm's endpoint (ntfy.sh) turned out to blackhole the hosting platform's egress
   * IPs — measured from inside this worker's container, 2026-08-21, while `api.resend.com` answered
   * 200 from the same place. The product IS mail, and the mailer the API host already uses is one JSON
   * POST away, so the "core + db only" import rule holds (`resendAlertSink` lives in `packages/db`).
   * `TF_ALERT_EMAIL` is the ARMING variable: unset ⇒ no mail arm quietly; set with either mailer half
   * missing ⇒ a sink that refuses every delivery naming the missing variable, so the escalation reports
   * the misconfiguration instead of a silent hole. The spellings are the API host's own.
   */
  alertEmail?: string;
  /** `MAIL_FROM` — the From the product already sends transactional mail as. */
  mailFrom?: string;
  /**
   * `TF_ADMIN_URL` — the admin console the alert mail links to, spelled as the API host spells it,
   * so both hosts' alert mail is the same bytes. Unset: the mail carries no console link.
   */
  adminUrl?: string;
  /** `RESEND_API_KEY` — the mail arm's bearer credential. Scoped, sending-only. */
  resendApiKey?: string;
  /**
   * The PUSH arm of the pager — the pager's SECOND VENDOR (`TF_ALERT_TELEGRAM_BOT_TOKEN` +
   * `TF_ALERT_TELEGRAM_CHAT_ID`). The mail arm above left the pager single-vendor: one transactional-
   * mail account carrying every page, so that account's outage, suspension or revoked key takes the
   * pager with it at the moment something is wrong. This arm shares nothing with it — different company,
   * network, credential, and a push to a device rather than a message into the mailbox this product
   * serves. Reachability was probed from inside this worker's container (how ntfy.sh was found
   * blackholed): `api.telegram.org` answered 200 in 86 ms from the same shell. Either variable present
   * arms it; the missing half is a NAMED fault, since neither exists for any other purpose (`alert-push.ts`).
   */
  alertTelegramBotToken?: string;
  /** Where the push arm posts — a numeric chat id, or an `@channelusername`. */
  alertTelegramChatId?: string;
  /** How often the leader runs the alert pass. Default {@link DEFAULT_ALERT_INTERVAL_MS}. */
  alertIntervalMs?: number;
  /**
   * `TF_ALERT_HEARTBEAT_URL` — optional, the dead-man heartbeat: one plain GET (5 s timeout, no body)
   * after every alert pass that completes, to a check at an outside service that alarms when the
   * requests stop: a dead host or a dead database reaches a human that way. Unset: off. Never logged.
   */
  alertHeartbeatUrl?: string;
  /** TEST SEAM: the heartbeat's transport. */
  alertHeartbeatGet?: HeartbeatGet;
  /** TEST SEAM: the alert pass's first-read deadline (`ALERT_DB_FIRST_READ_MS`). */
  alertFirstReadMs?: number;
  /**
   * The API-cron arm (`TF_API_CRON_URL` + `TF_API_CRON_SECRET`) — this worker as the schedule for the
   * API host's internal passes (`api-cron.ts` has the whole argument: the platform cron layer those
   * routes were written for was measured dark for three weeks of deploys). `baseUrl` is the API origin
   * (`https://api.ohmail.app`); `secret` is presented as `Authorization: Bearer …` and must match the
   * API host's `TF_ALERT_SECRET` or `CRON_SECRET`. Both-or-neither, enforced in `loadConfig`: neither
   * ⇒ quiet disarm (a self-hosted compose beside a cron-capable host has no use for this), exactly one
   * ⇒ a NAMED refusal — like the Telegram pair, one being set can only mean somebody meant to arm it,
   * and a half-armed schedule that quietly does nothing is the dark-cron failure this replaces.
   */
  apiCron?: {
    baseUrl: string; secret: string;
    /** TEST SEAM: the rows and the jitter's source; absent is the shipped table. No setting names it. */
    schedule?: { targets?: readonly ApiCronTarget[]; random?: () => number };
  };
  /**
   * The 5xx poll (`platform-signal-poll.ts`), armed by this worker's OWN platform credential:
   * `TF_SIGNAL_VERCEL_TOKEN` + `TF_SIGNAL_VERCEL_TEAM_ID`, `TF_SIGNAL_PROJECTS` (default `ohmail-api`)
   * and `TF_SIGNAL_SSE_OFF=1` while the API's live stream is off. Neither half set ⇒ absent, no poll.
   * Never the API's `VERCEL_*` names, never a boot refusal.
   */
  signals?: PlatformSignalConfig;
  /**
   * The credential that reads the WHOLE health snapshot (counts included) as `Authorization: Bearer
   * …`; everyone else reads liveness only (`health.ts#PUBLIC_HEALTH_KEYS`). `TF_HEALTH_SECRET`, else
   * the API-cron secret the managed deployment already holds. Absent ⇒ nobody reads the counts over
   * HTTP; the admin console reads them from `worker_heartbeats`.
   */
  healthDetailSecret?: string;
  // ── The organizer lease (mail migration 0027) ───────────────────────────────────────
  /**
   * Who this Cloud deployment is, as an organizer of a mailbox. Every field has a safe default and
   * none is normally set. `installId` in particular MUST stay stable across restarts, deploys and
   * migrations — read the block above `cloudInstallId` in `lease.ts` before overriding it, because the
   * failure mode of an unstable one is that every leader failover disables a customer's mailbox.
   * `TF_ORGANIZER_INSTALL_ID` exists for the one case the default cannot serve: a self-hosted Cloud
   * organizing the same mailbox as ours. `TF_LEASE_STALE_MS` exists for tests, which cannot wait out a
   * ten-minute window.
   */
  organizer?: {
    /** ALWAYS SET by `loadConfig`, through `resolveCloudInstallId` — see the note at the read. */
    installId: string;
    displayName?: string;
    staleAfterMs?: number;
    /**
     * How often the portable organizer profile is re-serialized and compared against what the
     * mailbox holds, at most (`packages/organizer/src/profile.ts`). `TF_PROFILE_FLUSH_MS` exists for
     * tests, which cannot wait out the five-minute default.
     */
    profileFlushIntervalMs?: number;
    /**
     * `TF_PROFILE_TIDY`: `remove` (the default) removes superseded settings copies from
     * `ohmail/_meta`; `count` only logs `profile_tidy_planned`, the setting a first deploy reads.
     */
    profileTidy?: "remove" | "count";
    /**
     * `TF_LEASE_RESIDUE`: `remove` (the default) lets a confirmed renew remove other installs'
     * claim residue no election can rank; `count` only logs `lease_claim_residue`.
     */
    leaseResidue?: "remove" | "count";
  };
  /** TEST SEAM: injected logger. Absent ⇒ a real JSON-lines logger on stdout. */
  logger?: Logger;
  /** TEST SEAM: injected webhook transport, so the suite never opens a socket. */
  alertPost?: PostJson;
  /**
   * The calendar's passes, or `null` (also absent) where this deployment keeps no calendar: then no
   * provider is made and no timer runs. `loadConfig` writes it from {@link calendarConfigFrom}.
   */
  calendar?: WorkerCalendarConfig | null;
}

/**
 * The calendar's settings as the worker reads them. No calendar package is named here, not even a
 * type: the start file composes the providers from these words.
 */
export interface WorkerCalendarConfig {
  readonly fixes?: CalendarRollout;
  readonly saveLane?: "shadow" | "1";
  readonly readLanes?: 1 | 2;
  /** What the calendar's requests may reach: `cloud` on a managed worker whatever any variable says. */
  readonly policy: "cloud" | "own-network";
  /** Google's registration, or `null`: Google's calendars are then not served. */
  readonly google: { readonly clientId: string; readonly clientSecret: string } | null;
  /** Microsoft's switch; `graphBase` is `null` for Microsoft's own address. `null`: not served. */
  readonly microsoft: { readonly graphBase: string | null } | null;
  /** The public origin a provider's notices are sent to, or `null`: no channel is opened, polling is all. */
  readonly noticeOrigin: string | null;
}

/**
 * THE CALENDAR'S SETTINGS. `OHMAIL_CALENDAR=1` is the word, the server's own name for it; without it
 * the worker keeps no calendar. The rest only shape a calendar that is on:
 *
 * - `OHCAL_ALLOW_PRIVATE=1` lets a person's own server reach their own network (`own-network`). Read
 *   only on a worker that is not managed, and only as exactly `1`; a managed worker is `cloud`.
 * - `OHCAL_GOOGLE_CLIENT_ID` and `OHCAL_GOOGLE_CLIENT_SECRET`: both, or a refused start.
 * - `OHCAL_MICROSOFT=1` serves Microsoft's calendars. `OHCAL_MS_GRAPH_BASE` names another address for
 *   its API, for a bench or a self-hosted test only: refused on a managed worker, and without the switch.
 * - `OHCAL_NOTICE_ORIGIN`: a bare https origin with a public name, or a refused start. Absent: polling.
 *
 * Never the values in a message: each refusal names its variable.
 */
export function calendarConfigFrom(env: NodeJS.ProcessEnv, o: { readonly managed: boolean }): WorkerCalendarConfig | null {
  // Unset, empty and 0 are off, so that turning it off never stops the start; a word that is neither is a mistake and is named.
  let fixes: CalendarRollout | undefined;
  try {
    fixes = parseCalendarRollout("OHCAL_PROVIDER_FIXES", env.OHCAL_PROVIDER_FIXES);
  } catch (error) {
    throw new WorkerConfigError("OHCAL_PROVIDER_FIXES", (error as Error).message);
  }
  const word = (env.OHMAIL_CALENDAR ?? "").trim();
  if (word !== "" && word !== "0" && word !== "1") {
    throw new WorkerConfigError("OHMAIL_CALENDAR", "OHMAIL_CALENDAR must be 1 (the calendar on) or unset");
  }
  // Blank compose values are absent. Keep nonblank words exact, including any padding.
  const laneWord = env.OHCAL_SAVE_LANE?.trim() ? env.OHCAL_SAVE_LANE : "0";
  if (laneWord !== "0" && laneWord !== "shadow" && laneWord !== "1") {
    throw new WorkerConfigError("OHCAL_SAVE_LANE", "OHCAL_SAVE_LANE must be shadow, 1, 0 or unset");
  }
  if (word !== "1") return null;
  const saveLane = laneWord === "0" ? undefined : laneWord;
  // The readers' word belongs to a save lane that is on: off, it is not read, so one left behind never refuses the start.
  const reads = saveLane && env.OHCAL_READ_LANES?.trim() ? env.OHCAL_READ_LANES : "1";
  if (reads !== "1" && !(reads === "2" && saveLane === "1")) {
    throw new WorkerConfigError("OHCAL_READ_LANES", "OHCAL_READ_LANES must be 1 or, with OHCAL_SAVE_LANE=1, 2");
  }
  const clientId = (env.OHCAL_GOOGLE_CLIENT_ID ?? "").trim();
  const clientSecret = (env.OHCAL_GOOGLE_CLIENT_SECRET ?? "").trim();
  if ((clientId === "") !== (clientSecret === "")) {
    const missing = clientId === "" ? "OHCAL_GOOGLE_CLIENT_ID" : "OHCAL_GOOGLE_CLIENT_SECRET";
    throw new WorkerConfigError(missing, `${missing} is missing while its pair is set — Google's calendar needs both or neither`);
  }
  const microsoftOn = (env.OHCAL_MICROSOFT ?? "").trim() === "1";
  const graphBase = (env.OHCAL_MS_GRAPH_BASE ?? "").trim();
  if (graphBase !== "" && o.managed) {
    throw new WorkerConfigError("OHCAL_MS_GRAPH_BASE",
      "OHCAL_MS_GRAPH_BASE is for a bench or a self-hosted test; a managed worker reaches Microsoft's own address only");
  }
  if (graphBase !== "" && !microsoftOn) {
    throw new WorkerConfigError("OHCAL_MS_GRAPH_BASE", "OHCAL_MS_GRAPH_BASE is set while OHCAL_MICROSOFT is not 1");
  }
  return {
    ...(fixes && { fixes }),
    ...(saveLane && { saveLane, readLanes: reads === "2" ? 2 as const : 1 as const }),
    policy: !o.managed && env.OHCAL_ALLOW_PRIVATE === "1" ? "own-network" : "cloud",
    google: clientId === "" ? null : { clientId, clientSecret },
    microsoft: microsoftOn ? { graphBase: graphBase === "" ? null : graphBase } : null,
    noticeOrigin: noticeOriginFrom(env.OHCAL_NOTICE_ORIGIN),
  };
}

/** The Google client for Gmail mailboxes: both halves of the pair, or `null`. */
export function googleMailClientFrom(env: NodeJS.ProcessEnv): { clientId: string; clientSecret: string } | null {
  const clientId = (env.OHCAL_GOOGLE_CLIENT_ID ?? "").trim();
  const clientSecret = (env.OHCAL_GOOGLE_CLIENT_SECRET ?? "").trim();
  return clientId !== "" && clientSecret !== "" ? { clientId, clientSecret } : null;
}

/** `OHCAL_NOTICE_ORIGIN` as a bare https origin with a public name; unset is `null`. */
function noticeOriginFrom(raw: string | undefined): string | null {
  const value = (raw ?? "").trim();
  if (value === "") return null;
  const refused = (): never => {
    throw new WorkerConfigError("OHCAL_NOTICE_ORIGIN",
      "OHCAL_NOTICE_ORIGIN must be a bare https origin with a public name — no path, query, fragment or user part");
  };
  try {
    assertPublicHttpUrlShape(value, { httpsOnly: true });
  } catch (err) {
    if (err instanceof SsrfRefusal) refused();
    throw err;
  }
  const url = new URL(value);
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || value.endsWith("?") || value.endsWith("#")) refused();
  return url.origin;
}

/**
 * A configuration failure, NAMED — so the crash handler can report which variable is wrong without
 * printing the message. `packages/core/src/log.ts` reduces a thrown value to class + code and refuses
 * the message, for reasons that apply here too (`DATABASE_URL_SESSION` is a connection string and
 * several of these messages quote their input) — but "the worker did not boot, class Error, code null"
 * is not an operational answer, and a boot failure is exactly when there is nothing else to go on. The
 * variable's NAME is safe (we chose it, it is in the deploy manifest) and is the whole of what a human
 * needs, so it rides on the error as a field the handler logs deliberately; the `message` keeps its
 * original wording for a developer reading a stack locally.
 */
/** A run of new letters: at most this many, this much body text, this old (`sync.ts#IngestRunBounds`). */
export const INGEST_RUN_BOUNDS: IngestRunBounds = { maxMembers: 100, maxBodyBytes: 8 * 1024 * 1024, maxAgeMs: 10_000 };

/** `OHMAIL_INGEST_RUNS`: unset is on, `off` is off (`null`); anything else is refused at boot. */
export function ingestRunsFrom(value: string | undefined): IngestRunBounds | null | "invalid" {
  const v = (value ?? "").trim().toLowerCase();
  if (v === "") return INGEST_RUN_BOUNDS;
  return v === "off" ? null : "invalid";
}

/**
 * `TF_SEARCH_PARTS_REFILL`: `1` lets the search backfill rewrite the documents written before the words
 * inside addresses, host names and dotted names were indexed, a bounded window of letters per round;
 * `0` leaves them as they are (new mail has the words either way, and so does any letter indexed again).
 * Unset is off on a managed worker, whose operator switches it on, and on elsewhere. Anything else is
 * refused at boot.
 */
export function searchPartsRefillFrom(value: string | undefined, o: { readonly managed: boolean }): boolean | "invalid" {
  const v = (value ?? "").trim();
  if (v === "") return !o.managed;
  return v === "1" ? true : v === "0" ? false : "invalid";
}

export class WorkerConfigError extends Error {
  /** Always this — `describeError` reads `code`, and the class is the taxonomy. */
  readonly code = "TF_CONFIG_INVALID";
  /** The offending environment variable, e.g. `TF_SHARD_INDEX`. Never its value. */
  readonly configVar: string;
  /** A fixed sentence naming the variable that fixes it, logged beside `configVar`; never a value. */
  readonly remedy: string | null;
  constructor(configVar: string, message: string, remedy: string | null = null) {
    super(message);
    this.name = "WorkerConfigError";
    this.configVar = configVar;
    this.remedy = remedy;
  }
}

function req(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  if (!v || v.trim() === "") throw new WorkerConfigError(key, `missing required env var ${key}`);
  return v;
}

/** An optional non-negative integer env var with a default (worker sizing knobs). */
function optInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new WorkerConfigError(key, `${key} must be a non-negative integer (got ${raw})`);
  }
  return n;
}

/**
 * The one place a lane count becomes a number of concurrent cycles. Both entry points go through it,
 * and it CLAMPS rather than trusting — different from how the millisecond knobs treat a programmatic
 * value. Those knobs bound a CLAIM (a row that explains an alert, a deploy the platform is waiting on)
 * and a test setting an absurd one only makes its own assertions strange. This one bounds a RESOURCE
 * shared with the pulse, the alert pass and the customer's provider, whose failure mode is invisible:
 * postgres.js queues, so a worker configured 32 lanes wide reports 32 cycles in flight while five make
 * progress and 32 IMAP connections stream at once. A clamp and not a throw HERE because the throw
 * belongs at the env boundary ({@link cycleLanesFrom}).
 */
export function resolveCycleLanes(requested: number | undefined): number {
  const want = requested ?? DEFAULT_CYCLE_LANES;
  if (!Number.isInteger(want) || want < 1) return 1;
  return Math.min(want, MAX_CYCLE_LANES);
}

/** The attach pool's width, clamped like {@link resolveCycleLanes} and for its reason. */
export function resolveAttachConcurrency(requested: number | undefined): number {
  const want = requested ?? DEFAULT_ATTACH_CONCURRENCY;
  if (!Number.isInteger(want) || want < 1) return 1;
  return Math.min(want, MAX_ATTACH_CONCURRENCY);
}

/** `TF_ATTACH_CONCURRENCY`, refused by name outside 1 to {@link MAX_ATTACH_CONCURRENCY}. */
function attachConcurrencyFrom(env: NodeJS.ProcessEnv): number {
  const n = optInt(env, "TF_ATTACH_CONCURRENCY", DEFAULT_ATTACH_CONCURRENCY);
  if (n < 1 || n > MAX_ATTACH_CONCURRENCY) {
    throw new WorkerConfigError("TF_ATTACH_CONCURRENCY",
      `TF_ATTACH_CONCURRENCY must be between 1 and ${MAX_ATTACH_CONCURRENCY} — how many mailboxes ` +
      `connect at once, never more than one per mail server (got ${n})`);
  }
  return n;
}

/**
 * `TF_CYCLE_LANES`, with the ceiling the pool imposes.
 *
 * A REFUSAL TO BOOT and not a silent clamp, for {@link servingNothingMaxMsFrom}'s reason: an
 * operator who set 16 because a shard felt slow must be told that the number cannot be honoured
 * and why, rather than shipping a deployment whose behaviour does not match its own manifest.
 */
function cycleLanesFrom(env: NodeJS.ProcessEnv): number {
  const lanes = optInt(env, "TF_CYCLE_LANES", DEFAULT_CYCLE_LANES);
  if (lanes < 1) {
    throw new WorkerConfigError("TF_CYCLE_LANES", "TF_CYCLE_LANES must be >= 1 (1 is the serial rotation)");
  }
  if (lanes > MAX_CYCLE_LANES) {
    throw new WorkerConfigError("TF_CYCLE_LANES",
      `TF_CYCLE_LANES must be <= ${MAX_CYCLE_LANES} — this process owns one postgres pool of ` +
      `${WORKER_POOL_MAX} connections and holds ${CYCLE_LANE_POOL_RESERVE} back for the pulse and ` +
      `the alert pass, which run off the cycle queue. Wider does not fail, it queues: the extra ` +
      `lanes would pay for IMAP connections and memory while the database serialized them ` +
      `anyway (got ${lanes})`);
  }
  return lanes;
}

/**
 * `POLL_INTERVAL_MS`, refused by name outside its band. It was `Number(raw)`, and `setInterval`
 * runs an empty, zero, negative, non-numeric or oversized delay every millisecond — a
 * misconfiguration presenting as a runaway. Unset is the default; set-but-empty is a refusal,
 * because `POLL_INTERVAL_MS=` in a compose file names a value nobody wrote.
 */
export function pollIntervalMsFrom(env: NodeJS.ProcessEnv): number {
  const raw = env.POLL_INTERVAL_MS;
  if (raw === undefined) return DEFAULT_POLL_INTERVAL_MS;
  const ms = raw.trim() === "" ? Number.NaN : Number(raw);
  if (!Number.isInteger(ms) || ms < MIN_POLL_INTERVAL_MS || ms >= DEFAULT_STALE_CYCLE_MAX_MS) {
    throw new WorkerConfigError("POLL_INTERVAL_MS",
      `POLL_INTERVAL_MS must be a whole number of milliseconds, at least ${MIN_POLL_INTERVAL_MS} ` +
      `and below ${DEFAULT_STALE_CYCLE_MAX_MS} (the stale-cycle bound /health reads); unset means ` +
      `${DEFAULT_POLL_INTERVAL_MS} (got "${raw}")`);
  }
  return ms;
}

/**
 * `TF_SERVING_NOTHING_MAX_MS`, with the floor that keeps the deploy manifest's claim true.
 *
 * A REFUSAL TO BOOT and not a clamp, for `loadAiPorts`' reason: silently raising somebody's 20 s
 * to 60 s leaves a deployment whose behaviour does not match its own manifest, and the variable
 * is named in the error so the fix is one line rather than a hunt.
 */
function servingNothingMaxMsFrom(env: NodeJS.ProcessEnv): number {
  const ms = optInt(env, "TF_SERVING_NOTHING_MAX_MS", DEFAULT_SERVING_NOTHING_MAX_MS);
  if (ms < MIN_SERVING_NOTHING_MAX_MS) {
    throw new WorkerConfigError("TF_SERVING_NOTHING_MAX_MS",
      `TF_SERVING_NOTHING_MAX_MS must be >= ${MIN_SERVING_NOTHING_MAX_MS} (the deploy ` +
      `health-check timeout); a shorter bound can 503 inside the window the platform is still waiting ` +
      `for the deployment's first 200 (got ${ms})`);
  }
  return ms;
}

/**
 * `TF_LOCK_HEARTBEAT_MS` inside its band ({@link MAX_LOCK_HEARTBEAT_MS}), refused by name outside it.
 * It had no ceiling: a value above what a timer holds made the leader verify its lock every millisecond.
 */
function lockHeartbeatMsFrom(env: NodeJS.ProcessEnv): number {
  const ms = optInt(env, "TF_LOCK_HEARTBEAT_MS", DEFAULT_LOCK_HEARTBEAT_MS);
  if (ms < MIN_LOCK_HEARTBEAT_MS || ms > MAX_LOCK_HEARTBEAT_MS) {
    throw new WorkerConfigError("TF_LOCK_HEARTBEAT_MS",
      `TF_LOCK_HEARTBEAT_MS must be between ${MIN_LOCK_HEARTBEAT_MS} and ${MAX_LOCK_HEARTBEAT_MS}: a leader ` +
      `stops leading after ${LOCK_UNPROVEN_HEARTBEATS} heartbeats without a proof of its lock, and those ` +
      `must fit in the two minutes after which the pager says nobody leads (got ${ms})`);
  }
  return ms;
}

/**
 * `TF_STANDBY_RETRY_MS` at or under {@link MAX_STANDBY_RETRY_MS}, refused by name above it. It had no
 * ceiling either: above what a timer holds, a spare asked for the lock every millisecond.
 */
function standbyRetryMsFrom(env: NodeJS.ProcessEnv): number {
  const ms = optInt(env, "TF_STANDBY_RETRY_MS", DEFAULT_STANDBY_RETRY_MS);
  if (ms > MAX_STANDBY_RETRY_MS) {
    throw new WorkerConfigError("TF_STANDBY_RETRY_MS",
      `TF_STANDBY_RETRY_MS must be at most ${MAX_STANDBY_RETRY_MS}: a spare has to ask for the leader lock ` +
      `at least once inside the shortest serving bound (got ${ms})`);
  }
  return ms;
}

/**
 * `TF_SYNC_BLOCK_GRACE_MS`, with the bound that keeps "the row explains the alert" true. A REFUSAL TO
 * BOOT rather than a clamp, for {@link servingNothingMaxMsFrom}'s reason: silently lowering somebody's
 * 20 minutes to 15 leaves a deployment whose behaviour does not match what its operator configured,
 * and the variable is named in the error so the fix is one line. The comparison is against
 * `DEFAULT_ALERT_THRESHOLDS.syncLagMs` — the SAME constant the alert pass evaluates — so tuning either
 * number cannot quietly invert the relationship. The config suite asserts the same inequality about
 * the DEFAULT, the half an env-var check cannot cover.
 */
function syncBlockGraceMsFrom(env: NodeJS.ProcessEnv): number {
  const ms = optInt(env, "TF_SYNC_BLOCK_GRACE_MS", DEFAULT_SYNC_BLOCK_GRACE_MS);
  const lag = DEFAULT_ALERT_THRESHOLDS.syncLagMs;
  if (ms >= lag) {
    throw new WorkerConfigError("TF_SYNC_BLOCK_GRACE_MS",
      `TF_SYNC_BLOCK_GRACE_MS must be < ${lag} (DEFAULT_ALERT_THRESHOLDS.syncLagMs); a longer ` +
      `grace means the sync_lag alert fires while the mailbox row still says nothing, which is ` +
      `a measured half-hour production silence restored (got ${ms})`);
  }
  return ms;
}

/**
 * `TF_LEASE_UNAVAILABLE_DETACH_MS`, with the bound that keeps "the system heals before the page" true.
 * A REFUSAL TO BOOT rather than a clamp, for {@link syncBlockGraceMsFrom}'s reason. The comparison is
 * against the SAME `DEFAULT_ALERT_THRESHOLDS.syncLagMs` the alert pass evaluates, so tuning either
 * number cannot quietly invert the relationship: a detach bound at or above the alert threshold makes
 * the measured hour-long do-nothing loop reachable from configuration alone, with a green suite.
 * `test/config.test.ts` asserts the same inequality about the DEFAULT, the half an env-var check cannot cover.
 */
function leaseUnavailableDetachMsFrom(env: NodeJS.ProcessEnv): number {
  const ms = optInt(env, "TF_LEASE_UNAVAILABLE_DETACH_MS", DEFAULT_LEASE_UNAVAILABLE_DETACH_MS);
  const lag = DEFAULT_ALERT_THRESHOLDS.syncLagMs;
  if (ms >= lag) {
    throw new WorkerConfigError("TF_LEASE_UNAVAILABLE_DETACH_MS",
      `TF_LEASE_UNAVAILABLE_DETACH_MS must be < ${lag} (DEFAULT_ALERT_THRESHOLDS.syncLagMs); a ` +
      `longer bound means a dead connection is still being retried when the sync_lag alert fires ` +
      `about it, which is a measured hour-long production outage restored (got ${ms})`);
  }
  return ms;
}

/**
 * THE ROW WAITS OUT ITS REMEDY (SYNC-BLOCK-GRACE-IS-SHORTER-THAN-ITS-REMEDY): an unreadable lease
 * detaches at the first cycle past its bound, up to a poll late, and the next roster pass
 * re-attaches before the block rows are written — so the row may speak only after all three.
 * Refused at boot over the four RESOLVED values, naming every variable, never clamped.
 */
export function assertGraceCoversItsRemedy(v: {
  syncBlockGraceMs: number; leaseUnavailableDetachMs: number; pollIntervalMs: number; rosterIntervalMs: number;
}): void {
  const remedy = v.leaseUnavailableDetachMs + v.pollIntervalMs + v.rosterIntervalMs;
  if (v.syncBlockGraceMs > remedy) return;
  throw new WorkerConfigError("TF_SYNC_BLOCK_GRACE_MS",
    `TF_SYNC_BLOCK_GRACE_MS (${v.syncBlockGraceMs}) must be greater than TF_LEASE_UNAVAILABLE_DETACH_MS ` +
    `(${v.leaseUnavailableDetachMs}) + POLL_INTERVAL_MS (${v.pollIntervalMs}) + TF_ROSTER_INTERVAL_MS ` +
    `(${v.rosterIntervalMs}) = ${remedy}; a shorter grace writes the row before the detach and re-attach ` +
    `that may clear it have run`);
}

// ── KEK loading: ONE implementation, in `@trafficflow/core`. ───────────────────
// The worker used to own a private `TF_KEK_V1`-only parser, and the API host had
// none — the two could silently disagree about the key that decrypts every mailbox
// credential. `@trafficflow/core/crypto` now owns the env contract (`TF_KEK_V1..Vn`,
// contiguous, highest active) and BOTH hosts import it; `apps/api-vercel` uses
// the same symbols. `kekFingerprintFromEnv` is re-exported under its historical name for the
// worker's config test, the one importer that still takes it from here.
export { kekFingerprintFromEnv };

/**
 * The worker's KeyProvider, or `undefined` when no `TF_KEK_V*` is configured — the
 * caller (`index.ts`) turns that into the loud "worker requires a KeyProvider" boot
 * failure unless a provider was injected. A MALFORMED KEK still throws here.
 */
export const keyProviderFromKekEnv: (env: NodeJS.ProcessEnv) => KeyProvider | undefined =
  keyProviderFromEnvOptional;

/**
 * The ring's three config fields, read together, and a refusal that the log can explain. The loader
 * throws a plain Error, which `worker_start_failed` reduces to its class (a boot failure's message is
 * the one most likely to carry a connection string), so a worker whose ring was wrong — a retired
 * version left set, a declaration with no key left — restarted without saying why. The loader's
 * refusals name variables and version numbers and never key material (`packages/core/src/crypto.ts`),
 * so its sentence travels as the remedy, logged beside `configVar`.
 */
function kekRingFrom(env: NodeJS.ProcessEnv): Pick<WorkerConfig, "keyProvider" | "kek" | "kekRetiredThrough"> {
  try {
    return {
      keyProvider: keyProviderFromKekEnv(env),
      kek: kekEnvIdentity(env),
      kekRetiredThrough: kekRetiredThroughFromEnv(env),
    };
  } catch (err) {
    throw new WorkerConfigError(
      "TF_KEK_V<n>", "the key ring in the environment is unusable",
      err instanceof Error ? err.message : "the key ring loader refused this environment",
    );
  }
}

/**
 * The mailbox selection implied by a config: THE SHARD, and nothing else. `config.accountId`
 * is deliberately not consulted — see the `accountId` note on `WorkerConfig`. A worker's
 * roster is always its shard's full duty, so there is no configuration in which a
 * registered account is silently served by nobody.
 */
export function selectionOf(config: WorkerConfig): MailboxSelection {
  return {
    shards: config.shards ?? DEFAULT_SHARDS,
    shardIndex: config.shardIndex ?? 0,
  };
}

/**
 * WHICH BUILD THIS IS. Moved to `./build-version.js` and re-exported here, so that
 * `sync.ts` can name the running build without dragging this module's `@trafficflow/core` barrel
 * into `apps/sidecar`'s import graph. The three-source order and the reason for it are in that
 * file; every existing importer of `buildVersionOf` is unaffected.
 */
export { buildIdentityOf, buildVersionOf };

/**
 * Why the build identity is unknown, or null. REPORTED, NEVER THROWN, and never folded into
 * `healthy` — and here the worker must NOT copy the API, which answers `/health` 503 for this. The
 * API's serverless platform does not gate a deployment on `/health`; the worker's DOES (the deploy
 * manifest's health-check path, and `health.ts`'s `evaluateHealth` header on why the bounds are
 * generous). A 503 over a missing LABEL would mean a worker that cannot say which build it is can never
 * be deployed — a bookkeeping gap turned into a refusal to ship the fix for the real incident. So this
 * rides in the JSON beside `version` and changes no verdict (`health-bounds.e2e.test.ts`: a snapshot
 * with `version: "dev"` and this set is still `healthy`).
 */
export const buildIdentityErrorOf = (
  environment: string,
  version: string,
  source: BuildIdentitySource = version === "dev" ? "none" : "file",
): string | null => {
  if (environment !== "production") return null;
  if (source === "none" || version === "dev") {
    return "no build identity: apps/worker/BUILD_VERSION is absent from this image " +
      "(the deploy script writes it) and neither RAILWAY_GIT_COMMIT_SHA nor TF_BUILD_VERSION is set";
  }
  // The arm that had to be added, and the incident that added it. A variable-sourced label is the
  // state this whole module was built to make impossible, and for ten days it was the state production
  // was ACTUALLY in while reporting no fault: the file never reached the image, the variable answered
  // in its place, and `version` named a commit the running image was never built from. The old rule
  // fired only on the literal string `dev`, so the fallback silently DEFEATED the detector it was
  // supposed to trigger — an absent label converted into a present, wrong one, the worse of the two.
  // Reported, never thrown, for the arm above's reason (the platform gates the deployment on this
  // endpoint). `version` still carries the variable's value (the operator's stated intent); what
  // changes is that the JSON no longer presents it as an identity read out of the artifact.
  if (source === "variable") {
    return "build identity came from TF_BUILD_VERSION, not from the image: " +
      "apps/worker/BUILD_VERSION is absent from this container, so `version` names whatever " +
      "the variable was last set to and may name a build this image was never built from";
  }
  return null;
};

/** The 5xx poll's block — see {@link WorkerConfig.signals}. Half a pair still builds it. */
function signalsFrom(env: NodeJS.ProcessEnv): PlatformSignalConfig | undefined {
  const token = env.TF_SIGNAL_VERCEL_TOKEN?.trim() || undefined;
  const team = env.TF_SIGNAL_VERCEL_TEAM_ID?.trim() || undefined;
  const railway = {
    RAILWAY_TOKEN: env.TF_SIGNAL_RAILWAY_TOKEN,
    RAILWAY_PROJECT_ID: env.TF_SIGNAL_RAILWAY_PROJECT_ID,
    RAILWAY_ENVIRONMENT_ID: env.TF_SIGNAL_RAILWAY_ENVIRONMENT_ID,
    RAILWAY_SERVICE_ID: env.TF_SIGNAL_RAILWAY_SERVICE_ID,
  };
  if (!token && !team && !Object.values(railway).some((value) => value?.trim())) return undefined;
  const activeSource = railwaySignalSource(railway.RAILWAY_SERVICE_ID);
  return {
    env: { VERCEL_TOKEN: token, VERCEL_TEAM_ID: team, VERCEL_SIGNAL_PROJECTS: env.TF_SIGNAL_PROJECTS, ...railway },
    ...(activeSource ? { activeSource } : {}),
    deliberate: env.TF_SIGNAL_SSE_OFF?.trim() === "1" ? [SSE_DISABLED_REFUSAL] : [],
  };
}

/**
 * `TF_API_CRON_URL` + `TF_API_CRON_SECRET` — both-or-neither, and the URL must parse as an
 * absolute http(s) origin. The states and the argument are on {@link WorkerConfig.apiCron};
 * what is enforced HERE is that a half-set pair refuses the boot by NAME instead of quietly
 * disarming the schedule, because "configured and silently not running" is the exact failure
 * this arm exists to replace. Error messages never include the values.
 */
/** `TF_HEALTH_SECRET` (at least 24 characters), else `TF_API_CRON_SECRET`, else none. */
function healthDetailSecretFrom(env: NodeJS.ProcessEnv): string | undefined {
  const own = env.TF_HEALTH_SECRET?.trim();
  if (own) {
    if (own.length < 24) throw new WorkerConfigError("TF_HEALTH_SECRET", "TF_HEALTH_SECRET must be at least 24 characters");
    return own;
  }
  return env.TF_API_CRON_SECRET?.trim() || undefined;
}

function apiCronFrom(env: NodeJS.ProcessEnv): { baseUrl: string; secret: string } | undefined {
  const url = env.TF_API_CRON_URL?.trim();
  const secret = env.TF_API_CRON_SECRET?.trim();
  if (!url && !secret) return undefined;
  if (!url || !secret) {
    const missing = url ? "TF_API_CRON_SECRET" : "TF_API_CRON_URL";
    throw new WorkerConfigError(missing,
      `${missing} is missing while its pair is set — TF_API_CRON_URL and TF_API_CRON_SECRET ` +
      "arm the API-cron schedule together (both or neither)");
  }
  let parsed: URL;
  try { parsed = new URL(url); } catch {
    throw new WorkerConfigError("TF_API_CRON_URL", "TF_API_CRON_URL must be an absolute http(s) URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new WorkerConfigError("TF_API_CRON_URL", "TF_API_CRON_URL must be an absolute http(s) URL");
  }
  // A BARE ORIGIN, refused otherwise — not normalized silently. A path would survive boot and
  // then malform every target (`https://host/base` + `/internal/…` → `/base/internal/…`, 404s
  // for ever, which the /health surface would at least show but nobody should have to read);
  // embedded credentials or a query are copy-paste accidents that must not ride every request.
  if (parsed.username !== "" || parsed.password !== "" || parsed.pathname !== "/"
    || parsed.search !== "" || parsed.hash !== "") {
    throw new WorkerConfigError("TF_API_CRON_URL",
      "TF_API_CRON_URL must be a bare origin (scheme://host[:port]) — no path, query, fragment or credentials");
  }
  // The bearer is a privileged credential and must not cross a public network unencrypted.
  // Plain http is allowed only where TLS is genuinely absent by design: loopback, and
  // single-label DNS hosts (a compose-internal service name like `api` has no dot; a public
  // host does). The IP-literal check comes FIRST, because "no dot" alone would wave a global
  // IPv6 literal through — `[2606:4700:4700::1111]` contains no dot and is not local (review
  // finding, watched red). An IPv6 literal is local only as the loopback itself; any IPv4
  // literal other than 127.0.0.1 carries dots and falls to the refusal below anyway.
  if (parsed.protocol === "http:") {
    const h = parsed.hostname;
    const ipv6Literal = h.includes(":");
    const local = h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1"
      || (!ipv6Literal && !h.includes("."));
    if (!local) {
      throw new WorkerConfigError("TF_API_CRON_URL",
        "TF_API_CRON_URL over plain http is allowed only for loopback or single-label " +
        "(compose-internal) hosts — a public endpoint must be https, or the bearer travels in cleartext");
    }
  }
  // `origin` rather than the raw string: one canonical spelling (no trailing slash, lowercased
  // host), so `${baseUrl}${route}` is well-formed by construction.
  return { baseUrl: parsed.origin, secret };
}

/**
 * The entitlements block — the same two variables and the same all-or-nothing rule the API host
 * validates, because a half-configured host would charge nobody while looking configured.
 *
 * Bare https origin, no path (the client appends `/v1/…`), no credentials, no query.
 */
function loadEntitlements(env: NodeJS.ProcessEnv): { url: string; secret: string } | null {
  const raw = (env.ENTITLEMENTS_URL ?? "").trim();
  if (raw === "") {
    // THE MANAGED MARKER. BILLING_PLANE_SECRET is the billing plane's bearer: the managed deploy sets
    // it and no self-host template or guide names it. Present at all (an emptied value included)
    // beside no ENTITLEMENTS_URL, this is a managed worker that would boot unmetered, AI included.
    if (env.BILLING_PLANE_SECRET !== undefined) {
      throw new WorkerConfigError("ENTITLEMENTS_URL",
        "BILLING_PLANE_SECRET is set without ENTITLEMENTS_URL — a worker beside the billing plane meters "
        + "every AI action through it, and without it would charge none",
        "set ENTITLEMENTS_URL to the entitlements program's origin, or unset BILLING_PLANE_SECRET on a self-hosted organizer");
    }
    return null;
  }
  const secret = (env.BILLING_PLANE_SECRET ?? "").trim();
  if (secret === "") {
    throw new WorkerConfigError("BILLING_PLANE_SECRET",
      "ENTITLEMENTS_URL is set without BILLING_PLANE_SECRET — the entitlements endpoints are the "
      + "entitlements program's own and its bearer is that secret");
  }
  let url: URL;
  try { url = new URL(raw); } catch {
    throw new WorkerConfigError("ENTITLEMENTS_URL", "ENTITLEMENTS_URL must be an absolute https URL");
  }
  if (url.protocol !== "https:") {
    throw new WorkerConfigError("ENTITLEMENTS_URL", "ENTITLEMENTS_URL must use https — the bearer rides every request");
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new WorkerConfigError("ENTITLEMENTS_URL",
      "ENTITLEMENTS_URL must be a bare origin with no path, query, fragment or credentials");
  }
  return { url: url.origin, secret };
}

/** The AI block through the server's own reader, its refusals as this process's config errors. */
function workerAiEnv(env: NodeJS.ProcessEnv): AiProviderEnv | null {
  try {
    return aiProviderEnv(env);
  } catch (e) {
    if (e instanceof AiProviderEnvError) throw new WorkerConfigError(e.configVar, e.message, e.remedy);
    throw e;
  }
}

/**
 * THE MANAGED LOCK. A worker beside an entitlements program charges credits priced against the
 * shipped Anthropic models, so it runs those or no AI at all: another provider, or another
 * model, is a self-host choice and is refused here by name rather than run behind a credit gate.
 */
function assertMeteredAi(entitlements: { url: string } | null, ai: AiProviderEnv | null): void {
  if (entitlements === null || ai === null) return;
  const why = "ENTITLEMENTS_URL is set, so this worker meters AI and runs the shipped Anthropic models only";
  if (ai.provider !== "anthropic") throw new WorkerConfigError("TF_AI_PROVIDER", `${why}: unset TF_AI_PROVIDER`);
  if (ai.classifyModel !== null) throw new WorkerConfigError("TF_AI_CLASSIFY_MODEL", `${why}: unset TF_AI_CLASSIFY_MODEL`);
  if (ai.draftModel !== null) throw new WorkerConfigError("TF_AI_DRAFT_MODEL", `${why}: unset TF_AI_DRAFT_MODEL`);
}

/**
 * `opts.log` is READ, not held: the composition roots rebuild their logger after this returns,
 * so the model client's `ai_call` lines go through whichever logger is current at the call.
 */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env, opts: { log?: () => Logger } = {},
): WorkerConfig {
  /* ONE DEFINITION, IMPORTED. This was a fourth copy of the same three-way fallback, and copies
     of it had already drifted: two repair commands read `TF_ENVIRONMENT`, a variable spelled
     nowhere else, so on any deployment that is not production they claimed the lease under a
     DIFFERENT organizer identity than the worker they were repairing for. `organizerEnvironment`
     is the only place this chain is written; `no-direct-environment-reads.test.ts` keeps it that
     way. */
  const environment = organizerEnvironment(env);
  const { version: buildVersion, source: buildVersionSource } = buildIdentityOf(env);
  const url = req(env, "DATABASE_URL_SESSION");
  // ONE definition, imported — not the same two regexes copied here "verbatim", which is
  // how both copies went stale together. On some hosted poolers the mode is a PORT (6543 = transaction),
  // and the legitimate session URL is itself a `pooler.` host, so the old hostname shape test
  // could neither reject the wrong URL nor accept the right one for the right reason.
  const poolerReason = transactionPoolerReason(url);
  if (poolerReason) {
    throw new WorkerConfigError("DATABASE_URL_SESSION", sessionUrlRejection(poolerReason));
  }
  // A managed provider's host is dialled with verified TLS; a URL asking for less is refused here, at load.
  const transportReason = pgTransportReason(url);
  if (transportReason) throw new WorkerConfigError("DATABASE_URL_SESSION", `DATABASE_URL_SESSION is unusable: ${transportReason}`);
  // env IMAP creds are optional now (bootstrap-only). Present ⇒ require the full set.
  const imap = env.IMAP_HOST ? {
    host: req(env, "IMAP_HOST"), port: Number(env.IMAP_PORT ?? 993), secure: env.IMAP_SECURE !== "false",
    user: req(env, "IMAP_USER"), pass: req(env, "IMAP_PASS"),
  } : undefined;
  const shards = optInt(env, "TF_SHARDS", DEFAULT_SHARDS);
  if (shards < 1) throw new WorkerConfigError("TF_SHARDS", "TF_SHARDS must be >= 1");
  const shardIndex = optInt(env, "TF_SHARD_INDEX", 0);
  if (shardIndex >= shards) {
    throw new WorkerConfigError("TF_SHARD_INDEX", `TF_SHARD_INDEX must be < TF_SHARDS (got ${shardIndex} of ${shards})`);
  }
  const meter = env.TF_WORKER_METER?.trim() || "0";
  if (meter !== "0" && meter !== "1") throw new WorkerConfigError("TF_WORKER_METER", "TF_WORKER_METER must be 0 or 1");
  const costLogMs = optInt(env, "TF_WORKER_COST_LOG_MS", 0);
  if (costLogMs && (costLogMs < 60_000 || costLogMs > 2_147_483_647)) {
    throw new WorkerConfigError("TF_WORKER_COST_LOG_MS", "TF_WORKER_COST_LOG_MS must be zero or a timer of at least 60000 ms");
  }
  const repeatLogMs = optInt(env, "TF_WORKER_REPEAT_LOG_MS", 0);
  const pollIntervalMs = pollIntervalMsFrom(env);
  const rosterIntervalMs = optInt(env, "TF_ROSTER_INTERVAL_MS", DEFAULT_ROSTER_INTERVAL_MS);
  const syncBlockGraceMs = syncBlockGraceMsFrom(env);
  const leaseUnavailableDetachMs = leaseUnavailableDetachMsFrom(env);
  assertGraceCoversItsRemedy({ syncBlockGraceMs, leaseUnavailableDetachMs, pollIntervalMs, rosterIntervalMs });
  const entitlements = loadEntitlements(env);
  const ai = workerAiEnv(env);
  assertMeteredAi(entitlements, ai);
  const blankRepair = blankRepairModeFrom(env.OHMAIL_BLANK_REPAIR);
  if (blankRepair === null) {
    throw new WorkerConfigError("OHMAIL_BLANK_REPAIR", "OHMAIL_BLANK_REPAIR must be off, dry or apply");
  }
  const ingestRuns = ingestRunsFrom(env.OHMAIL_INGEST_RUNS);
  if (ingestRuns === "invalid") {
    throw new WorkerConfigError("OHMAIL_INGEST_RUNS", "OHMAIL_INGEST_RUNS must be unset or off");
  }
  const ring = kekRingFrom(env);
  // Managed is the billing marker, the worker's one: a worker beside the billing plane is never
  // handed its own network, whatever OHCAL_ALLOW_PRIVATE says.
  const calendar = calendarConfigFrom(env, { managed: entitlements !== null });
  const searchPartsRefill = searchPartsRefillFrom(env.TF_SEARCH_PARTS_REFILL, { managed: entitlements !== null });
  if (searchPartsRefill === "invalid") {
    throw new WorkerConfigError("TF_SEARCH_PARTS_REFILL", "TF_SEARCH_PARTS_REFILL must be unset, 1 or 0");
  }
  return {
    blankRepair,
    ingestRuns,
    searchPartsRefill,
    databaseUrl: url,
    entitlements,
    calendar,
    // BOOTSTRAP-ONLY. It pairs with TF_MAILBOX_ID for the one-shot env-creds seed and
    // scopes the single-mailbox reconcile backstop; it can NOT shrink the worker's roster.
    accountId: env.TF_ACCOUNT_ID,
    mailboxId: env.TF_MAILBOX_ID,
    imap,
    smtp: env.SMTP_HOST ? {
      host: env.SMTP_HOST, port: Number(env.SMTP_PORT ?? 587), secure: env.SMTP_SECURE === "true",
      user: env.SMTP_USER, pass: env.SMTP_PASS,
    } : undefined,
    keyProvider: ring.keyProvider,
    // Read here so the deployed process cannot start without a decided policy, and read
    // from the API's own variable so the two cannot disagree about one operator's network.
    dialHostGuard: dialHostGuardFromEnv(env),
    kek: ring.kek,
    kekRetiredThrough: ring.kekRetiredThrough,
    pollIntervalMs,
    ...quietConfigFrom(env),
    ...folderWatchConfigFrom(env),
    folderSkip: folderSkipFrom(env),
    meter: meter === "1", costLogMs, repeatLogMs,
    imapIdle: env.TF_IMAP_IDLE?.trim() !== "0",
    gateReturn: gateReturnFrom(env),
    sentDomain: env.TF_SENT_DOMAIN ?? "trafficflow.ch",
    maxMailboxes: optInt(env, "TF_MAX_MAILBOXES", DEFAULT_MAX_MAILBOXES),
    cycleLanes: cycleLanesFrom(env),
    attachConcurrency: attachConcurrencyFrom(env),
    shards,
    shardIndex,
    healthPort: optInt(env, "PORT", DEFAULT_HEALTH_PORT),
    standbyRetryMs: standbyRetryMsFrom(env),
    servingNothingMaxMs: servingNothingMaxMsFrom(env),
    rosterIntervalMs,
    lockHeartbeatMs: lockHeartbeatMsFrom(env),
    syncBlockGraceMs,
    leaseUnavailableDetachMs,
    mailboxRetryMs: optInt(env, "TF_MAILBOX_RETRY_MS", DEFAULT_MAILBOX_RETRY_MS),
    maxSyncFailures: optInt(env, "TF_MAX_SYNC_FAILURES", DEFAULT_MAX_SYNC_FAILURES),
    // Exchange/M365 OAuth2 — the ENV BOOTSTRAP for the application registration. The authority is the
    // `oauth_provider_config` row when there is one; these values are what a deployment with no row (or
    // an operator locked out of the console) falls back to, and `resolveOAuthProviderConfig` owns that
    // precedence for BOTH this process and the API. Read through `msOAuthEnv`, which is what the API
    // host calls, so the two accept exactly the same variable names — including the `MICROSOFT_*`
    // aliases (a worker accepting only `MS_OAUTH_CLIENT_SECRET` while the API accepts
    // `MICROSOFT_CLIENT_SECRET` is split-brain through spelling). All default to empty; the token
    // client names the one missing only when an oauth mailbox needs it. NOT validated here — an unset
    // value is legitimate on a password-only deployment.
    googleMail: googleMailClientFrom(env),
    msOAuth: {
      ...msOAuthEnv(env as Record<string, string | undefined>),
      tenant: msOAuthEnv(env as Record<string, string | undefined>).tenant || "common",
    },
    // The PUBLIC client, read through the same one reader the API host calls (`msDeviceEnv`), so
    // the two cannot accept different spellings — the `msOAuthEnv` rule applied to the second
    // registration. `null` becomes an absent field: a worker with no public client is the ordinary
    // case, and the refusal for a device mailbox that arrives anyway is named at token time.
    ...(msDeviceEnv(env as Record<string, string | undefined>)
      ? { msDevice: msDeviceEnv(env as Record<string, string | undefined>)! }
      : {}),
    instanceId: instanceIdFrom(env),
    environment,
    buildVersion,
    buildError: buildIdentityErrorOf(environment, buildVersion, buildVersionSource),
    organizer: {
      /* THROUGH THE ONE FUNCTION, and always set rather than spread in when present.
         This read the override with a TRUTHY test while `resolveCloudInstallId` rejects one that
         is only whitespace — so `TF_ORGANIZER_INSTALL_ID=" "` made the worker claim mailboxes as
         `" "` while the API tier and both repair commands identified as `ohmail-cloud:<env>`.
         Two identities in one fleet is the failure the id was added to prevent: live-twin
         detection compares the wrong one, the release refuses, and the claim removal — which
         matches on the id — finds nothing to remove.
         Setting it unconditionally also retires three `?? cloudInstallId(...)` fallbacks that
         each re-derived the identity at their own call site. */
      installId: resolveCloudInstallId(env),
      // How this deployment names itself in somebody's mailbox. `organizer.displayName` has been TYPED
      // since the lease landed and was never read from the environment, so `leaseSelfFor` fell through
      // to `CLOUD_DISPLAY_NAME` — and every self-hosted deployment wrote "ohmail Cloud" into its
      // customers' `ohmail/_meta` and onto the reader banner of every install they own: a person
      // running their own server was told a service they are not a customer of had taken their mailbox.
      // Read here and DEFAULTED FROM THE ORIGIN rather than left empty: an operator who sets nothing
      // gets the host they deployed (`mail.example.com`), true and recognisable, not a false brand
      // name (`deploy/selfhost` sets `TF_ORGANIZER_DISPLAY_NAME` from `OHMAIL_ORIGIN` so it is visible
      // in the compose file). The value ends up in an RFC822 header, so it is bounded at the write site.
      ...(organizerDisplayNameFrom(env) ? { displayName: organizerDisplayNameFrom(env)! } : {}),
      ...(env.TF_LEASE_STALE_MS ? { staleAfterMs: optInt(env, "TF_LEASE_STALE_MS", 0) } : {}),
      ...(env.TF_PROFILE_FLUSH_MS ? { profileFlushIntervalMs: optInt(env, "TF_PROFILE_FLUSH_MS", 0) } : {}),
      profileTidy: profileTidyFrom(env),
      leaseResidue: leaseResidueFrom(env),
    },
    alertWebhookUrl: env.TF_ALERT_WEBHOOK_URL,
    alertEmail: env.TF_ALERT_EMAIL,
    alertTelegramBotToken: env.TF_ALERT_TELEGRAM_BOT_TOKEN,
    alertTelegramChatId: env.TF_ALERT_TELEGRAM_CHAT_ID,
    mailFrom: env.MAIL_FROM,
    adminUrl: env.TF_ADMIN_URL,
    resendApiKey: env.RESEND_API_KEY,
    alertIntervalMs: optInt(env, "TF_ALERT_INTERVAL_MS", DEFAULT_ALERT_INTERVAL_MS),
    alertHeartbeatUrl: env.TF_ALERT_HEARTBEAT_URL,
    apiCron: apiCronFrom(env),
    signals: signalsFrom(env),
    healthDetailSecret: healthDetailSecretFrom(env),
    ...loadAttachmentStagingConfig(env),
    aiProvider: ai?.provider ?? null,
    aiEndpoint: aiBootFields(ai).aiEndpoint ?? null,
    ...loadAiPorts(ai, env, opts.log),
  };
}

/**
 * The organizer's `ai_provider_configured` line: the provider, whether its address is the default,
 * and whether this worker meters. A worker beside the billing plane refuses to boot without
 * ENTITLEMENTS_URL (`loadEntitlements`); the line states the meter either way, and a deploy reads it.
 */
export function aiProviderLine(
  config: Pick<WorkerConfig, "aiProvider" | "aiEndpoint" | "entitlements">,
): { kind: AiProvider | "none"; aiEndpoint?: "default" | "custom"; metered: boolean } {
  return {
    kind: config.aiProvider ?? "none",
    ...(config.aiEndpoint ? { aiEndpoint: config.aiEndpoint } : {}),
    metered: config.entitlements != null,
  };
}

/** The staging store this worker sweeps — the API host's `StorageConfig`, kind for kind. */
type WorkerStagingStorage =
  | { kind: "supabase"; url: string; serviceKey: string; bucket: string }
  | { kind: "s3"; endpoint: string; region: string; accessKeyId: string; secretAccessKey: string; bucket: string };

/**
 * The staging store's variables, spelled exactly as the API host spells them — the `msOAuthEnv` rule
 * for the bucket. Two hosts accepting different names for one bucket is split-brain through spelling:
 * the API would mint grants into a bucket the worker never sweeps. Three shapes, and the asymmetry is
 * deliberate: kind-less LEGACY (the SUPABASE trio with no `TF_STORAGE_KIND`) keeps its DEPLOYED
 * semantics (all-or-nothing detection, a malformed URL degrades to "no staging"); an EXPLICIT KIND
 * refuses a partial or malformed block instead of degrading, because "somebody configured this and got
 * it wrong" is the only reading and a silent no-sweep is the unbounded-bucket failure; and `S3_*`
 * with NO kind refuses (there is no legacy s3 shape, so that state is always a configuration error).
 */
function loadAttachmentStagingConfig(
  env: NodeJS.ProcessEnv,
): Pick<WorkerConfig, "attachmentStaging"> {
  const t = (k: string): string => (env[k] ?? "").trim();
  const kind = t("TF_STORAGE_KIND");

  const S3_VARS = ["S3_ENDPOINT", "S3_REGION", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_BUCKET"] as const;

  if (kind === "") {
    const strayS3 = S3_VARS.filter((v) => t(v) !== "");
    if (strayS3.length > 0) {
      throw new Error(
        `storage variables are set but TF_STORAGE_KIND is not (set it to "supabase" or "s3"): ${strayS3.join(", ")}`,
      );
    }
    // The legacy managed shape, byte for byte: silent degradation, never a refusal.
    const url = t("SUPABASE_URL").replace(/\/+$/, "");
    const serviceKey = t("SUPABASE_SERVICE_ROLE_KEY");
    const bucket = t("TF_ATTACHMENT_STAGING_BUCKET");
    if (!url || !serviceKey || !bucket) return {};
    if (!/^https:\/\/[^/?#]+$/.test(url)) return {};
    return { attachmentStaging: { kind: "supabase", url, serviceKey, bucket } };
  }

  const requireAll = (vars: readonly string[]): void => {
    const missing = vars.filter((v) => t(v) === "");
    if (missing.length > 0) {
      throw new Error(`TF_STORAGE_KIND=${kind} needs all of ${vars.join(", ")} — missing: ${missing.join(", ")}`);
    }
  };

  if (kind === "supabase") {
    requireAll(["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "TF_ATTACHMENT_STAGING_BUCKET"]);
    const url = t("SUPABASE_URL").replace(/\/+$/, "");
    if (!/^https:\/\/[^/?#]+$/.test(url)) throw new Error("SUPABASE_URL must be a bare https origin");
    return {
      attachmentStaging: {
        kind: "supabase", url,
        serviceKey: t("SUPABASE_SERVICE_ROLE_KEY"),
        bucket: t("TF_ATTACHMENT_STAGING_BUCKET"),
      },
    };
  }

  if (kind === "s3") {
    requireAll(S3_VARS);
    // Same boot-time endpoint validation as the API host, same reason restated for the sweep:
    // the client is a local signer, so a malformed endpoint would construct fine and then fail
    // every DELETE — a sweep that runs hourly and removes nothing.
    const endpoint = t("S3_ENDPOINT");
    let endpointUrl: URL | null = null;
    try {
      endpointUrl = new URL(endpoint);
    } catch { /* refused below */ }
    if (!endpointUrl || (endpointUrl.protocol !== "http:" && endpointUrl.protocol !== "https:")
      || endpointUrl.hostname === "") {
      throw new Error("S3_ENDPOINT must be an absolute http(s) URL, e.g. http://rustfs:9000");
    }
    return {
      attachmentStaging: {
        kind: "s3", endpoint,
        region: t("S3_REGION"),
        accessKeyId: t("S3_ACCESS_KEY_ID"),
        secretAccessKey: t("S3_SECRET_ACCESS_KEY"),
        bucket: t("S3_BUCKET"),
      },
    };
  }

  throw new Error('TF_STORAGE_KIND must be "supabase" or "s3" (or unset for no object storage)');
}

/**
 * The AI block — the ports, or none, from one choice (`aiProviderEnv`). The model calls are not
 * independently useful (classify without draft is a router that cannot answer, draft without classify
 * an assistant on a mailbox nobody sorted), the plan card sells "AI actions" as one allowance, and the
 * ledger meters them through one gate — so "which of them is on" was never a deployment decision
 * anybody should make by accident. A bad key is a REFUSAL TO BOOT, not a degradation: ABSENT is a
 * legitimate deployment (a preview, the desktop engine) and yields `{}`, while PRESENT BUT MALFORMED is
 * invisible — every classify would throw, the breaker would degrade to rules-only, and the deployment
 * would look healthy while selling an AI product that never runs. The reader names the variable.
 */
/**
 * The classifier's per-ATTEMPT deadline. Read here rather than inlined at the client so the claim
 * TTL can be sized against the same number: `AI_CLAIM_TTL_MS` was once set against this value
 * MISTAKEN for a whole-call ceiling, and a lease shorter than the call it covers hands a live
 * holder's work to a second caller who then buys a second provider call for one credit.
 * `classifyCallCeilingMs` turns it into the real bound, and this app's own test suite asserts the
 * two stay ordered: raising the timeout past the claim's lifetime fails there rather than in
 * production billing.
 */
export const AI_CLASSIFY_TIMEOUT_MS_DEFAULT = 30_000;

/**
 * The WORST-CASE wall time one worker classification can take, from this deployment's own
 * configuration — every attempt at its full deadline plus every honoured `retry-after`.
 *
 * `maxRetries` is deliberately absent from the client construction below, so the client's default
 * applies and `callCeilingMs` uses the same default. Passing it here explicitly would create a
 * second place for the two to disagree, which is the shape of the defect this exists to prevent.
 */
export function classifyCallCeilingMs(env: NodeJS.ProcessEnv): number {
  return callCeilingMs({ timeoutMs: optInt(env, "TF_AI_TIMEOUT_MS", AI_CLASSIFY_TIMEOUT_MS_DEFAULT) });
}

/**
 * THE USAGE RELAY: the process-level `onUsage`, and the reader of what the per-call hooks claimed.
 *
 * It writes every call's `ai_call` line, which carries the provider's `request-id`. Once armed,
 * only beside a real entitlements port, it also warns `ai_call_unattributed` for a report no
 * per-call hook claimed. The client fires a call's own hook first and on the same object, so a
 * claimed report is in the set by the time this runs. An unarmed relay never warns: an unmetered
 * host attributes and records nothing. The logger is read lazily, since it is rebuilt after boot.
 */
export interface AiUsageRelay {
  /** The `onUsage` handed to the client at construction. Never throws. */
  readonly onUsage: (report: AnthropicCallReport) => void;
  /** A per-call hook that claims its report, then hands it to `fn`. */
  hook(fn: (report: AnthropicCallReport) => void): (report: AnthropicCallReport) => void;
  /** Warn on every unclaimed report from here on. */
  arm(): void;
}

/** Each concurrent classifier call sees only its own final transport report. */
export interface ClassifierCallReport {
  status?: number | null;
  billed?: boolean;
}

export interface WorkerClassifier extends ClassifierPort {
  readonly providerCalls?: AsyncLocalStorage<ClassifierCallReport>;
}

function makeAiUsageRelay(providerCalls: NonNullable<WorkerClassifier["providerCalls"]>, log?: () => Logger): AiUsageRelay {
  const claimed = new WeakSet<AnthropicCallReport>();
  let armed = false;
  return {
    onUsage(report) {
      const call = providerCalls.getStore();
      if (call && report.attempts > 0) {
        call.status = report.status;
        // The transport can report paid usage before the classifier rejects an unusable answer.
        call.billed ||= (report.costMicroUsd ?? 0) > 0 || (report.inputTokens ?? 0) > 0
          || (report.outputTokens ?? 0) > 0 || (report.cacheReadTokens ?? 0) > 0 || (report.cacheWriteTokens ?? 0) > 0;
      }
      const l = log?.();
      l?.info("ai_call", { ...report });
      if (armed && !claimed.has(report)) {
        l?.warn("ai_call_unattributed", { model: report.model, requestId: report.requestId });
      }
    },
    hook(fn) {
      return (report) => { claimed.add(report); fn(report); };
    },
    arm() { armed = true; },
  };
}

function loadAiPorts(
  ai: AiProviderEnv | null,
  env: NodeJS.ProcessEnv,
  log?: () => Logger,
): Pick<WorkerConfig, "classifier" | "drafter" | "proposer" | "aiUsage"> {
  if (ai === null) return {};
  const providerCalls = new AsyncLocalStorage<ClassifierCallReport>();
  const aiUsage = makeAiUsageRelay(providerCalls, log);
  // A hung model call blocks the worker's SERIAL cycle queue, and therefore every other
  // mailbox in this process — so the per-attempt deadline here is a liveness property of the
  // whole worker, not a per-request nicety. Two retries at 30 s bounds one classify at ~90 s
  // plus backoff, and the circuit opens after two of those.
  const timeoutMs = optInt(env, "TF_AI_TIMEOUT_MS", AI_CLASSIFY_TIMEOUT_MS_DEFAULT);
  if (ai.provider !== "anthropic") {
    // A self-hosted operator's model: its desktop transport as two ports, and no proposer —
    // `unconfiguredProposer` runs the cron cleanly, as on the desktop. One call, no retry.
    const { classifier, drafter } = portsOf(transportFor(ai, { fetchImpl: fetch, timeoutMs, onUsage: aiUsage.onUsage }));
    return { classifier: { ...classifier, providerCalls }, drafter, aiUsage };
  }
  const client = makeAnthropicClient({
    apiKey: ai.apiKey,
    // The base URL decides where the API key and the reader's mail go, so it is gated by the
    // repository's address rules — in the reader and again inside `makeAnthropicClient`; a wrong
    // value fails this boot. `TF_AI_ALLOW_PRIVATE` is `=== "1"` exactly, like the push switch.
    baseUrl: ai.baseUrl ?? undefined,
    allowPrivateBaseUrl: ai.allowPrivate,
    timeoutMs,
    // `onUsage`, NOT `log`: the relay writes the `ai_call` line and says which calls no per-call
    // hook attributed. Usage itself leaves by those hooks, on a release or through the buffer.
    onUsage: aiUsage.onUsage,
  });
  return {
    classifier: {
      ...makeHaikuClassifier({ client, ...(ai.classifyModel ? { model: ai.classifyModel } : {}) }),
      providerCalls,
    },
    drafter: makeSonnetDrafter(client, ai.draftModel ? { model: ai.draftModel } : {}),
    proposer: makeOpusProposer(client),
    aiUsage,
  };
}

/**
 * A stable-per-process identity for logs and for the heartbeat row.
 *
 * The platform-injected `RAILWAY_REPLICA_ID` first (it survives a restart of the same replica and is what
 * the platform's dashboard shows), then the container hostname, then a random suffix. The last fallback
 * matters more than it looks: during a rolling deploy two instances exist, and two beats
 * written under the identity `"unknown"` are indistinguishable — which would make the one
 * genuinely useful line ("who is the leader right now") a coin flip.
 */
/**
 * The organizer display name for THIS deployment: the operator's own, or the origin's host. Empty and
 * whitespace-only are treated as unset (an operator who exported the variable with no value meant "use
 * the default", not "call me the empty string"), and CR/LF are stripped here as well as at the write
 * site, because a configuration value that can inject an RFC822 header is worth refusing twice. Returns
 * `undefined` when neither source has anything, which leaves `CLOUD_DISPLAY_NAME` — the right answer
 * for the hosted deployment and the only one it is true of.
 */
/** `TF_PROFILE_TIDY`, refused at boot unless it names one of the two modes. */
export function profileTidyFrom(env: NodeJS.ProcessEnv): "remove" | "count" {
  const v = env.TF_PROFILE_TIDY?.trim();
  if (v === undefined || v === "") return "remove";
  if (v === "remove" || v === "count") return v;
  throw new Error(`TF_PROFILE_TIDY=${JSON.stringify(v)} is neither "remove" nor "count"`);
}

/** `TF_LEASE_RESIDUE`, refused at boot unless it names one of the two modes. */
export function leaseResidueFrom(env: NodeJS.ProcessEnv): "remove" | "count" {
  const v = env.TF_LEASE_RESIDUE?.trim();
  if (v === undefined || v === "") return "remove";
  if (v === "remove" || v === "count") return v;
  throw new Error(`TF_LEASE_RESIDUE=${JSON.stringify(v)} is neither "remove" nor "count"`);
}

export function organizerDisplayNameFrom(env: NodeJS.ProcessEnv): string | undefined {
  const explicit = (env.TF_ORGANIZER_DISPLAY_NAME ?? "").replace(/[\r\n]+/g, " ").trim();
  if (explicit !== "") return explicit.slice(0, 120);
  const origin = (env.OHMAIL_ORIGIN ?? env.TF_PUBLIC_ORIGIN ?? "").trim();
  if (origin === "") return undefined;
  try {
    const host = new URL(origin).host;
    return host === "" ? undefined : host.slice(0, 120);
  } catch {
    // Not a URL. An operator may have written a bare host, which is exactly what we want anyway.
    const bare = origin.replace(/[\r\n]+/g, " ").trim();
    return bare === "" ? undefined : bare.slice(0, 120);
  }
}

export function instanceIdFrom(env: NodeJS.ProcessEnv = process.env): string {
  const railway = env.RAILWAY_REPLICA_ID ?? env.RAILWAY_DEPLOYMENT_ID;
  if (railway && railway.trim() !== "") return railway.trim().slice(0, 64);
  try {
    const host = hostname();
    if (host && host.trim() !== "") return host.trim().slice(0, 64);
  } catch { /* no hostname in this sandbox — fall through */ }
  return `worker-${Math.random().toString(36).slice(2, 10)}`;
}
