import { ImapFlow } from "imapflow";
import { epochOf, epochVerdict } from "../epoch.js";
import { decodeMailboxName, imapFlowOptions, resolveImapAuth, sessionUsesUtf8Names } from "./imap.js";
import type { ImapConfig } from "./imap-types.js";

/**
 * THE FOLDER WATCH: changes outside INBOX, heard in seconds instead of at the next poll.
 *
 * The mailbox connection IDLEs on INBOX, and IDLE reports only the selected folder, so a letter
 * filed into another folder by a server rule, a flag set on another device and a move made on
 * another device all wait for the poll (`POLL_INTERVAL_MS`, a minute by default). RFC 5465 NOTIFY
 * lets one connection hear every folder: after `NOTIFY SET (personal (MessageNew MessageExpunge
 * FlagChange))` the server sends an unsolicited `STATUS` for each folder that changes, between
 * commands and without IDLE.
 *
 * It runs on a SECOND connection and never on the mailbox connection, for two measured reasons.
 * imapflow's STATUS and LIST-STATUS commands take every untagged `STATUS` that arrives while they
 * run, whatever folder it names, so a notification landing inside a visit's own STATUS would be
 * read as that folder's answer. And Dovecot reports a connection's own writes to it as well (a
 * MOVE from INBOX was answered with a `STATUS` for the destination on the same connection), so
 * sharing the connection buys no echo suppression. The second connection only listens: it selects
 * nothing, sends NOOP to stay open, and its trouble never reaches the mailbox's sync.
 *
 * What it reports is a wish for a visit, nothing more. The visit that follows reads the folders
 * exactly as a poll would, so a missed or extra notification changes timing, never content.
 */

export type FolderWatchEvent =
  | "opened" | "closed" | "failed" | "refused" | "unsupported" | "command"
  | "notice" | "ignored" | "same" | "arrival" | "echo" | "change" | "capped";

/** One unsolicited `STATUS`, as far as the server stated it. */
export interface FolderStatusNotice {
  path: string;
  messages?: number;
  uidNext?: number;
  uidValidity?: string;
  highestModseq?: string;
}

const NUMBER = /^\d{1,20}$/;

/** The text of one parsed token: a Buffer counts only on a LITERAL token, utf8, and only up to the byte limit. */
const tokenText = (token: unknown, limit?: number): string | undefined => {
  const t = token as { type?: unknown; value?: unknown } | undefined;
  if (t?.type === "LITERAL" && Buffer.isBuffer(t.value)) {
    return limit !== undefined && t.value.length > limit ? undefined : t.value.toString("utf8");
  }
  return typeof t?.value === "string" ? t.value : undefined;
};

/** The parsed `* STATUS <name> (<item> <value> ...)` attributes, or `undefined` for anything else. */
export function parseStatusNotice(attributes: unknown, utf8: boolean): FolderStatusNotice | undefined {
  if (!Array.isArray(attributes) || attributes.length < 2) return undefined;
  const name = tokenText(attributes[0]);
  const items = attributes[1];
  if (name === undefined || !Array.isArray(items)) return undefined;
  const notice: FolderStatusNotice = { path: decodeMailboxName(name, utf8) };
  for (let i = 0; i + 1 < items.length; i += 2) {
    const key = tokenText(items[i]);
    const value = tokenText(items[i + 1], 20);
    if (key === undefined || value === undefined || !NUMBER.test(value)) continue;
    switch (key.toUpperCase()) {
      case "MESSAGES": notice.messages = Number(value); break;
      case "UIDNEXT": notice.uidNext = Number(value); break;
      case "UIDVALIDITY": notice.uidValidity = value; break;
      case "HIGHESTMODSEQ": notice.highestModseq = value; break;
      default: break;
    }
  }
  return notice;
}

const isInbox = (path: string): boolean => path.toUpperCase() === "INBOX";
const folderKey = (path: string): string => (isInbox(path) ? "INBOX" : path);
const FIELDS = ["messages", "uidNext", "uidValidity", "highestModseq"] as const;
/** The state fields a notice states. One that states none says nothing has moved. */
const stated = (notice: FolderStatusNotice) => FIELDS.filter((field) => notice[field] !== undefined);

