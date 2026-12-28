"use client";

/**
 * A MAILBOX AGAINST ITS SERVER, AND ITS FILINGS THAT WAIT: the two readers of an opened row. The check is one press, one sentence back, and reads only;
 * the filings are re-read when the row's own figures move, and their two presses move no mail here.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { readSelfCheck } from "@trafficflow/core/diagnostics/light";
import type { MailboxId } from "../connect/types.js";
import { NONE, type FilingCalls, type None, type PaneCalls } from "./calls.js";
import { filingGroupsOf, type FilingGroup } from "./filings.js";
import type { SelfCheckPress } from "./self-check.js";
import type { MailboxRow } from "./types.js";

export interface SelfChecks {
  readonly press: (id: MailboxId) => SelfCheckPress;
  run(id: MailboxId): void;
}

export function useSelfChecks(check: PaneCalls["selfCheck"]): SelfChecks {
  const [press, setPress] = useState<Readonly<Record<string, SelfCheckPress>>>({});
  const run = useCallback(
    (id: MailboxId): void => {
      if (check === NONE) return;
      setPress((p) => ({ ...p, [id]: { k: "busy" } }));
      void check(id).then((answer) => {
        const reading = answer.ok ? readSelfCheck(answer.value) : null;
        const next: SelfCheckPress =
          reading !== null && reading.mailboxId === id ? { k: "read", check: reading } : { k: "failed" };
        setPress((p) => ({ ...p, [id]: next }));
      });
    },
    [check],
  );
  return { press: (id) => press[id] ?? { k: "rest" }, run };
}

export type FilingsRead =
  | { readonly k: "loading" }
  | { readonly k: "read"; readonly groups: FilingGroup[] }
  | { readonly k: "unread" };
export type FilingsNote =
  { readonly k: "retried" | "left"; readonly count: number } | { readonly k: "failed" | "elsewhere" } | null;

export interface Filings {
  readonly read: FilingsRead;
  readonly busy: boolean;
  readonly note: FilingsNote;
  retry(folder: string): void;
  leave(folder: string, through: string): void;
}

/** A refusal that may pass by itself: no answer (0), a server's own fault, too slow or too many. */
const passing = (status: number): boolean =>
  status === 0 || status >= 500 || status === 408 || status === 429;

/** One opened row's filings: read again when its own figures move; no clock of its own, the facts' poll is it. */
export function useFilings(calls: FilingCalls | None, m: MailboxRow, refreshMailState: () => void): Filings {
  const wire = calls;
  const [read, setRead] = useState<FilingsRead>({ k: "loading" });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<FilingsNote>(null);
  const alive = useRef(false);
  /** Rises with every load; only the newest load may publish its answer. */
  const latest = useRef(0);
  /** The last published read failed for now (no answer, or a busy server); the next poll of the row retries it. */
  const retryOnPoll = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      latest.current += 1;
    };
  }, []);
  const load = useCallback(async (): Promise<void> => {
    retryOnPoll.current = false;
    if (wire === NONE) return;
    const ticket = ++latest.current;
    const answer = await wire.read(m.id);
    const groups = answer.ok ? filingGroupsOf(answer.value, m.id) : null;
    if (alive.current && ticket === latest.current) {
      retryOnPoll.current = !answer.ok && passing(answer.refusal.status);
      setRead(groups === null ? { k: "unread" } : { k: "read", groups });
    }
  }, [m.id, wire]);
  const f = m.filing;
  useEffect(() => {
    void load();
    return () => {
      /* A trigger that moved (or a wire gone to NONE) strands any read still in flight. */
      latest.current += 1;
    };
  }, [
    load,
    f?.stuck,
    f?.stuckSince,
    f?.deferred,
    f?.nextAttemptAt,
    f?.stuckRefusalClass,
    f?.lastRefusalClass,
    f?.oldestPendingAt,
    m.pendingMoves,
  ]);
  useEffect(() => {
    if (f?.asOf !== undefined && retryOnPoll.current) void load();
  }, [f?.asOf, load]);

  const pressed = (act: () => Promise<FilingsNote>): void => {
    setBusy(true);
    setNote(null);
    void act().then(async (next) => {
      refreshMailState();
      await load();
      if (!alive.current) return;
      setNote(next);
      setBusy(false);
    });
  };
  const failed = (status: number): FilingsNote => (status === 409 ? { k: "elsewhere" } : { k: "failed" });
  return {
    read,
    busy,
    note,
    retry: (folder) => {
      if (wire === NONE) return;
      pressed(async () => {
        const a = await wire.retry(m.id, folder);
        return a.ok ? { k: "retried", count: a.value.reset } : failed(a.refusal.status);
      });
    },
    leave: (folder, through) => {
      if (wire === NONE) return;
      pressed(async () => {
        const a = await wire.leave(m.id, folder, through);
        return a.ok ? { k: "left", count: a.value.settled } : failed(a.refusal.status);
      });
    },
  };
}
