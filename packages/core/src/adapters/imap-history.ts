import { epochOf, sameEpoch } from "../epoch.js";
import type { FolderKeys } from "./imap-types.js";

const MAILBOX_UID_LIMIT = 65_536;
const PROCESS_UID_LIMIT = MAILBOX_UID_LIMIT * 8;
let reservedUids = 0;

interface Membership {
  keys: FolderKeys;
  present?: number[];
  expires: number;
}

/** Reservations cover concurrent enumerations as well as retained membership. */
export class HistoryMembership {
  private readonly folders = new Map<string, Membership>();
  private heldUids = 0;

  has(folder: string): boolean {
    return this.folders.has(folder);
  }

  read(folder: string, keys: FolderKeys, now: number): number[] | undefined {
    const entry = this.folders.get(folder);
    if (
      entry?.present &&
      sameEpoch(epochOf(entry.keys.uidValidity), epochOf(keys.uidValidity)) &&
      entry.keys.uidNext === keys.uidNext &&
      entry.keys.messages === keys.messages &&
      entry.expires > now
    )
      return entry.present;
    this.drop(folder);
    return undefined;
  }

  reserve(folder: string, keys: FolderKeys, expires: number): boolean {
    this.drop(folder);
    if (keys.messages > MAILBOX_UID_LIMIT - this.heldUids || keys.messages > PROCESS_UID_LIMIT - reservedUids)
      return false;
    this.folders.set(folder, { keys, expires });
    this.heldUids += keys.messages;
    reservedUids += keys.messages;
    return true;
  }

  remember(folder: string, uids: number[]): void {
    const entry = this.folders.get(folder);
    if (
      entry &&
      uids.length === entry.keys.messages &&
      uids.every((uid) => Number.isSafeInteger(uid) && uid > 0 && uid < entry.keys.uidNext)
    )
      entry.present = uids.sort((a, b) => a - b);
    else this.drop(folder);
  }

  drop(folder: string): void {
    const entry = this.folders.get(folder);
    if (!entry) return;
    this.folders.delete(folder);
    this.heldUids -= entry.keys.messages;
    reservedUids -= entry.keys.messages;
  }

  prune(now: number): void {
    for (const [folder, entry] of this.folders) if (entry.expires <= now) this.drop(folder);
  }

  clear(): void {
    for (const folder of this.folders.keys()) this.drop(folder);
  }
}

/** Read a bounded slice of a validated, sorted membership snapshot. */
export function membershipWindow(uids: number[], from: number, through: number): number[] {
  let left = 0;
  let right = uids.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (uids[middle]! < from) left = middle + 1;
    else right = middle;
  }
  const start = left;
  while (left < uids.length && uids[left]! <= through) left++;
  return uids.slice(start, left);
}

export const HISTORY_TURN_MS = 25_000;

export function historyPolicy(host: string, condstore: boolean) {
  switch (host.trim().toLowerCase().replace(/\.$/, "")) {
    case "imap.gmail.com":
    case "imap.googlemail.com":
      return { provider: "gmail" as const, candidates: 375, bodyUids: 125 };
    case "outlook.office365.com":
      if (!condstore) return { provider: "exchange" as const, candidates: 600, bodyUids: 150 };
  }
  return undefined;
}

export const MAX_PROVIDER_WAIT_MS = 15 * 60 * 1000;
const CONNECTION_NOUN = "(?:(?:simultaneous|concurrent|open) )?(?:imap )?connections";
const CONNECTION_REFUSAL = new RegExp(
  `(?:too many ${CONNECTION_NOUN}|maximum number of ${CONNECTION_NOUN}(?: (?:from user(?:[+]ip)?|per user))? exceeded)`,
);
/** Provider bandwidth and connection refusals come in many wordings; match plain phrases. */
function quotaAlert(message: string): boolean {
  const text = message.toLowerCase().replace(/[ \t]+/g, " ");
  return (
    /(?:exceeded (?:command|bandwidth)|bandwidth limits|bandwidth limit exceeded)/.test(text) ||
    // The server's own limit: not another protocol's, and not one it says was kept.
    /(?<!\b(?:no|not|smtp|pop3?|submission) )\bconnection limit exceeded\b/.test(text) ||
    CONNECTION_REFUSAL.test(text)
  );
}

/** ImapFlow codes whose errors carry the BYE reason text. */
const BYE_REASON_CODES = new Set(["NoConnection", "ClosedAfterConnectTLS", "ClosedAfterConnectText"]);

