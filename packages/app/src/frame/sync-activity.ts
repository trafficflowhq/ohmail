import { createContext, useContext, useEffect, useRef, useState, type RefObject } from "react";
import { mailboxCheckedAt } from "@ohmail/app-logic/mailboxes/pane/rows";
import type { MailboxRow } from "@ohmail/app-logic/mailboxes/pane-contract";
import { useSyncStatus } from "@ohmail/app-logic/engine";
import {
  deviceHoldings,
  pulledCount,
  mailboxErrorKey,
  serverUnreachable,
  type MailState,
  type MailboxFacts,
} from "@ohmail/app-logic/mail-state";
import { useBrowserOnline } from "@ohmail/app-logic/session/browser-online";
import { wakeDelay } from "@ohmail/app-logic/session/shared-wake";
import { SYNC_FAILURE_STREAK, syncMayRead } from "@ohmail/app-logic/session/sync-scheduler";
import { cssRect, type Point } from "@ohmail/ui/base";
import { NONE, type HostContract } from "../host/index.js";
import { useCheckDeadline } from "./use-check-deadline.js";

const POLL_MS = 5000;

/** Only the local desktop store has an index to report. */
export const SearchIndexProgress = createContext<(() => Promise<number | null>) | null>(null);

export function useActivityTrigger() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<Point | null>(null);
  const open = at !== null;
  const close = () => setAt(null);
  const toggle = () => {
    if (!trigger.current || open) {
      close();
      return;
    }
    const rect = cssRect(trigger.current);
    setAt({ x: rect.right + 16, y: rect.bottom });
  };
  return { trigger, at, open, close, toggle };
}

interface Snapshot {
  rows: readonly MailboxRow[];
  engine: HostContract["engine"];
  index: number | null;
}

/** One request at a time. The next read belongs to this open card and this session only. */
export function useActivitySnapshot(
  host: HostContract,
  open: boolean,
  trigger: RefObject<HTMLButtonElement | null>,
) {
  const readIndex = useContext(SearchIndexProgress);
  const {
    engine,
    wires: { mailboxes },
  } = host;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  useEffect(() => {
    setSnapshot(null);
    if (!open || mailboxes === NONE) return;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let due: (() => boolean) | null = null;
    const doc = trigger.current?.ownerDocument;
    const win = doc?.defaultView;
    const wake = () => {
      if (closed || !due || !due()) return;
      void read();
    };
    async function read() {
      clearTimeout(timer);
      timer = undefined;
      due = null;
      if (closed || mailboxes === NONE || !syncMayRead(engine)) return;
      if (doc?.hidden) {
        // Due but hidden: a visible return event wakes the next read, no timer is armed.
        due = () => true;
        return;
      }
      try {
        const [result, index] = await Promise.all([
          mailboxes.list({ counts: true }),
          readIndex?.().catch(() => null) ?? null,
        ]);
        if (!closed && syncMayRead(engine))
          setSnapshot(result.ok ? { engine, rows: result.value, index } : null);
      } catch {
        if (!closed) setSnapshot(null);
      }
      if (!closed) {
        due = wakeDelay(POLL_MS);
        timer = setTimeout(read, POLL_MS);
      }
    }
    doc?.addEventListener("visibilitychange", wake);
    win?.addEventListener("pageshow", wake);
    void read();
    return () => {
      closed = true;
      clearTimeout(timer);
      doc?.removeEventListener("visibilitychange", wake);
      win?.removeEventListener("pageshow", wake);
    };
  }, [engine, mailboxes, open, readIndex, trigger]);
  return open && snapshot?.engine === engine && syncMayRead(engine) ? snapshot : null;
}

export function progress(count: number | undefined, total: number | null | undefined) {
  if (
    count === undefined ||
    total == null ||
    !Number.isSafeInteger(count) ||
    !Number.isSafeInteger(total) ||
    count < 0 ||
    count >= total
  )
    return null;
  return (count * 100) / total;
}

const whole = (n: number | undefined): n is number => n !== undefined && Number.isSafeInteger(n) && n >= 0;

/**
 * The whole load, summed over the mailboxes whose count and total are both known. A mailbox
 * still waiting for its first total is left out of both sums and named in `counting`, so it
 * never withdraws the others' totals. Filing can take precedence over importing in MailState
 * while other mailboxes still load.
 */
export function loadingTotal(
  state: MailState,
  rows: readonly MailboxFacts[],
  loading: boolean,
): { count: number; total: number | null; counting: number } | null {
  const importing =
    state.key === "importing" ? { count: state.count, total: state.total, counting: 0 } : null;
  if (!loading) return importing;
  const enabled = rows.filter((m) => m.status !== "disabled");
  const known = enabled.filter((m) => whole(m.messageCount) && whole(m.hostedMessageCount));
  const held = deviceHoldings(known, pulledCount(0, known));
  if (!held) return importing;
  const counting = enabled.filter(
    (m) => m.status === "connected" && m.initialImportCompletedAt === null && !whole(m.hostedMessageCount),
  ).length;
  return { ...held, counting };
}

