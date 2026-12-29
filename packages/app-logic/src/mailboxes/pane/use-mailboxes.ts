"use client";

/**
 * THE MAILBOXES PANE'S LIST, read through the shell's wire: counts when the pane opens or a sync settles, and a tick that keeps a young
 * mailbox's row true, and the last rows kept over a refused read. A write answered is
 * shown only over a read issued after it ("record, then paint"): past a bound the rows are withheld and a sentence
 * stands in their place until such a read answers.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Refusal } from "../connect/types.js";
import { hasMailboxFailure } from "../../mail-state/mail-state.js";
import { NONE, type PaneCalls } from "./calls.js";
import {
  COUNT_TICKS,
  firstReadRunning,
  importStamp,
  mailboxCheckedAt,
  TICK_MS,
  WRITE_SETTLE_MS,
  useLatestWins,
  type LatestWins,
} from "./rows.js";
import type { ConnectAllowance, MailboxRow } from "./types.js";

export interface MailboxesInput {
  readonly roster?: readonly MailboxRow[] | undefined;
  readonly wire: Pick<PaneCalls, "list" | "allowance">;
  /** Nobody is looking: the tick reads nothing (the clock still moves). */
  readonly hidden: () => boolean;
}

export interface MailboxesList {
  /** The account's rows; `null` until a read answered. */
  readonly rows: readonly MailboxRow[] | null;
  /** The last read was refused: the rows stay as they were, and this says why. */
  readonly refused: Refusal | null;
  /** A write answered and no read since its bound: the rows from before it are withheld. */
  readonly behind: boolean;
  /** The clock the relative stamps read, moved by the tick. */
  readonly now: number;
  /** Whether another mailbox may be connected, once read; `null` while unread. */
  readonly allowance: ConnectAllowance | null;
  readonly allowanceRead: boolean;
  /** Read the list again; `true` when it answered. */
  refresh(): Promise<boolean>;
  /** Watch for a newer completed scan after an accepted Sync now request. */
  expectSync(id: string, requestedAt: number): void;
  /** After a write the server answered: `true` once a read issued after it answered, inside the bound. */
  afterWrite(): Promise<boolean>;
  /** Read the allowance again (the pane does on every return to rest). */
  readAllowance(): void;
  /** A row a press answered, folded in at once; the count it never carries is kept. */
  fold(row: MailboxRow): void;
  /** A press's own channel of the ordering rule: its answer retires every read issued before it. */
  readonly wins: () => LatestWins;
  /** The pane still stands. */
  readonly alive: { readonly current: boolean };
}

const UNKNOWN: ConnectAllowance = Object.freeze({ emailVerified: null, access: null });

/**
 * A countless answer keeps each row's last count, matched on its id. `0` is a count; absent is not. Returns the new
 * answer itself when nothing was carried, so an unchanged poll draws nothing new.
 */
export function carryCounts(
  prev: readonly MailboxRow[] | null,
  got: readonly MailboxRow[],
): readonly MailboxRow[] {
  if (prev === null) return got;
  let carriedAny = false;
  const merged = got.map((m) => {
    if (m.messageCount !== undefined) return m;
    const carried = prev.find((p) => p.id === m.id)?.messageCount;
    if (carried === undefined) return m;
    carriedAny = true;
    return { ...m, messageCount: carried };
  });
  return carriedAny ? merged : got;
}

