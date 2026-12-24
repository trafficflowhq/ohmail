import { ImapAdapter, type MailboxAdapter } from "@trafficflow/core/adapters/imap";
import type { FolderWatchEvent } from "@trafficflow/core/adapters/imap-notify";
import type { FolderSkipPort } from "@trafficflow/core/adapters/imap-types";
import { AsyncLocalStorage } from "node:async_hooks";
import { setStatementSink, type StatementClass } from "@trafficflow/db/cloud";
import { type Logger, workerCostReasons, workerCostVerbs, workerCostWakes } from "@trafficflow/core";

export const reasons = workerCostReasons;
type Reason = (typeof reasons)[number];
export type Wake = (typeof workerCostWakes)[number];
type Turn = "inbox" | "arrival" | "full" | "import";
type Counts = Record<string, number>;
const increment = (table: Counts, word: string) => {
  table[word] = (table[word] ?? 0) + 1;
};
const verbs = new Set(workerCostVerbs);
function counters() {
  return {
    statements: 0,
    transactions: 0,
    classes: {} as Counts,
    reasons: {} as Record<string, Counts>,
    commands: 0,
    verbs: {} as Counts,
    wakes: {} as Counts,
    turns: {} as Counts,
    mail_signals: 0, light: 0, agree_quiet: 0, agree_busy: 0, unsupported_turns: 0,
    would_skip_but_changed: {} as Counts, light_audit_changed: {} as Counts,
    tail_would_skip_but_worked: {} as Counts, tail_audit_worked: {} as Counts,
    tail_would_skip: {} as Counts,
    floor_found_unsignalled: 0,
    opened: 0,
    reconnects: 0,
    socketPeak: 0,
    poolPeak: 0,
    poolWaitMs: 0,
    idleMs: 0,
    attachedMs: 0,
    large_mailbox_folders: {} as Record<string, Counts>,
    ...folderCounters(),
  };
}

/** The folder watch's counters. Each `FolderWatchEvent` and the wake land on one field. */
const FOLDER_FIELDS = {
  opened: "folder_watch_opened", closed: "folder_watch_closed", failed: "folder_watch_failed",
  refused: "folder_watch_refused", unsupported: "folder_watch_unsupported", command: "folder_watch_commands",
  notice: "folder_notices", ignored: "folder_ignored", same: "folder_same", arrival: "folder_arrivals",
  echo: "folder_echoes", change: "folder_changes", capped: "folder_capped", wake: "folder_wakes",
} as const satisfies Record<FolderWatchEvent | "wake", string>;
type FolderField = (typeof FOLDER_FIELDS)[keyof typeof FOLDER_FIELDS];
function folderCounters() {
  const out = {} as Record<FolderField, number>;
  for (const field of Object.values(FOLDER_FIELDS)) out[field] = 0;
  return out;
}

type Assignment = { mailboxId: string; accountId: string };
type Fleet = () => Iterable<{ adapter: MailboxAdapter }>;
function capabilityCounts() {
  return { mailboxes: 0, idle: 0, condstore: 0, qresync: 0, listStatus: 0, listStatusAndCondstore: 0, notify: 0 };
}

class Meter {
  /** `folders`: the folder watch is shadow or on, so its fields belong in the window. */
  constructor(private readonly shard: number, private readonly folders = false) {}
  private fleet?: Fleet;

  observeFleet(current: Fleet) {
    this.fleet = current;
  }

  // Count the live roster once per window. Reconnects replace a runtime and cannot inflate coverage.
  private coverage() {
    const counts = {
      all: capabilityCounts(),
      gmail: capabilityCounts(),
      microsoft: capabilityCounts(),
      icloud: capabilityCounts(),
      gmx_other: capabilityCounts(),
      other: capabilityCounts(),
    };
    let eligible_dovecot = 0;
    for (const { adapter } of this.fleet?.() ?? []) {
      if (!(adapter instanceof ImapAdapter)) continue;
      const caps = adapter.workerCapabilities();
      if (adapter.quietProfileName(caps) === "dovecot") eligible_dovecot++;
      for (const row of [counts.all, counts[caps.family]]) {
        row.mailboxes++;
        if (caps.idle) row.idle++;
        if (caps.condstore) row.condstore++;
        if (caps.qresync) row.qresync++;
        if (caps.listStatus) row.listStatus++;
        if (caps.listStatus && caps.condstore) row.listStatusAndCondstore++;
        // What the folder watch needs: NOTIFY, and CONDSTORE so a flag change carries HIGHESTMODSEQ.
        if (caps.notify && caps.condstore) row.notify++;
      }
    }
    return { capabilities: counts, eligible_dovecot };
  }

