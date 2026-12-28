import { INVITATION_RETRY_MS, type InvitationReceipts } from "@ohmail/app-logic/notices/notice-reads";
import { localStorageDoor } from "@ohmail/app-logic/storage/durable";

const INVITATION_RECEIPTS_PREFIX = "ohmail.notices.invitations.";
const INVITATION_TIMES_PREFIX = "ohmail.notices.invitationTimes.";
const DAY_MS = 86_400_000;
const ABSENT_MS = 30 * DAY_MS;
const INVITATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function invitationReceiptsKey(scope: string): string {
  return `${INVITATION_RECEIPTS_PREFIX}${scope}:`;
}

function invitationTimesKey(scope: string): string {
  return `${INVITATION_TIMES_PREFIX}${scope}:`;
}

export function isInvitationReceiptKey(key: string, scope: string): boolean {
  return key.startsWith(invitationReceiptsKey(scope)) || key.startsWith(invitationTimesKey(scope));
}

interface Timing {
  readonly seenThroughMs: number;
  readonly endsAtMs: number | null;
}

interface Receipt extends Timing {
  /** Existing receipts have a sequence; the initial calendar snapshot has no native post. */
  readonly sequence: number | null;
}

interface AccountReceipts {
  readonly key: string;
  readonly timesKey: string;
  readonly marker: string;
  readonly handled: Set<string>;
  readonly records: Map<string, Receipt>;
  readonly inFlight: Set<string>;
  readonly retryAt: Map<string, number>;
  next: number;
  stored: boolean;
}

const door = localStorageDoor("notices.invitations");
const accounts = new Map<string, AccountReceipts>();
const awaitingRemoval = new Set<string>();

/** Cancel in-flight writes and ignore old records if the account sweep could not remove them. */
export function forgetInvitationReceipts(scope: string, mayRemain: boolean): void {
  const account = accounts.get(scope);
  account?.handled.clear();
  account?.records.clear();
  account?.retryAt.clear();
  account?.inFlight.clear();
  accounts.delete(scope);
  if (mayRemain) awaitingRemoval.add(scope);
  else awaitingRemoval.delete(scope);
}

/** Round up so a receipt needs a durable write at most once a day while its invitation stays open. */
const seenThrough = (nowMs: number): number => Math.ceil(nowMs / DAY_MS) * DAY_MS;