export interface FolderGateOptions {
  /** The organizer's record folder: its changes are the visits' own. */
  ignore: (path: string) => boolean;
  /** Did this mailbox's own connection write to `path` recently? Then the notice is its echo. */
  ownWrite: (path: string, at: number) => boolean;
  /** A change worth a visit, already paced. */
  onChange: () => void;
  onEvent?: (event: FolderWatchEvent) => void;
  now?: () => number;
  /** Notices this close together ask for one visit. */
  debounceMs?: number;
  /** Visits asked at once after a quiet spell, then one per `refillMs`. */
  burst?: number;
  refillMs?: number;
}

/** The defaults: one visit for a burst, at most three at once and one each three seconds after that. */
export const FOLDER_GATE_DEFAULTS = { debounceMs: 150, burst: 3, refillMs: 3_000 } as const;

/**
 * Which notices are worth a visit, and how often one is asked. No socket and no clock of its own,
 * so it is tested with fake timers.
 *
 * An INBOX notice whose UIDNEXT grew is an arrival and is left to the mailbox connection's IDLE,
 * which already serves it on its own fast path — unless both message counts are known and did not
 * grow, a delivery that replaced a removal: such a notice falls to the usual paced change. An
 * INBOX expunge or flag change is not, and is asked here. A notice for a folder this mailbox's own connection wrote to moments ago is that
 * write's echo. Changes are coalesced, then paced by a small token bucket, so a mailbox that
 * changes continuously costs at most one visit per `refillMs` and never a loop.
 */
export class FolderChangeGate {
  private readonly known = new Map<string, FolderStatusNotice>();
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly burst: number;
  private readonly refillMs: number;
  private tokens: number;
  private refilledAt: number;
  private pending = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(private readonly o: FolderGateOptions) {
    this.now = o.now ?? Date.now;
    this.debounceMs = o.debounceMs ?? FOLDER_GATE_DEFAULTS.debounceMs;
    this.burst = Math.max(1, o.burst ?? FOLDER_GATE_DEFAULTS.burst);
    this.refillMs = Math.max(1, o.refillMs ?? FOLDER_GATE_DEFAULTS.refillMs);
    this.tokens = this.burst;
    this.refilledAt = this.now();
  }

  /**
   * A baseline answer (the STATUS indicator of NOTIFY SET): remembered, never a change — unless
   * this gate already knows the folder, as after a reconnect, when the restated indicator is
   * weighed like any other notice.
   */
  seed(notice: FolderStatusNotice): void {
    if (this.known.has(folderKey(notice.path))) return this.notice(notice);
    this.remember(notice);
  }