function useAlive(): { current: boolean } {
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

function syncSettled(
  previous: readonly MailboxRow[] | null,
  rows: readonly MailboxRow[],
  awaiting: Map<string, number>,
  recovery: Map<string, number>,
): boolean {
  const byId = new Map(previous?.map((row) => [row.id, row]));
  let settled = false;
  for (const row of rows) {
    const before = byId.get(row.id);
    byId.delete(row.id);
    const stamp = mailboxCheckedAt(row);
    const imported = importStamp(row);
    // A mailbox already imported at its first appearance: its count is owed at once, even in error.
    if (
      previous !== null &&
      !before &&
      (row.status === "connected" || row.status === "error") &&
      imported !== null &&
      imported !== undefined
    ) {
      settled = true;
    }
    const failed = (row.status === "connected" || row.status === "error") && hasMailboxFailure(row);
    if (row.status !== "connected" || failed) {
      // Keep a failed row's stamp so a recovery a poll later still earns its count; anything else drops it.
      if (failed) {
        const at = stamp === null ? NaN : Date.parse(stamp);
        if (Number.isFinite(at)) recovery.set(row.id, at);
        else recovery.delete(row.id);
      } else {
        recovery.delete(row.id);
      }
      continue;
    }
    const requested = awaiting.get(row.id);
    if (stamp && requested !== undefined && Date.parse(stamp) >= requested) {
      awaiting.delete(row.id);
      settled = true;
    }
    // A recovered mailbox: the error's own count is spent once a newer check arrives. An older server
    // omits the import stamp entirely, so only an explicit null (import still in progress) holds it back.
    const saved = recovery.get(row.id);
    if (saved !== undefined && stamp !== null) {
      const at = Date.parse(stamp);
      if (Number.isFinite(at) && at > saved && imported !== null) {
        recovery.delete(row.id);
        settled = true;
      }
    }
    if (previous === null) continue;
    if (imported === undefined) {
      if (stamp && (!before || mailboxCheckedAt(before) === null)) settled = true;
    } else if (imported !== null && before && importStamp(before) === null) {
      settled = true;
    }
  }
  for (const id of byId.keys()) recovery.delete(id);
  return settled;
}

function useAllowance(latest: { current: MailboxesInput }, alive: { current: boolean }) {
  const [allowance, setAllowance] = useState<ConnectAllowance | null>(null);
  const [allowanceRead, setAllowanceRead] = useState(false);
  const readAllowance = useCallback((): void => {
    const ask = latest.current.wire.allowance;
    if (ask === NONE) {
      setAllowance(UNKNOWN);
      setAllowanceRead(true);
      return;
    }
    void ask().then((answer) => {
      if (!alive.current) return;
      // Unreadable is unknown, and an unknown withholds nothing.
      setAllowance(answer.ok ? answer.value : UNKNOWN);
      setAllowanceRead(true);
    });
  }, [alive, latest]);

  return { allowance, allowanceRead, readAllowance };
}

/**
 * The list as the pane opens, and every tick while somebody looks. A first reading adds mail by the minute, so the
 * figure beside it keeps up with it; at rest a count is read once.
 */
function useTick(
  latest: { readonly current: MailboxesInput },
  countedRows: { readonly current: readonly MailboxRow[] | null },
  read: (counts: boolean) => Promise<boolean>,
  setNow: (now: number) => void,
): void {
  useEffect(() => {
    void read(true);
    let uncounted = 0;
    const id = setInterval(() => {
      setNow(Date.now());
      if (latest.current.hidden()) return;
      uncounted = countedRows.current?.some(firstReadRunning) ? uncounted + 1 : 0;
      const counts = uncounted === COUNT_TICKS;
      if (counts) uncounted = 0;
      void read(counts);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [latest, countedRows, read, setNow]);
}

export function useMailboxes(input: MailboxesInput): MailboxesList {
  const latest = useRef(input);
  latest.current = input;
  const alive = useAlive();
  const wins = useLatestWins(alive);
  const [rows, setRows] = useState<readonly MailboxRow[] | null>(null);
  // The tick judges a first reading on the rows it displays, which carry their counts; the last wire
  // answer alone drops them again on every countless read.
  const countedRows = useRef(rows);
  countedRows.current = rows;
  const [refused, setRefused] = useState<Refusal | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const allowance = useAllowance(latest, alive);
  const writes = useRef(0);
  const owed = useRef(false);
  const [behind, setBehind] = useState(false);
  const lastRead = useRef<readonly MailboxRow[] | null>(null);
  const awaitingSync = useRef(new Map<string, number>());
  const recovery = useRef(new Map<string, number>());
  const countsOwed = useRef(false);
  const counting = useRef(false);

  const expectSync = useCallback((id: string, requestedAt: number) => {
    awaitingSync.current.set(id, Math.max(requestedAt, awaitingSync.current.get(id) ?? 0));
  }, []);

  const read = useCallback(
    async function read(counts: boolean): Promise<boolean> {
      if (latest.current.roster) return true;
      const mine = wins();
      const epoch = writes.current;
      const answer = await latest.current.wire.list({ counts });
      if (!answer.ok) {
        // A refused read is not an empty list: the rows stay, and the refusal says why.
        if (mine.claim()) setRefused(answer.refusal);
        return false;
      }
      const accepted = mine.claim();
      if (accepted) {
        if (syncSettled(lastRead.current, answer.value, awaitingSync.current, recovery.current) && !counts) {
          countsOwed.current = true;
        }
        // The first list after a failed opening has no counts to carry, so a count is still owed.
        if (lastRead.current === null && !counts && answer.value.some((m) => m.messageCount === undefined)) {
          countsOwed.current = true;
        }
        lastRead.current = answer.value;
        setRows((prev) => carryCounts(prev, answer.value));
        setRefused(null);
        // Only an applied list settles the write: a superseded read says nothing.
        if (epoch === writes.current && owed.current) {
          owed.current = false;
          if (alive.current) setBehind(false);
        }
      }
      if (!counts && accepted && countsOwed.current && !counting.current) {
        countsOwed.current = false;
        counting.current = true;
        try {
          if (!(await read(true))) countsOwed.current = true;
        } finally {
          counting.current = false;
        }
      }
      return !counts || accepted;
    },
    [alive, wins],
  );
  const refresh = useCallback(() => read(false), [read]);

  const afterWrite = useCallback(async (): Promise<boolean> => {
    writes.current += 1;
    owed.current = true;
    wins().publish();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      read(false),
      new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), WRITE_SETTLE_MS);
      }),
    ]);
    clearTimeout(timer);
    if (!owed.current) return true;
    if (alive.current) setBehind(true);
    return false;
  }, [alive, read, wins]);

  const fold = useCallback((row: MailboxRow): void => {
    setRows((list) =>
      list === null
        ? list
        : list.map((it) =>
            it.id === row.id ? { ...it, ...row, messageCount: row.messageCount ?? it.messageCount } : it,
          ),
    );
  }, []);

  useTick(latest, countedRows, read, setNow);

  return {
    rows: input.roster ?? rows,
    refused,
    behind,
    now,
    ...allowance,
    refresh,
    afterWrite,
    expectSync,
    fold,
    wins,
    alive,
  };
}
