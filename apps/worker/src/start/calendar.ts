import { byReason } from "../cost-meter.js";
/**
 * THE CALENDAR'S PASSES ON THE WORKER'S OWN CLOCK. A bell of their own (the doorbell's shape: the
 * change log's ring and a floor timer), off the serialized queue that carries the mail's cycle, so
 * that no woken mailbox waits on a calendar call and no calendar call waits on a mailbox. A ring
 * only reads the roster and queues what is due; bounded lanes run the turns, each of which holds a
 * database connection for one short store transaction at a time and never across a provider's call.
 *
 * Composed here and nowhere else: the providers (with the deployment's address policy, the lookup
 * of names and the one zone source), the registrations, and the notices. With the calendar off
 * (`config.calendar` null) nothing is made and no timer runs.
 */
import { randomInt } from "node:crypto";
export { calendarSwitchHealth } from "@ohmail/cal-core";
import { intlZones } from "@ohmail/cal-core";
import { MS_GRAPH_BASE, makeCalendarProviders, type ProviderWord } from "@ohmail/cal-providers";
import type { Logger } from "@trafficflow/core";
import { nodeHostResolver } from "@trafficflow/core/net";
import type { Tx } from "@trafficflow/db";
import { calendarSyncPass, calendarTurnFailed } from "@ohmail/organizer/calendar-sync-pass";
import {
  calendarPool, connectionsOwingWrites, loadDueConnections, newCalendarSyncMemory, parkConnection, CALENDAR_LANES, CALENDAR_RING_GAP_MS,
  CALENDAR_RING_SETTLE_MS, CALENDAR_TICK_MS, CalendarTurnOverdue, OFF_RECHECK_MS, RETRY_CEILING_MS, ROSTER_EXCEPT_MAX, ROSTER_LIMIT,
  TURN_HARD_MS, TURN_MS, doublingWait,
  type CalendarSyncDeps, type CalendarSyncOutcome, type DueConnection,
} from "@ohmail/organizer/calendar-sync";
import { calendarNoticeCoverage, calendarNoticesPass } from "../calendar-notices.js";
import { calendarWriteDrain } from "@ohmail/organizer/calendar/write-drain";
import type { WorkerCalendarConfig } from "../config.js";
import { accountShardFilter } from "../mailboxes.js";
import { startSyncKickBell, type SyncKickBell } from "../sync-kick.js";
import type { WorkerScope } from "./scope.js";