  notice(notice: FolderStatusNotice): void {
    if (this.closed) return;
    const event = this.o.onEvent ?? (() => {});
    event("notice");
    const { before, recreated } = this.remember(notice);
    if (this.o.ignore(notice.path)) return event("ignored");
    // Dovecot restates folders that did not move (every folder, once, after the first change).
    if (before !== undefined && stated(notice).every((field) => before[field] === notice[field])) return event("same");
    if (isInbox(notice.path) && before?.uidNext !== undefined && notice.uidNext !== undefined
      && notice.uidNext > before.uidNext
      && (notice.messages === undefined || before.messages === undefined
        || notice.messages > before.messages)) {
      return event("arrival");
    }
    if (!recreated && this.o.ownWrite(notice.path, this.now())) return event("echo");
    event("change");
    this.pending = true;
    if (this.timer === undefined) this.arm(this.debounceMs);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private remember(notice: FolderStatusNotice): { before: FolderStatusNotice | undefined; recreated: boolean } {
    const key = folderKey(notice.path);
    const previous = this.known.get(key);
    const reported = epochOf(notice.uidValidity);
    // A recreated folder starts over. Even a larger UIDNEXT need not be an arrival.
    const recreated = epochVerdict(epochOf(previous?.uidValidity), reported) === "stale";
    const before = recreated ? undefined : previous;
    const merged: FolderStatusNotice = {
      ...before, path: notice.path,
      ...(notice.messages !== undefined ? { messages: notice.messages } : {}),
      ...(notice.uidNext !== undefined ? { uidNext: notice.uidNext } : {}),
      ...(reported.known ? { uidValidity: reported.value } : {}),
      ...(notice.highestModseq !== undefined ? { highestModseq: notice.highestModseq } : {}),
    };
    this.known.set(key, merged);
    return { before, recreated };
  }

  private arm(ms: number): void {
    this.timer = setTimeout(() => this.fire(), ms);
    (this.timer as { unref?: () => void }).unref?.();
  }

  private fire(): void {
    this.timer = undefined;
    if (this.closed || !this.pending) return;
    const now = this.now();
    // A clock that moved back must not widen the refill window; measure from the new time, granting nothing.
    if (now < this.refilledAt) this.refilledAt = now;
    const earned = Math.floor((now - this.refilledAt) / this.refillMs);
    if (earned > 0) {
      this.tokens = Math.min(this.burst, this.tokens + earned);
      this.refilledAt += earned * this.refillMs;
    }
    if (this.tokens >= this.burst) this.refilledAt = now;
    if (this.tokens < 1) {
      this.o.onEvent?.("capped");
      this.arm(Math.max(1, this.refilledAt + this.refillMs - now));
      return;
    }
    this.tokens--;
    this.pending = false;
    try { this.o.onChange(); } catch { /* the caller's wake never stops the watch */ }
  }
}

export interface FolderWatchOptions extends FolderGateOptions {
  /** The mailbox connection's own dial: host, pin, TLS floor and credentials. */
  config: ImapConfig;
  /** NOOP cadence that keeps the listening connection open. */
  keepaliveMs?: number;
  /** First reconnect delay; it doubles to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
  /** How long a connection must stay up before its loss starts the redial delay over. */
  stableMs?: number;
  /** The jitter's source, `Math.random` unless a test fixes it. */
  random?: () => number;
  logger?: boolean;
}

/** The defaults: under the common five-minute NAT idle limit, and patient with a struggling server. */
export const FOLDER_WATCH_DEFAULTS = { keepaliveMs: 240_000, retryMs: 5_000, maxRetryMs: 300_000, stableMs: 60_000 } as const;

/**
 * The wait before redial number `failures + 1`: the first delay doubled per failure, then spread over
 * half to one and a half of that, and never more than the most. Watches that lost one server together
 * (a restart, a proxy cut) then come back spread out instead of on the same marks as each other and as
 * the mailbox connections.
 */
export function folderRetryDelay(
  failures: number, random: () => number,
  retryMs: number = FOLDER_WATCH_DEFAULTS.retryMs, maxRetryMs: number = FOLDER_WATCH_DEFAULTS.maxRetryMs,
): number {
  const base = Math.min(maxRetryMs, retryMs * 2 ** Math.min(failures, 16));
  return Math.min(maxRetryMs, Math.round(base * (0.5 + random())));
}

type Driver = ImapFlow & {
  untaggedHandlers: Record<string, ((untagged: { attributes?: unknown }) => unknown) | null | undefined>;
  exec(command: string, attributes: unknown[], options?: unknown): Promise<{ next(): void }>;
  write(data: unknown): unknown;
  currentRequest?: { tag?: unknown } | false;
};

const atom = (value: string) => ({ type: "ATOM", value });
/** `NOTIFY SET STATUS (personal (MessageNew MessageExpunge FlagChange))`. */
const NOTIFY_SET = [atom("SET"), atom("STATUS"), [atom("personal"), [atom("MessageNew"), atom("MessageExpunge"), atom("FlagChange")]]];

/**
 * One listening connection per mailbox. `start()` returns at once; the connection opens, asks
 * NOTIFY, and reopens after a loss with a jittered, doubling delay ({@link folderRetryDelay}) that
 * starts over only once a connection has stayed up for `stableMs`. A server without NOTIFY or
 * CONDSTORE, or one that refuses the request, is left alone for the life of this watch.
 */
export class FolderWatch {
  private readonly gate: FolderChangeGate;
  private client: Driver | undefined;
  private closed = false;
  private failures = 0;
  /** The one initial baseline: the first connection's STATUS answers seed the gate, later ones do not. */
  private seeding = true;
  /** When the current connection's NOTIFY was accepted; its loss forgives the failures only after `stableMs`. */
  private upSince: number | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private keepalive: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly o: FolderWatchOptions) {
    this.gate = new FolderChangeGate(o);
  }

  start(): void {
    void this.open();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.gate.close();
    clearTimeout(this.retry);
    clearInterval(this.keepalive);
    const client = this.client;
    this.client = undefined;
    if (!client) return;
    try {
      await Promise.race([client.logout(), new Promise((resolve) => setTimeout(resolve, 2_000).unref?.())]);
    } catch { /* closed below */ }
    try { client.close(); } catch { /* already down */ }
  }

  private event(event: FolderWatchEvent): void {
    try { this.o.onEvent?.(event); } catch { /* counting never stops the watch */ }
  }