export function providerRefusal(error: unknown): { wait: number; alert?: true } | undefined {
  // Wrapped refusals may hide the longer wait deeper in the cause chain; keep the largest one.
  let bestWait = 0;
  for (let hops = 0; error && hops < 8; hops++) {
    const { code, serverResponseCode, throttleReset, responseText, response, reason, cause } = error as {
      code?: unknown;
      serverResponseCode?: unknown;
      throttleReset?: unknown;
      responseText?: unknown;
      response?: { attributes?: Array<{ section?: Array<{ value?: unknown }> }> };
      reason?: unknown;
      cause?: unknown;
    };
    // Some commands, including FETCH, forward the parsed tagged reply without lifting its status code.
    const rawStatus = serverResponseCode ?? response?.attributes?.[0]?.section?.[0]?.value;
    const status = typeof rawStatus === "string" ? rawStatus.toUpperCase().trim() : undefined;
    const message = status === "ALERT" ? responseText : typeof code === "string" && BYE_REASON_CODES.has(code) ? reason : undefined;
    if (typeof message === "string" && quotaAlert(message)) return { wait: MAX_PROVIDER_WAIT_MS, alert: true };
    const hopWait = typeof throttleReset === "number" && Number.isSafeInteger(throttleReset) && throttleReset > 0
      ? Math.min(throttleReset, MAX_PROVIDER_WAIT_MS) : 0;
    if (hopWait || code === "ETHROTTLE" || status === "LIMIT" || status === "UNAVAILABLE") {
      bestWait = Math.max(bestWait, Math.max(5_000, hopWait));
    }
    error = cause;
  }
  return bestWait ? { wait: bestWait } : undefined;
}

const HOUR_MS = 60 * 60 * 1000;
export const HISTORY_DAY_MS = 24 * HOUR_MS;
export const HISTORY_DAILY_BYTES = 2 * 1024 * 1024 * 1024;

export interface ImapHistoryState {
  cooldownUntil: number;
  rate: number;
  buckets: Array<[expiry: number, bytes: number]>;
  genericWindow?: { startedAt: number; used: number };
}

/** The host serializes each update for the mailbox, before a literal is admitted. */
export interface ImapHistoryStore {
  read(): Promise<ImapHistoryState | null>;
  update(change: (previous: ImapHistoryState | null) => ImapHistoryState): Promise<void>;
}

export function historyExpiry(at: number): number {
  return Math.ceil(at / HOUR_MS) * HOUR_MS + HISTORY_DAY_MS;
}

const HISTORY_RATE_FLOOR = 1 / 8;

export class HistoryPace {
  rate = 1;
  cooldownUntil = 0;
  private clean = 0;
  private slow = 0;
  private readonly bytesByExpiry = new Map<number, number>();
  private bytes = 0;
  private lastActive: number;

  constructor(now: number, state?: ImapHistoryState | null) {
    this.lastActive = now;
    if (state) {
      this.rate = Math.max(HISTORY_RATE_FLOOR, state.rate);
      this.cooldownUntil = Math.min(state.cooldownUntil, now + MAX_PROVIDER_WAIT_MS);
      for (const [expiry, bytes] of state.buckets) this.add(expiry, bytes);
    } else {
      // A newly metered mailbox may already have used part of its allowance.
      this.add(now + HISTORY_DAY_MS, HISTORY_DAILY_BYTES / 2);
    }
  }

  snapshot(now: number): ImapHistoryState {
    this.remaining(now);
    return { rate: this.rate, cooldownUntil: this.cooldownUntil, buckets: [...this.bytesByExpiry] };
  }

  eligible(now: number, bytes: number): number {
    this.remaining(now);
    let available = HISTORY_DAILY_BYTES - this.bytes;
    if (bytes <= available) return now;
    for (const [expiry, charge] of [...this.bytesByExpiry].sort(([a], [b]) => a - b)) {
      available += charge;
      if (bytes <= available) return expiry;
    }
    return now + HISTORY_DAY_MS;
  }

  add(expiry: number, bytes: number): void {
    const previous = this.bytesByExpiry.get(expiry) ?? 0;
    const next = Math.max(0, previous + bytes);
    if (next === 0) this.bytesByExpiry.delete(expiry);
    else this.bytesByExpiry.set(expiry, next);
    this.bytes += next - previous;
  }

  recordTurn(elapsed: number, targetMs = HISTORY_TURN_MS): void {
    if (elapsed >= targetMs) {
      this.clean = 0;
      if (++this.slow >= 2) this.reduceRate();
    } else {
      this.slow = 0;
      if (++this.clean >= 5) {
        this.rate = Math.min(1, this.rate * 2);
        this.clean = 0;
      }
    }
  }

  reduceRate(): void {
    this.rate = Math.max(HISTORY_RATE_FLOOR, this.rate / 2);
    this.clean = this.slow = 0;
  }

  touch(now: number): void {
    this.lastActive = now;
  }

  expired(now: number): boolean {
    return now >= this.cooldownUntil && now - this.lastActive > HISTORY_DAY_MS + HOUR_MS;
  }

  remaining(now: number): number {
    for (const [expiry, bytes] of this.bytesByExpiry) {
      if (expiry <= now) {
        this.bytes -= bytes;
        this.bytesByExpiry.delete(expiry);
      }
    }
    return Math.max(0, HISTORY_DAILY_BYTES - this.bytes);
  }

  charge(now: number, bytes: number): void {
    if (bytes === 0) return;
    // Round up: each bucket remains charged for at least a full day.
    this.add(historyExpiry(now), bytes);
  }
}

const processPaces = new Map<string, HistoryPace>();

/** A reconnect in this process keeps the provider's wait, rate and byte allowance. */
export function historyPace(key: string, now: number): HistoryPace {
  let pace = processPaces.get(key);
  if (pace === undefined) {
    for (const [id, entry] of processPaces) if (entry.expired(now)) processPaces.delete(id);
    pace = new HistoryPace(now);
    processPaces.set(key, pace);
  }
  pace.touch(now);
  return pace;
}