  readonly context = new AsyncLocalStorage<Reason>();
  private counts = counters();
  private readonly quietMailboxes = new Set<string>();
  private readonly seen = new Set<string>();
  private readonly retries = new WeakSet<Assignment>();
  private readonly signals = new Map<string, number>();
  private readonly busy = new Set<object>();
  private readonly waiting = new WeakMap<object, number>();
  private sockets = 0;
  private idle = 0;
  private attached = 0;
  private start = Date.now();
  private last = this.start;
  private cpu = process.cpuUsage();

  readonly comparison = new AsyncLocalStorage<{ worked: boolean }>();
  worked() {
    const sample = this.comparison.getStore();
    if (sample) sample.worked = true;
  }
  agreeQuiet(mailboxId?: string) {
    this.counts.agree_quiet++;
    if (mailboxId) this.quietMailboxes.add(mailboxId);
  }
  count(name: "mail_signals" | "light" | "agree_busy" | "unsupported_turns") { this.counts[name]++; }
  discrepancy(name: "would_skip_but_changed" | "light_audit_changed" | "tail_would_skip_but_worked" | "tail_audit_worked" | "tail_would_skip", pass: Reason) {
    increment(this.counts[name], pass);
  }
  statement = (kind: StatementClass) => {
    if (["insert","update","delete","other"].includes(kind)) this.worked();
    const c = this.counts;
    c.statements++;
    if (kind === "begin") c.transactions++;
    increment(c.classes, kind);
    increment((c.reasons[this.context.getStore() ?? "unattributed"] ??= {}), kind);
  };
  occupancy = (connection: object, active: boolean) => {
    if (active) this.busy.add(connection);
    else this.busy.delete(connection);
    this.counts.poolPeak = Math.max(this.counts.poolPeak, this.busy.size);
  };
  wait = (query: object) => {
    this.waiting.set(query, Date.now());
  };
  ready = (query: object) => {
    const start = this.waiting.get(query);
    if (start !== undefined) {
      this.counts.poolWaitMs += Date.now() - start;
      this.waiting.delete(query);
    }
  };
  wake(cause: Wake) {
    increment(this.counts.wakes, cause);
  }
  /** Listening folder-watch connections now open; reported as `folder_watch_live`. */
  private folderLive = 0;
  /** Attached mailboxes the cap turned away, now; reported as `folder_watch_skipped`. */
  private folderTurnedAway = 0;
  folderSkipped(delta: 1 | -1) {
    this.folderTurnedAway = Math.max(0, this.folderTurnedAway + delta);
  }
  folder(event: FolderWatchEvent | "wake") {
    if (event === "opened") this.folderLive++;
    if (event === "closed") this.folderLive = Math.max(0, this.folderLive - 1);
    this.counts[FOLDER_FIELDS[event]]++;
  }
  /** One folder of a large mailbox judged by the folder skip (`TF_FOLDER_SKIP`), by provider family. */
  folderSkip(family: string, event: Parameters<FolderSkipPort["note"]>[0]) {
    increment((this.counts.large_mailbox_folders[family] ??= {}), event);
  }
  turn(kind: Turn) {
    increment(this.counts.turns, kind);
  }
  signal(account: string) {
    this.signals.set(account, Date.now());
  }
  floor(accounts: string[], at: number) {
    const missed = accounts.some((id) => (this.signals.get(id) ?? -Infinity) < at - 2000);
    if (missed) this.counts.floor_found_unsignalled++;
    return missed;
  }
  detach(
    { mailboxId, accountId }: Assignment,
    remaining: ReadonlyMap<string, Assignment>,
    duty: readonly Assignment[],
  ) {
    if (remaining.has(mailboxId)) return;
    // A retry gets a new runtime. Remember only the live assignment, never a retired id.
    if (this.seen.delete(mailboxId)) {
      const row = duty.find((box) => box.mailboxId === mailboxId && box.accountId === accountId);
      if (row) this.retries.add(row);
    }
    if (!this.signals.has(accountId)) return;
    for (const rt of remaining.values()) if (rt.accountId === accountId) return;
    this.signals.delete(accountId);
  }
  refreshRoster(previous: readonly Assignment[], desired: ReadonlyMap<string, Assignment>) {
    for (const old of previous) {
      if (!this.retries.has(old)) continue;
      const next = desired.get(old.mailboxId);
      if (next?.accountId === old.accountId) this.retries.add(next);
    }
  }
  beginAttach(box: Assignment) {
    if (this.retries.has(box)) this.seen.add(box.mailboxId);
  }
  private integrate(now: number) {
    const dt = Math.max(0, now - this.last);
    this.counts.idleMs += this.idle * dt;
    this.counts.attachedMs += this.attached * dt;
    this.last = now;
  }
  socket(mailbox: string) {
    let open = false;
    let attached = false;
    let idle = false;
    const state = (next: boolean, idling: boolean) => {
      this.integrate(Date.now());
      this.attached += Number(next) - Number(attached);
      this.idle += Number(idling) - Number(idle);
      attached = next;
      idle = idling;
    };
    return {
      onSocketState: (event: "open" | "watch" | "unwatch" | "close") => {
        if (event === "open" && !open) {
          open = true;
          this.counts.opened++;
          if (this.seen.has(mailbox)) this.counts.reconnects++;
          this.seen.add(mailbox);
          this.counts.socketPeak = Math.max(++this.sockets, this.counts.socketPeak);
        }
        if (event === "watch") state(true, false);
        if (event === "unwatch" || event === "close") state(false, false);
        if (event === "close" && open) {
          open = false;
          this.sockets--;
        }
      },
      onCommand: (verb: string) => {
        const word = verb.startsWith("UID ") ? verb.slice(4) : verb;
        if (["STORE","MOVE","COPY","APPEND","EXPUNGE"].includes(word)) this.worked();
        increment(this.counts.verbs, verbs.has(word) ? verb : "OTHER");
        this.counts.commands++;
        if (attached && (verb === "IDLE" || idle)) state(true, verb === "IDLE");
      },
    };
  }
  window() {
    const now = Date.now();
    this.integrate(now);
    const cpu = process.cpuUsage(this.cpu);
    const window = {
      ...this.counts,
      folder_watch_live: this.folderLive,
      folder_watch_skipped: this.folderTurnedAway,
      agree_quiet_mailboxes: this.quietMailboxes.size,
      shard: this.shard,
      elapsedMs: now - this.start,
      cpuUs: cpu.user + cpu.system,
      rssKiB: process.resourceUsage().maxRSS,
    };
    // With the watch off its fields are left out, not written as zeros; `capabilities.*.notify` stays.
    if (!this.folders) for (const key of Object.keys(window)) if (key.startsWith("folder_")) delete (window as Record<string, unknown>)[key];
    this.quietMailboxes.clear();
    this.cpu = process.cpuUsage();
    this.start = now;
    this.counts = { ...counters(), poolPeak: this.busy.size, socketPeak: this.sockets };
    // A bad capability snapshot must not roll this interval into the next one.
    return { ...window, ...this.coverage() };
  }
}

let active: Meter | undefined;
export const meter = () => active;
export function byReason<T>(reason: Reason, fn: () => T): T {
  return active ? active.context.run(reason, fn) : fn();
}
export function attributed<A extends unknown[], T>(reason: Reason, fn: (...args: A) => T) {
  return active ? (...args: A) => byReason(reason, () => fn(...args)) : fn;
}

export function startMeter(enabled: boolean, logMs: number, log?: Logger, shard = 0, folders = false) {
  if (!enabled) return () => {};
  const current = (active = new Meter(shard, folders));
  setStatementSink(current.statement, current);
  const timer = logMs
    ? setInterval(() => {
        try {
          log?.info("worker_cost_window", current.window());
        } catch {
          // A failed sample must never interrupt mailbox sync.
          try {
            log?.warn("worker_cost_sample_dropped");
          } catch {
            // Reporting the lost sample is best effort too.
          }
        }
      }, logMs)
    : undefined;
  timer?.unref();
  return () => {
    clearInterval(timer);
    if (active === current) {
      active = undefined;
      setStatementSink();
    }
    current.comparison.disable();
    current.context.disable();
  };
}