  private async open(): Promise<void> {
    if (this.closed) return;
    let client: Driver | undefined;
    let opened = false;
    try {
      const auth = await resolveImapAuth(this.o.config.auth);
      if (this.closed) return;
      const keepaliveMs = this.o.keepaliveMs ?? FOLDER_WATCH_DEFAULTS.keepaliveMs;
      const timeouts = { ...this.o.config.timeouts, socketMs: keepaliveMs + 60_000 };
      client = new ImapFlow({
        ...imapFlowOptions({ ...this.o.config, timeouts, auth }, { logger: this.o.logger }),
        disableAutoIdle: true,
      }) as Driver;
      this.client = client;
      const own = client;
      // A reconnect replaces this watch's connection; an answer from before it must change nothing.
      const current = () => !this.closed && this.client === own;
      this.countCommands(own);
      // Without a listener an asynchronous socket error would be an uncaught exception.
      own.on("error", () => { /* the close that follows reopens */ });
      own.on("close", () => {
        if (opened) this.event("closed");
        opened = false;
        // A connection already replaced owns no timers, no retry and no shared memory.
        if (!current()) return;
        clearInterval(this.keepalive);
        this.client = undefined;
        // A server that accepts NOTIFY and then drops the connection (a per-address limit, an idle
        // cut) keeps doubling the delay; only a connection that stayed up is a fresh start.
        const stableMs = this.o.stableMs ?? FOLDER_WATCH_DEFAULTS.stableMs;
        if (this.upSince !== undefined && Date.now() - this.upSince >= stableMs) this.failures = 0;
        this.upSince = undefined;
        this.again();
      });
      await own.connect();
      // The connect may have answered after a replacement took over; its own answer changes nothing.
      if (!current()) return void own.close();
      opened = true;
      this.event("opened");
      if (this.closed) return void own.close();
      const caps = own.capabilities;
      if (!caps.has("NOTIFY") || !caps.has("CONDSTORE")) {
        this.event("unsupported");
        return void this.stop(own);
      }
      const utf8 = sessionUsesUtf8Names(own);
      own.untaggedHandlers.STATUS = (untagged) => {
        // A late answer from the connection this one replaced must not move the gate or spend a visit.
        if (!current()) return;
        const notice = parseStatusNotice(untagged.attributes, utf8);
        if (!notice) return;
        if (this.seeding) this.gate.seed(notice);
        else this.gate.notice(notice);
      };
      try {
        const response = await own.exec("NOTIFY", NOTIFY_SET);
        response.next();
        if (!current()) return;
      } catch (err) {
        if (!current()) return;
        if ((err as { responseStatus?: unknown }).responseStatus !== undefined) {
          this.event("refused");
          return void this.stop(own);
        }
        throw err;
      }
      this.seeding = false;
      this.upSince = Date.now();
      clearInterval(this.keepalive);
      this.keepalive = setInterval(() => { own.noop().catch(() => { /* a dead socket closes */ }); }, keepaliveMs);
      this.keepalive.unref?.();
    } catch {
      if (this.closed) return;
      // A dial that failed after its close is already answered: the close set the retry. It still counts as failed
      // while that retry waits; once a replacement is under way it says nothing.
      if (client && this.client !== client) {
        if (this.client === undefined && this.retry !== undefined) this.event("failed");
        return;
      }
      if (!opened) this.event("failed");
      try { client?.close(); } catch { /* already down */ }
      // Idempotent: a `close` event may already have scheduled the same retry.
      this.again();
    }
  }

  /** Never again on this watch: the server cannot or will not notify. */
  private stop(client: Driver): void {
    this.closed = true;
    this.gate.close();
    clearInterval(this.keepalive);
    void client.logout().catch(() => { try { client.close(); } catch { /* already down */ } });
  }

  private again(): void {
    if (this.closed || this.retry !== undefined) return;
    const wait = folderRetryDelay(this.failures, this.o.random ?? Math.random,
      this.o.retryMs ?? FOLDER_WATCH_DEFAULTS.retryMs, this.o.maxRetryMs ?? FOLDER_WATCH_DEFAULTS.maxRetryMs);
    this.failures++;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.open();
    }, wait);
    this.retry.unref?.();
  }

  /** One count per command this connection sends; DONE is never sent, nothing here IDLEs. */
  private countCommands(client: Driver): void {
    const write = client.write;
    let last: unknown;
    client.write = (data: unknown) => {
      const request = client.currentRequest;
      if (request && request.tag !== last) {
        last = request.tag;
        this.event("command");
      }
      return write.call(client, data);
    };
  }
}
