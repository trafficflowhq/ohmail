import { createContext, useContext, useEffect, useState, type RefObject } from "react";
import { useSyncStatus } from "@ohmail/app-logic/engine";
import {
  HOLDINGS_SILENT_KEYS,
  deviceHoldings,
  pulledCount,
  type MailState,
  type MailboxFacts,
} from "@ohmail/app-logic/mail-state";
import { SYNC_FAILURE_STREAK, syncMayRead } from "@ohmail/app-logic/session/sync-scheduler";
import { NONE, type HostContract } from "../host/index.js";

const POLL_MS = 5000;

/** Only the local desktop store has an index to report. */
export const SearchIndexProgress = createContext<(() => Promise<number | null>) | null>(null);

interface Snapshot {
  rows: readonly MailboxFacts[];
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
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      if (closed || mailboxes === NONE || !syncMayRead(engine)) return;
      if (!trigger.current?.ownerDocument.hidden) {
        try {
          const [result, index] = await Promise.all([
            mailboxes.list({ counts: true }),
            readIndex?.().catch(() => null) ?? null,
          ]);
          if (!closed && syncMayRead(engine)) setSnapshot(result.ok ? { rows: result.value, index } : null);
        } catch {
          if (!closed) setSnapshot(null);
        }
      }
      if (!closed) timer = setTimeout(read, POLL_MS);
    }
    void read();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [engine, mailboxes, open, readIndex, trigger]);
  return open ? snapshot : null;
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
  return Math.floor((count * 100) / total);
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

/** Catch-up is live work. On desktop a quiet pull can mask the failure verdict in MailState. */
export function useCanLoadMail(state: MailState) {
  const sync = useSyncStatus();
  return (
    !sync.standingDown &&
    !sync.ownerLost &&
    sync.failures < SYNC_FAILURE_STREAK &&
    (state.key === "catchingUp" || !HOLDINGS_SILENT_KEYS.includes(state.key))
  );
}

export function activeMailboxes(
  rows: readonly MailboxFacts[],
  importOver: ReadonlyMap<string, boolean>,
  canLoad: boolean,
) {
  return rows.flatMap((m) => {
    if (m.status === "disabled") return [];
    const issue = m.status === "error";
    const percent = progress(m.messageCount, m.hostedMessageCount);
    // A settled window can be smaller than its account. Only a first load can explain the gap here.
    const firstLoad = m.initialImportCompletedAt === null && importOver.get(m.id) === false;
    const loading =
      canLoad &&
      m.status === "connected" &&
      (percent !== null
        ? firstLoad || m.lastSyncAt === null
        : firstLoad && (m.messageCount === undefined || m.hostedMessageCount === undefined));
    const due = m.status === "connected" ? (m.filing?.due ?? 0) : 0;
    return issue || loading || due > 0 ? [{ m, issue, loading, percent, due }] : [];
  });
}