function parseNumber(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function readTiming(account: AccountReceipts, id: string): (Timing & { baseline: boolean }) | null {
  const [marker, day, end, kind, extra] = door.get(account.timesKey + id)?.split("/") ?? [];
  const seenThroughMs = parseNumber(day);
  const endsAtMs = parseNumber(end);
  if (
    marker !== account.marker ||
    seenThroughMs === null ||
    (end !== "-" && endsAtMs === null) ||
    (kind !== "baseline" && kind !== "posted") ||
    extra !== undefined
  ) return null;
  return { seenThroughMs, endsAtMs, baseline: kind === "baseline" };
}

function writeTiming(account: AccountReceipts, id: string, receipt: Receipt): void {
  const end = receipt.endsAtMs ?? "-";
  const kind = receipt.sequence === null ? "baseline" : "posted";
  door.set(account.timesKey + id, `${account.marker}/${receipt.seenThroughMs}/${end}/${kind}`);
}

function readAccount(scope: string, marker: string | null, nowMs: number): AccountReceipts {
  const account: AccountReceipts = {
    key: invitationReceiptsKey(scope),
    timesKey: invitationTimesKey(scope),
    marker: marker ?? crypto.randomUUID(),
    handled: new Set(),
    records: new Map(),
    inFlight: new Set(),
    retryAt: new Map(),
    next: 0,
    stored: marker !== null,
  };
  if (marker === null) return account;

  for (const entry of door.keys()) {
    if (entry.startsWith(account.key) && entry !== account.key) {
      const id = entry.slice(account.key.length);
      const [savedMarker, rawSequence, extra] = door.get(entry)?.split("/") ?? [];
      const sequence = parseNumber(rawSequence);
      if (savedMarker !== marker || sequence === null || extra !== undefined || !INVITATION_ID.test(id)) continue;

      const timing = readTiming(account, id);
      const receipt = {
        seenThroughMs: timing?.seenThroughMs ?? seenThrough(nowMs),
        endsAtMs: timing?.endsAtMs ?? null,
        sequence,
      };
      account.records.set(id, receipt);
      account.handled.add(id);
      account.next = Math.max(account.next, sequence + 1);
      if (timing === null) writeTiming(account, id, receipt);
    } else if (entry.startsWith(account.timesKey)) {
      const id = entry.slice(account.timesKey.length);
      const timing = readTiming(account, id);
      if (!timing?.baseline || !INVITATION_ID.test(id) || account.handled.has(id)) continue;
      account.records.set(id, { seenThroughMs: timing.seenThroughMs, endsAtMs: timing.endsAtMs, sequence: null });
      account.handled.add(id);
    }
  }
  return account;
}

function remember(account: AccountReceipts, id: string, receipt: Receipt): void {
  account.handled.add(id);
  account.records.set(id, receipt);
  if (!account.stored) return;
  if (receipt.sequence !== null) door.set(account.key + id, `${account.marker}/${receipt.sequence}`);
  writeTiming(account, id, receipt);
}

function settleHistory(
  account: AccountReceipts,
  open: ReadonlySet<string>,
  nowMs: number,
  endOf?: (id: string) => number | null | undefined,
): ReadonlySet<string> {
  const seen = seenThrough(nowMs);
  for (const [id, receipt] of account.records) {
    if (open.has(id)) {
      const end = endOf?.(id);
      const endsAtMs = end === undefined ? receipt.endsAtMs : end;
      const seenThroughMs = Math.max(seen, receipt.seenThroughMs);
      if (endsAtMs === receipt.endsAtMs && seenThroughMs === receipt.seenThroughMs) continue;
      const next = { ...receipt, seenThroughMs, endsAtMs };
      account.records.set(id, next);
      if (account.stored) writeTiming(account, id, next);
    } else if ((receipt.endsAtMs !== null && nowMs >= receipt.endsAtMs) || nowMs >= receipt.seenThroughMs + ABSENT_MS) {
      account.records.delete(id);
      account.handled.delete(id);
      if (account.stored) {
        if (receipt.sequence !== null) door.remove(account.key + id);
        door.remove(account.timesKey + id);
      }
    }
  }
  for (const [id, at] of account.retryAt) {
    if (nowMs >= at) account.retryAt.delete(id);
    // A clock jump back can leave a deadline far in the future; keep it at one retry away.
    else if (at - nowMs > INVITATION_RETRY_MS) account.retryAt.set(id, nowMs + INVITATION_RETRY_MS);
  }
  if (endOf === undefined) return account.handled;
  let finished: Set<string> | null = null;
  for (const id of open) {
    if (account.handled.has(id)) continue;
    const end = endOf(id);
    // A meeting already over stays quiet even if its receipt is gone; nothing is stored for it.
    // The end of a meeting without a time zone is read as UTC, so a day is left for the reader's own.
    if (typeof end === "number" && Number.isFinite(end) && end + DAY_MS < nowMs) {
      if (finished === null) finished = new Set(account.handled);
      finished.add(id);
    }
  }
  return finished ?? account.handled;
}

/** The main desktop window shares receipt history and retry deadlines across emitter replacements. */
export const desktopInvitationReceipts: InvitationReceipts = {
  handled(scope, open, nowMs, endOf) {
    const marker = awaitingRemoval.has(scope) ? null : door.get(invitationReceiptsKey(scope));
    const known = accounts.get(scope);
    if (known && marker === (known.stored ? known.marker : null)) {
      return settleHistory(known, open, nowMs, endOf);
    }

    const account = readAccount(scope, marker, nowMs);
    accounts.set(scope, account);
    if (marker === null) {
      account.stored = door.set(account.key, account.marker) === "stored";
      if (account.stored) awaitingRemoval.delete(scope);
      // The first open snapshot establishes what was already there.
      for (const id of open) {
        if (INVITATION_ID.test(id))
          remember(account, id, { sequence: null, seenThroughMs: seenThrough(nowMs), endsAtMs: endOf?.(id) ?? null });
      }
    }
    return settleHistory(account, open, nowMs, endOf);
  },
  retryAt: (scope, event) => accounts.get(scope)?.retryAt.get(event),
  post(scope, event, nowMs, endsAtMs, send) {
    const account = accounts.get(scope);
    if (
      !account ||
      account.handled.has(event) ||
      account.inFlight.has(event) ||
      nowMs < (account.retryAt.get(event) ?? -Infinity)
    ) return false;

    account.retryAt.set(event, nowMs + INVITATION_RETRY_MS);
    account.inFlight.add(event);
    const finish = (accepted: boolean): boolean => {
      account.inFlight.delete(event);
      if (accepted && accounts.get(scope) === account) {
        account.retryAt.delete(event);
        remember(account, event, {
          sequence: account.next++,
          seenThroughMs: seenThrough(nowMs),
          endsAtMs: endsAtMs ?? null,
        });
      }
      return accepted;
    };
    try {
      const accepted = send();
      return typeof accepted === "object" ? accepted.then(finish, () => finish(false)) : finish(accepted === true);
    } catch {
      return finish(false);
    }
  },
};