/** What the runner is handed: everything it does to the world goes through these. */
export interface CalendarRunnerDeps {
  /** The connections due now, in the roster's order, without those named in `except`. */
  readonly roster: (now: Date, except: readonly string[], prefer?: readonly string[]) => Promise<DueConnection[]>;
  /** One connection's turn. Its signal ends with the worker's stop, or with `CalendarTurnOverdue` at the turn's bound. */
  readonly turn: (c: DueConnection, signal: AbortSignal, mode: "save" | "read", yieldAsked: () => boolean, saveTurnMs: number) => Promise<CalendarSyncOutcome>;
  /** A turn threw: its word and its wait said on the row. Answers when the row is asked again, `null` where nothing was written. */
  readonly failed?: (c: DueConnection, err: unknown) => Promise<number | null>;
  /** The accounts among these that are parked, where a reader is composed. */
  readonly parked?: (accountIds: readonly string[], now: Date) => Promise<ReadonlySet<string>>;
  /** A parked account's connection: looked at again later, never dialled now. */
  readonly park?: (c: DueConnection, until: Date) => Promise<void>;
  readonly lanes?: number;
  readonly readLanes?: number;
  readonly saveLanes?: number;
  readonly saveTurnMs?: number;
  readonly shadow?: boolean;
  /**
   * Which of these connections, all of one account, owe their provider a write now, each with a word that changes
   * when what it owes does. Asked once for a ring about each connection held or due, with the save lane on or
   * shadowed: the ring's second look asks only about one the first did not see. Not said, or unread: nobody.
   */
  readonly owed?: (accountId: string, connectionIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  readonly floorMs: number;
  readonly gapMs: number;
  /**
   * A read a ring starts waits this long before it reads the roster (`CALENDAR_RING_SETTLE_MS` as the
   * worker composes it): a press rings at its act's commit, and its wake commits just after. Not said: at once.
   */
  readonly settleMs?: number;
  /** No turn outlasts this (`TURN_HARD_MS` where it is not said). */
  readonly turnHardMs?: number;
  /** A turn with more to read that took longer than this waits as long before it queues again (`TURN_MS`). */
  readonly turnMs?: number;
  readonly source?: { subscribeAll(onWake: (accountId: string, seq: bigint) => void): () => void };
  readonly isStopped: () => boolean;
  readonly now: () => number;
  readonly log: Logger;
}

const CALENDAR_SCAN_STALL_MS = 120_000;
/** Accounts asked in one roster read which of their connections owe a write; a ring names one account. */
const OWED_ACCOUNTS_PER_READ = 64;

export interface CalendarRunner {
  readonly lanes: { readonly readLanes: number; readonly saveLanes: number; readonly shadow: boolean };
  /** Read the roster soon: the floor's tick, or a ring. */
  ring(): void;
  /** Stop ringing and end every turn at its next step; nothing new starts. */
  stop(): void;
  /** Resolves once no turn is in flight. */
  settled(): Promise<void>;
  /** Roster scan health and its last successful scan, from memory. */
  progress(): { stalled: boolean; databaseFault: boolean; lastSettledAt: number | null };
  /** Turns running and connections waiting, from memory. */
  load(): { readonly running: number; readonly queued: number; readonly saveQueued?: number; readonly saveRunning?: number };
}

/**
 * The bell, the queue and the lanes. A connection is in the queue once at most; a turn that ended
 * with more to read joins the back of it at once, behind the others, and every other turn leaves
 * it to the row's `next_poll_at`.
 *
 * No turn holds a lane for ever: each has a bound of its own, at which its signal ends and the
 * next connection is read. A turn with more to read that ran long waits as long before it queues
 * again, so one slow host takes the lane at most every other time.
 *
 * A turn that threw, or found its connection gone, waits in memory, doubling; a thrown one is also
 * said on its row where the store takes it. The roster is told which connections wait here, so
 * rows that cannot run never fill its cut and hide the ones that can.
 *
 * With the save lane on, a ring says only that something of the account changed: a mail arrived, a
 * page this very read stored. The store is asked which of the account's connections owe a write,
 * and only those step aside for a save turn, once for what they owe; a read that stepped aside
 * goes back to its place in the queue.
 */
export function startCalendarRunner(deps: CalendarRunnerDeps): CalendarRunner {
  type Lane = "read" | "save";
  /** `place`: the connection's number in the line of reads, kept through a save turn so that it is read in its turn. */
  type Entry = { c: DueConnection; at: number; lane: Lane; place: number; requested?: number };
  const queues: Record<Lane, Entry[]> = { read: [], save: [] };
  const active = new Map<string, Entry>();
  const limits = { read: deps.readLanes ?? deps.lanes ?? 1, save: deps.saveLanes ?? 0 };
  const enabled = limits.save > 0;
  const watching = enabled || deps.shadow;
  const running = { read: 0, save: 0 };
  const rung = new Set<string>();
  const owed = new Map<string, number>();
  /** What each connection owed when it was last sent to a save turn: the same debt does not send it again. */
  const sentFor = new Map<string, string>();
  /**
   * The connections the scan under way has asked the store about, by account. A ring looks twice; its second look
   * asks only about a connection the first did not see. A ring of the account forgets it: the press may owe more.
   */
  const answered = new Map<string, Set<string>>();
  /** The loop detector: each connection's turns in its running minute, said on the lane's line. */
  const turnsOf = new Map<string, { from: number; n: number }>();
  /** Each provider's throttled answers of the last minute, by account: one account's connections are one voice. */
  const throttles = new Map<string, Map<string, { at: number; until: number }>>();
  const resuming = new Map<string, number>();
  const paused = new Map<string, number>();
  const alarms = new Map<string, ReturnType<typeof setTimeout>>();
  const held = new Set<string>();
  /** `rest`: the wait of a read that ran long, which holds the next read and never a save. */
  const cooling = new Map<string, { until: number; failures: number; rest?: DueConnection }>();
  const inflight = new Set<Promise<void>>();
  const ended = new AbortController();
  const hardMs = deps.turnHardMs ?? TURN_HARD_MS;
  const turnMs = deps.turnMs ?? TURN_MS;
  let scanDueAt = deps.now() + deps.floorMs;
  let lastSettledAt: number | null = null;
  let scanFailedAt: number | null = null;
  let stopped = false;
  const off = (): boolean => stopped || deps.isStopped();

  let joined = 0;
  function enqueue(c: DueConnection, lane: Lane, at = deps.now(), first = false, place?: number) {
    const entry: Entry = { c, lane, at, place: place ?? ++joined };
    const queue = queues[lane];
    // A read back from a save turn stands ahead of every read that joined after it.
    const behind = lane === "read" && place !== undefined ? queue.findIndex((other) => other.place > place) : -1;
    if (first) queue.unshift(entry);
    else if (behind >= 0) queue.splice(behind, 0, entry);
    else queue.push(entry);
  }

  function countTurn(id: string, now: number): number {
    const minute = turnsOf.get(id);
    if (minute !== undefined && now - minute.from < 60_000) return ++minute.n;
    turnsOf.delete(id);
    turnsOf.set(id, { from: now, n: 1 });
    if (turnsOf.size > ROSTER_EXCEPT_MAX) turnsOf.delete(turnsOf.keys().next().value!);
    return 1;
  }

  function throttle(c: DueConnection, until: number) {
    const kind = c.provider;
    if (kind !== "google" && kind !== "microsoft") return;
    const now = deps.now();
    const recent = throttles.get(kind) ?? new Map<string, { at: number; until: number }>();
    throttles.set(kind, recent);
    for (const [id, hit] of recent) if (now - hit.at > 60_000) recent.delete(id);
    // The connection itself already waits (its own answer said until when). The provider is paused for everyone
    // only on the word of three different accounts inside the minute.
    recent.set(c.accountId, { at: now, until: Math.max(until, recent.get(c.accountId)?.until ?? 0) });
    if (recent.size < 3 && !paused.has(kind)) return;
    const resume = Math.min(now + 300_000, Math.max(now + 30_000, paused.get(kind) ?? 0,
      ...Array.from(recent.values(), hit => hit.until)));
    paused.set(kind, resume);
    clearTimeout(alarms.get(kind));
    alarms.set(kind, setTimeout(() => {
      paused.delete(kind);
      resuming.set(kind, deps.now());
      alarms.delete(kind);
      recent.clear();
      pump();
    }, resume - now));
  }

  function take(lane: Lane): Entry | undefined {
    const queue = queues[lane];
    if (!enabled) return queue.shift();
    const now = deps.now();
    let fallback = -1;
    for (const [i, entry] of queue.entries()) {
      const { c } = entry;
      if (paused.has(c.provider)) continue;
      const resumedAt = resuming.get(c.provider);
      if (lane === "read" && resumedAt !== undefined) {
        if (queues.save.some(other => other.c.provider === c.provider && other.at <= resumedAt)) continue;
        resuming.delete(c.provider);
      }
      if (limits[lane] > 1 && now - entry.at < 60_000 &&
        [...active.values()].some(other => other.lane === lane && other.c.accountId === c.accountId)) {
        if (fallback < 0) fallback = i;
        continue;
      }
      return queue.splice(i, 1)[0];
    }
    return fallback < 0 ? undefined : queue.splice(fallback, 1)[0];
  }

  function pump() {
    for (const lane of ["save", "read"] as const) {
      while (!off() && running[lane] < limits[lane]) {
        const entry = take(lane);
        if (!entry) break;
        running[lane]++;
        active.set(entry.c.id, entry);
        const p = byReason("calendar.turn", () => turnOf(entry)).finally(() => {
          running[lane]--;
          inflight.delete(p);
          pump();
        });
        inflight.add(p);
      }
    }
  }

  const turnOf = async (entry: Entry): Promise<void> => {
    const { c, lane } = entry;
    let again: Lane | undefined;
    const began = deps.now();
    if (enabled) deps.log.info("calendar_lane", { lane, waitMs: began - entry.at, kind: c.provider, turns: countTurn(c.id, began) });
    // The turn's own bound: its signal ends with the worker's stop, or when its time has run out.
    const overdue = new AbortController();
    const timer = setTimeout(() => overdue.abort(new CalendarTurnOverdue()), hardMs);
    try {
      const outcome = await deps.turn(c, AbortSignal.any([ended.signal, overdue.signal]), lane, () => entry.requested !== undefined, deps.saveTurnMs ?? 5000);
      // A connection the roster listed and its own binding did not find writes nothing; it is not asked every tick.
      // A read's rest outlasts a save turn that ran beside it: only the next read ends it.
      const rest = lane === "save" ? cooling.get(c.id) : undefined;
      if (outcome.kind === "gone") {
        const failures = (cooling.get(c.id)?.failures ?? 0) + 1;
        cooling.set(c.id, { until: deps.now() + doublingWait(failures), failures });
      } else if (rest?.rest === undefined || rest.until <= deps.now()) {
        cooling.delete(c.id);
      }
      if (enabled && !off() && outcome.kind === "backed_off" && outcome.wakes !== true) {
        cooling.set(c.id, { until: outcome.untilMs, failures: 0 });
        if (outcome.word === "throttled") throttle(c, outcome.untilMs);
      }
      if (outcome.kind === "synced" && !off()) {
        const next = outcome.writesOwedAt;
        if (watching) {
          owed.delete(c.id);
          if (next != null) {
            owed.set(c.id, next);
            if (owed.size > ROSTER_EXCEPT_MAX) owed.delete(owed.keys().next().value!);
          }
        }
        const used = deps.now() - began;
        // A read with more to read that ran long rests as long before it is read again, whatever it owes meanwhile.
        const ranLong = lane === "read" && outcome.more && used > turnMs;
        if (ranLong) cooling.set(c.id, { until: deps.now() + used, failures: 0, rest: c });
        if (entry.requested !== undefined || (enabled && next != null && next <= deps.now())) again = "save";
        else if (lane === "save") again = cooling.get(c.id)?.rest === undefined ? "read" : undefined;
        else if (outcome.more && !ranLong) again = "read";
      }
      if (outcome.kind !== "synced" || outcome.changed > 0 || outcome.dropped > 0) {
        deps.log.info("calendar_turn", { accountId: c.accountId, kind: c.provider, ...outcomeFields(outcome) });
      }
    } catch (err) {
      const failures = (cooling.get(c.id)?.failures ?? 0) + 1;
      let until = deps.now() + doublingWait(failures);
      deps.log.warn("calendar_turn_failed", { accountId: c.accountId, kind: c.provider, err });
      try {
        until = Math.max(until, await deps.failed?.(c, err) ?? 0);
      } catch (unsaid) {
        // The store would not take the word either: the wait stays here, and the roster is told to pass the row over.
        deps.log.warn("calendar_turn_unsaid", { accountId: c.accountId, kind: c.provider, err: unsaid });
      }
      cooling.set(c.id, { until, failures });
    } finally {
      clearTimeout(timer);
      active.delete(c.id);
    }
    // A read that goes on reading joins the back; one that steps aside for a save keeps the place it had.
    if (again) {
      enqueue(c, again, entry.requested, lane === "read" && entry.requested !== undefined,
        lane === "read" && again === "read" ? undefined : entry.place);
    } else held.delete(c.id);
  };

  /**
   * The connections that will not run now whatever their rows say: those waiting here first (they
   * are the ones that would hide others), then those queued or running.
   */
  const notNow = (at: number): string[] => {
    const ids = new Set<string>();
    for (const [id, c] of cooling) {
      // A wait long over is forgotten, so this memory holds only connections that failed lately.
      if (c.until + RETRY_CEILING_MS < at) cooling.delete(id);
      else if (c.until > at) ids.add(id);
    }
    for (const id of held) ids.add(id);
    return [...ids].slice(0, ROSTER_EXCEPT_MAX);
  };

  /**
   * A ring's read waits `settleMs`, and looks once more as long after: the wake a press asks for commits in a transaction of
   * its own just after the act, and under load later than the first read; it records no change and rings nothing, so
   * without a second look its connection would wait for the floor. The store is asked who owes a write once for the
   * two looks: the second asks only about a connection the first did not see, or whose account rang in between.
   */
  const scan = async (by: "signal" | "floor"): Promise<void> => {
    const accounts = new Set<string>();
    answered.clear();
    const settle = by === "signal" ? deps.settleMs ?? 0 : 0;
    for (let look = 0; look < (settle > 0 ? 2 : 1); look++) {
      if (off()) return;
      if (settle > 0) {
        await new Promise((r) => setTimeout(r, settle));
        if (off()) return;
      }
      for (const id of rung) {
        accounts.delete(id);
        accounts.add(id);
        if (accounts.size > 256) accounts.delete(accounts.values().next().value!);
      }
      rung.clear();
      await readRoster(accounts);
    }
  };

  /**
   * The connections of the rung accounts that owe a write nothing here has answered yet: those due,
   * and those this runner already holds. One bound read an account; an account not rung is not asked.
   */
  const owingAmong = async (accounts: Set<string>, due: readonly DueConnection[]): Promise<ReadonlySet<string>> => {
    const owing = new Set<string>();
    if (deps.owed === undefined || (accounts.size === 0 && rung.size === 0)) return owing;
    const asked = new Map<string, Set<string>>();
    const ask = (c: DueConnection): void => {
      // An account rung while this read of the roster was under way is heard here too.
      if (c.status === "removing" || !(accounts.has(c.accountId) || rung.has(c.accountId))) return;
      if (answered.get(c.accountId)?.has(c.id)) return;
      const ids = asked.get(c.accountId) ?? new Set<string>();
      asked.set(c.accountId, ids);
      ids.add(c.id);
    };
    for (const c of due) ask(c);
    for (const { c } of active.values()) ask(c);
    for (const { c } of queues.read) ask(c);
    for (const { rest } of cooling.values()) if (rest !== undefined) ask(rest);
    for (const [accountId, ids] of [...asked].slice(0, OWED_ACCOUNTS_PER_READ)) {
      let answer: ReadonlyMap<string, string>;
      // Said before the question is asked: a ring that arrives while it is under way forgets it, and is asked about again.
      const known = answered.get(accountId) ?? new Set<string>();
      answered.set(accountId, known);
      for (const id of ids) known.add(id);
      try {
        answer = await deps.owed(accountId, [...ids]);
      } catch (err) {
        // Unread is nobody: its connections are read in their turn, and a read turn sends what is owed first.
        // The ring's second look asks once more.
        deps.log.warn("calendar_owed_unread", { accountId, err });
        for (const id of ids) known.delete(id);
        continue;
      }
      for (const id of ids) {
        const debt = answer.get(id);
        if (debt === undefined) sentFor.delete(id);
        else if (sentFor.get(id) !== debt) {
          sentFor.delete(id);
          sentFor.set(id, debt);
          if (sentFor.size > ROSTER_EXCEPT_MAX) sentFor.delete(sentFor.keys().next().value!);
          owing.add(id);
        }
      }
    }
    return owing;
  };

  const readRoster = async (accounts: Set<string>): Promise<void> => {
    const at = deps.now();
    const due = (await deps.roster(new Date(at), notNow(at), enabled && accounts.size ? [...accounts] : undefined))
      .filter((c) => !held.has(c.id) && (cooling.get(c.id)?.until ?? 0) <= at);
    const owing = watching ? await owingAmong(accounts, due) : new Set<string>();
    const wantsSave = (c: DueConnection) => c.status !== "removing" &&
      (owing.has(c.id) || (owed.get(c.id) ?? Infinity) <= at);
    if (deps.shadow) {
      const counts = new Map<string, {save:number;read:number;yields:number}>();
      function count(c:DueConnection) {
        const row = counts.get(c.provider) ?? {save:0, read:0, yields:0};
        counts.set(c.provider,row);
        return row;
      }
      for (const c of due) count(c)[wantsSave(c) ? "save" : "read"]++;
      for (const {c} of queues.read) if (wantsSave(c)) count(c).save++;
      for (const {c} of active.values()) if (wantsSave(c)) count(c).yields++;
      if (!counts.size) counts.set("none",{save:0,read:0,yields:0});
      for (const [kind,row] of counts) deps.log.info("calendar_lane_shadow",{...row,kind});
    }
    if (enabled && owing.size > 0) {
      // Whoever owes a write and is held here steps aside for it: a running turn at its next page, a waiting read now.
      for (const entry of active.values()) {
        if (owing.has(entry.c.id)) entry.requested ??= at;
      }
      for (let i = 0; i < queues.read.length;) {
        const entry = queues.read[i]!;
        if (!owing.has(entry.c.id)) { i++; continue; }
        queues.read.splice(i, 1);
        enqueue(entry.c, "save", at, false, entry.place);
      }
      pump();
    }
    // A connection resting after a long read is not due here, and its save does not wait for the rest to end.
    const resting: DueConnection[] = [];
    if (enabled) {
      for (const [id, { rest, until }] of cooling) {
        if (rest !== undefined && until > at && !held.has(id) && wantsSave(rest)) resting.push(rest);
      }
    }
    const turning = [...due, ...resting];
    if (turning.length === 0) return;
    const parked = deps.parked === undefined ? new Set<string>()
      : await deps.parked([...new Set(turning.map((c) => c.accountId))], new Date(at));
    // One account that cannot be put off keeps no other from its turn; the scan still says that it failed.
    const failed: unknown[] = [];
    try {
      for (const c of turning) {
        if (off()) return;
        if (held.has(c.id)) continue;
        if (c.status !== "removing" && parked.has(c.accountId)) {
          try {
            await deps.park?.(c, new Date(at + OFF_RECHECK_MS));
          } catch (error) {
            failed.push(error);
          }
          continue;
        }
        held.add(c.id);
        enqueue(c, enabled && (resting.includes(c) || wantsSave(c)) ? "save" : "read");
      }
    } finally {
      pump();
    }
    if (failed.length > 0) throw failed[0];
  };

  // The bell coalesces scans. Keep the account separately so even a connection
  // excluded from the roster because we already hold it can yield to a save:
  // the scan the ring starts asks which of the account's connections owe one.
  let unsubscribe: (() => void) | undefined;
  if (watching) {
    try {
      unsubscribe = deps.source?.subscribeAll(account => {
        if (off()) return;
        answered.delete(account);
        rung.delete(account);
        rung.add(account);
        if (rung.size > 256) rung.delete(rung.values().next().value!);
      });
    } catch (err) {
      deps.log.warn("calendar_scan_signal_unavailable", {err});
    }
  }

  const bell: SyncKickBell = startSyncKickBell({
    pass: async (by) => {
      scanDueAt = deps.now();
      try {
        await byReason("calendar.bell", () => scan(by));
        lastSettledAt = deps.now();
        if (!off() && lastSettledAt - (scanFailedAt ?? scanDueAt) >= CALENDAR_SCAN_STALL_MS) {
          deps.log.info("calendar_worker_recovered", { reason: "the database roster scan succeeded" });
        }
        scanFailedAt = null;
      } catch (err) {
        scanFailedAt ??= scanDueAt;
        throw err;
      } finally {
        scanDueAt = deps.now() + deps.floorMs;
      }
    },
    floorMs: deps.floorMs, gapMs: deps.gapMs, ...(deps.source ? { source: deps.source } : {}),
    isStopped: off, log: deps.log, label: "calendar_scan",
  });

  return {
    lanes: { readLanes: limits.read, saveLanes: limits.save, shadow: deps.shadow ?? false },
    ring: () => bell.ring(""),
    stop(): void {
      if (stopped) return;
      stopped = true;
      bell.stop();
      unsubscribe?.();
      for (const alarm of alarms.values()) clearTimeout(alarm);
      queues.read.length = queues.save.length = 0;
      ended.abort();
    },
    async settled(): Promise<void> {
      while (inflight.size > 0) await Promise.allSettled([...inflight]);
    },
    progress() {
      const now = deps.now();
      return {
        stalled: !off() && now - scanDueAt >= CALENDAR_SCAN_STALL_MS,
        databaseFault: !off() && scanFailedAt !== null && now - scanFailedAt >= CALENDAR_SCAN_STALL_MS,
        lastSettledAt,
      };
    },
    load: () => ({
      running: running.read + running.save, queued: queues.read.length + queues.save.length,
      ...(enabled && {saveQueued: queues.save.length, saveRunning: running.save}),
    }),
  };
}

/** An outcome as log fields: closed words and counts, nothing a provider wrote. */
function outcomeFields(o: CalendarSyncOutcome): Record<string, string | number | boolean> {
  switch (o.kind) {
    case "synced": return { outcome: o.kind, count: o.calendars, pages: o.pages, changed: o.changed, dropped: o.dropped, more: o.more };
    case "stopped": return { outcome: o.kind, reason: o.word };
    case "backed_off": return { outcome: o.kind, reason: o.word, retryAt: new Date(o.untilMs).toISOString() };
    case "off": return { outcome: o.kind, reason: o.why };
    default: return { outcome: o.kind };
  }
}

/** The providers this deployment serves: a subscription and CalDAV whenever the calendar is on. */
export function servedProviders(cfg: WorkerCalendarConfig): ReadonlySet<ProviderWord> {
  const words = new Set<ProviderWord>(["ics", "caldav"]);
  if (cfg.google !== null) words.add("google");
  if (cfg.microsoft !== null) words.add("microsoft");
  return words;
}

/**
 * The calendar's section of the worker. Called once the change log's ring exists; sets
 * `scope.calendar`, which `clearTimers` stops and the worker's stop awaits.
 */
export function calendarSection(scope: WorkerScope): void {
  scope.calendar = null;
  const cfg = scope.config.calendar ?? null;
  if (cfg === null) return;
  const clock = { now: () => Date.now() };
  const zones = intlZones();
  const enabled = servedProviders(cfg);
  // Made once, and a fault of the composition refuses the start here rather than at the first turn.
  const providers = makeCalendarProviders({
    fixes: cfg.fixes,
    clock, zones, resolver: nodeHostResolver, policy: { kind: cfg.policy }, enabled,
    microsoft: cfg.microsoft === null ? null : { graphBase: cfg.microsoft.graphBase ?? MS_GRAPH_BASE },
    // The worker is where a person's writes reach their provider; nothing else composes a writer.
    writes: true,
  });
  // The roster's view: the calendar's roster reads name no account, and each turn binds its own (`passDb`).
  const enabledSaves = cfg.saveLane === "1";
  const pool = calendarPool(scope.roster as unknown as Tx, enabledSaves ? { slots: 1, log: scope.log } : undefined);
  const noticeDeps = { origin: cfg.noticeOrigin, log: scope.log, clock, refused: new Map<string, number>() };
  const syncDeps: CalendarSyncDeps = {
    db: pool,
    providers,
    keys: scope.keyProvider,
    clock,
    zones,
    random: () => randomInt(0, 1_000_000) / 1_000_000,
    oauth: { google: cfg.google, microsoft: cfg.microsoft === null ? null : scope.msRegistration },
    memory: newCalendarSyncMemory(),
    halted: () => scope.stopped,
    log: scope.log,
    // A person's writes reach their provider in the turn that reads it, before the reading.
    drainWrites: calendarWriteDrain({ clock, zones, fixes: cfg.fixes, log: scope.log, ...(cfg.saveLane !== undefined && { lag: true }) }),
    ...(cfg.noticeOrigin === null ? {} : {
      notices: (input) => calendarNoticesPass(noticeDeps, input),
      noticeCoverage: (input) => calendarNoticeCoverage(noticeDeps, input),
    }),
  };
  scope.calendar = startCalendarRunner({
    roster: (now, except, prefer) => loadDueConnections(pool, now, ROSTER_LIMIT, (column) => accountShardFilter(scope.selection, column), except, prefer),
    turn: (c, signal, mode, yieldAsked, saveTurnMs) => calendarSyncPass(syncDeps, c, signal,
      mode === "save" ? { save: true, saveTurnMs } : enabledSaves ? { yieldAsked } : undefined),
    failed: (c, err) => calendarTurnFailed(syncDeps, c, err),
    ...(scope.parkedAccountsReader === null ? {} : {
      parked: (ids: readonly string[], now: Date) => scope.parkedAccountsReader!(ids, now),
      park: (c: DueConnection, until: Date) => parkConnection(pool, c, until),
    }),
    readLanes: cfg.readLanes ?? CALENDAR_LANES,
    saveLanes: enabledSaves ? 1 : 0,
    shadow: cfg.saveLane === "shadow",
    ...(cfg.saveLane !== undefined && {
      owed: (accountId: string, ids: readonly string[]) => connectionsOwingWrites(pool, accountId, ids),
    }),
    floorMs: CALENDAR_TICK_MS,
    gapMs: CALENDAR_RING_GAP_MS,
    settleMs: CALENDAR_RING_SETTLE_MS,
    ...(scope.wakeHub ? { source: scope.wakeHub } : {}),
    isStopped: () => scope.stopped,
    now: () => Date.now(),
    log: scope.log,
  });
  scope.log.info("calendar_started", {
    mode: cfg.policy, kind: [...enabled].sort().join(","), state: cfg.noticeOrigin === null ? "polling" : "notices",
    phase: syncDeps.drainWrites === undefined ? "reads" : "writes",
  });
}