/** One cause for the device or account. Individual mailbox failures still belong to their rows. */
export function useSyncNotice(state: MailState, rows: readonly MailboxFacts[], rosterFailed: boolean) {
  const sync = useSyncStatus();
  const online = useBrowserOnline();
  if (sync.terminal) return "signedOutHere";
  if (sync.ownerLost) return "accountUnconfirmed";
  if (sync.standingDown) return "accountUnavailable";
  if (!online) return "offlineHere";
  if (sync.failures >= SYNC_FAILURE_STREAK) return "cannotReach";
  if (rosterFailed) return "statusUnavailable";
  if (state.key === "stale") return "staleCopy";
  if (
    rows.some(
      (m) => (m.service && m.service.state !== "ok") || (m.status !== "disabled" && m.fetching?.behind),
    )
  )
    return "checksDelayed";
  return null;
}

export type SyncNotice = ReturnType<typeof useSyncNotice>;

function problem(m: MailboxFacts) {
  if (m.syncBlockedReason === "awaiting_credentials") return "waitingSignIn";
  if (m.status === "error" || serverUnreachable(m)) {
    const { key } = mailboxErrorKey(m.errorCode, m.errorDetail);
    switch (key) {
      case "err_auth":
      case "err_oauth_sign_in_again":
      case "err_credential_unreadable":
      case "err_credential_foreign_host":
        return "waitingSignIn";
      case "err_timeout":
        return "timedOut";
      case "err_tls":
        return "certificateRefused";
      case "err_plaintext_refused":
        return "encryptionRequired";
      case "err_host_refused":
        return "hostRefused";
      case "err_port_refused":
        return "portRefused";
      case "err_storage":
        return "saveFailed";
      case "err_sync":
        return "readFailed";
      default:
        return serverUnreachable(m) ? "serverUnavailable" : "checkFailed";
    }
  }
  if (m.syncBlockedReason === "mailbox_full") return "mailboxFull";
  if (m.syncBlockedReason === "provider_unavailable") return "providerWait";
  if (m.syncBlockedReason || m.syncBlockedSince) return "syncBlocked";
  return null;
}

// The server stamps checks on its own clock. Allow a small difference from the device clock.
const CLOCK_SKEW_MS = 30_000;

export function mailboxActivity(
  rows: readonly MailboxFacts[],
  importOver: ReadonlyMap<string, boolean>,
  canLoad: boolean,
  now: number,
) {
  return rows
    .filter((m) => m.status !== "disabled")
    .map((m) => {
      const issue = problem(m);
      const connected = canLoad && !issue && m.status === "connected";
      const percent = progress(m.messageCount, m.hostedMessageCount);
      // A settled window can be smaller than its account. Only a first load can explain the gap here.
      const firstLoad = m.initialImportCompletedAt === null && importOver.get(m.id) === false;
      const loading =
        connected &&
        (percent !== null
          ? firstLoad || m.lastSyncAt === null
          : firstLoad && (m.messageCount === undefined || m.hostedMessageCount === undefined));
      const due = connected ? (m.filing?.due ?? 0) : 0;
      const checked = mailboxCheckedAt(m);
      // The inbox can finish before the whole mailbox. Never substitute a local pull on a paired desktop.
      const scan = checked === null ? null : Date.parse(checked);
      const inbox = m.inboxCheckedAt ? Date.parse(m.inboxCheckedAt) : NaN;
      const latest =
        Number.isFinite(inbox) && (scan === null || !Number.isFinite(scan) || inbox > scan) ? inbox : scan;
      const elapsed = latest === null ? null : now - latest;
      const age = elapsed !== null && elapsed < 0 && elapsed >= -CLOCK_SKEW_MS ? 0 : elapsed;
      // A connection alone says nothing about fetching. A paired desktop's own pull is not a server check.
      const eligible = connected && !loading && !due && m.fetching?.behind === false;
      const live = eligible && age !== null && age >= 0 && age < 60_000;
      return {
        m,
        issue,
        loading,
        percent,
        due,
        live,
        age,
        // A future check the clock may still reach: when Live may begin, even without a render.
        ...(eligible && age !== null && Number.isFinite(age) && age < 0
          ? { liveAt: now - age - CLOCK_SKEW_MS }
          : {}),
      };
    })
    .sort((a, b) => Number(!!b.issue) - Number(!!a.issue));
}

export type ActivityRow = ReturnType<typeof mailboxActivity>[number];

// Checks keep aging when reads fail. A closed rail arms expiry, and any future check due.
export function useCheckClock(rows: ActivityRow[], open: boolean, now: number) {
  let next = Infinity;
  for (const { live, age, liveAt, issue, loading, due } of rows) {
    next = Math.min(next, liveAt ?? Infinity);
    if (!live && (!open || issue || loading || due)) continue;
    if (age === null || !Number.isFinite(age)) continue;
    if (age < 0) {
      // The server's check sits ahead of the device clock. Re-check once the clock may have caught up.
      next = Math.min(next, now + Math.min(60_000, Math.max(1, -age - CLOCK_SKEW_MS)));
      continue;
    }
    next = Math.min(next, now + 60_000 - (age % 60_000));
  }
  useCheckDeadline(next);
}
