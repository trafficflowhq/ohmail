"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { mailboxCheckedAt, VIEW_OF_FOLDER } from "@ohmail/client-engine";
import type { EngineMessage, FirstReadProjection } from "@ohmail/wire";
import { useBrowserOnline } from "./browser-online.js";
import { useDemoMode, useEngine } from "../engine/context.js";
import { mailboxErrorNeedsAction, serverUnreachable, type MailboxFacts } from "../mail-state/mail-state.js";
import type { MailboxProbe } from "../mail-state/mail-state-binding.js";

const SETTLE_POLL_MS = 2_000;
// One deadline includes the request, mailbox reads and both drains.
const SETTLE_CAP_MS = 5_000;
export const PULL_KEY = "p";

interface PullCheck {
  since: number;
  retryCount?: number;
  answer?: MailboxFacts;
}

type CheckedLetter = Pick<EngineMessage, "id" | "mailboxId" | "sortAt" | "date"> & { folder: string };

/** New mail stands in the Ohbox, or where a rule put it at once: News, by either of its folder's names, or Receipts. */
function isNewMailAt(folder: string): boolean {
  const view = VIEW_OF_FOLDER[folder as keyof typeof VIEW_OF_FOLDER];
  return view === "ohbox" || view === "reads" || view === "receipts";
}

/** How much older than the newest letter of its mailbox a letter may be that was only late on its way. */
const LATE_ON_ITS_WAY_MS = 86_400_000;

const timeOf = (letter: Pick<CheckedLetter, "sortAt" | "date">): number =>
  Date.parse(letter.sortAt ?? letter.date ?? "");

/**
 * What a check brought, told from the letters that were there before it. A mailbox whose older mail is still being
 * brought in gets letters from the past beside it: one much older than the newest already there did not just come. A
 * mailbox without a letter, or whose newest names a day to come, is measured from `since`, when the check was asked.
 */
function newMailSince(letters: readonly { id: string; entity: CheckedLetter }[]) {
  const before = new Set<string>();
  const newest = new Map<string, number>();
  for (const { id, entity: letter } of letters) {
    before.add(id);
    const at = timeOf(letter);
    if (at > (newest.get(letter.mailboxId) ?? -Infinity)) newest.set(letter.mailboxId, at);
  }
  return (letter: CheckedLetter, since: number): boolean =>
    !before.has(letter.id) &&
    isNewMailAt(letter.folder) &&
    !(timeOf(letter) < Math.min(newest.get(letter.mailboxId) ?? since, since) - LATE_ON_ITS_WAY_MS);
}

export function pullChecked(row: MailboxFacts, since: number) {
  return [row.inboxCheckedAt, mailboxCheckedAt(row)].some((at) => at && Date.parse(at) >= since);
}

export interface PullBinding {
  available: boolean;
  pulling: boolean;
  pull: () => void;
  retry?: () => void;
  checking?: number;
  checks?: ReadonlyMap<string, PullCheck>;
  result?: { key: string; mailboxId?: string; waitingFor?: string };
  /** Newly mirrored messages, only after a successful check. */
  arrived?: number;
}

/** A fresh local scan answers a check begun after the outage: the old stamp is stale, the answer silent about it. */
function answersRecovery<Row extends MailboxFacts>(row: Row, answer: MailboxFacts, since: number): boolean {
  return (
    typeof row.unreachableSince === "string" &&
    Date.parse(row.unreachableSince) < since &&
    answer.status === "connected" &&
    pullChecked(answer, since) &&
    !("hostedLastSyncAt" in row) &&
    !("hostedLastSyncAt" in answer) &&
    !("unreachableSince" in answer)
  );
}

/** The mailboxes as the last pull found them, each until its own row has read that check. */
export function withPullAnswers<Row extends MailboxFacts>(
  rows: readonly Row[],
  checks: PullBinding["checks"],
): Row[] {
  return rows.map((row) => {
    const check = checks?.get(row.id);
    if (!check?.answer || row.status === "disabled" || pullChecked(row, check.since)) return row;
    const merged: Row = { ...row, ...check.answer };
    if (answersRecovery(row, check.answer, check.since)) delete merged.unreachableSince;
    return merged;
  });
}

/**
 * THE ONE BINDING, HANDED: what binds it (the mail ground, once a frame) provides it here, and every part that draws a
 * pull reads it (the rail's foot, a list under a finger, a place's head or menu), so a finger, a press and `p` are one
 * flight.
 * Null where nothing binds one.
 */
export const PullContext = createContext<PullBinding | null>(null);

/** The handed binding where it can pull now, else null: a part offers no pull then. */
export function usePull(): PullBinding | null {
  const binding = useContext(PullContext);
  return binding !== null && binding.available ? binding : null;
}

const SYNC_ACTIVITY_DELAY_MS = 150;

/** Show sustained background work without flashing the pull arrow for a quick poll. */
export function usePullSyncActivity(available: boolean): boolean {
  const engine = useEngine();
  const [activeEngine, setActiveEngine] = useState<Engine | null>(null);
  useEffect(() => {
    setActiveEngine(null);
    if (!available || !engine.subscribeSyncActivity || !engine.syncInFlight) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let shown = false;
    const update = (): void => {
      if (engine.syncInFlight()) {
        if (shown || timer !== undefined) return;
        timer = setTimeout(() => {
          timer = undefined;
          shown = true;
          setActiveEngine(engine);
        }, SYNC_ACTIVITY_DELAY_MS);
        return;
      }
      clearTimeout(timer);
      timer = undefined;
      if (shown) {
        shown = false;
        setActiveEngine(null);
      }
    };
    const unsubscribe = engine.subscribeSyncActivity(update);
    update();
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [available, engine]);
  return available && activeEngine === engine;
}

type Engine = ReturnType<typeof useEngine>;

type Result = PullBinding["result"] | { arrived: number };

interface PullGate {
  running: boolean;
  requesting: boolean;
  limitedUntil: number;
  retryAt: number;
}

/** One probe row against this pull's request: who is failing, and who has settled. */
function settleRow(
  row: MailboxFacts & FirstReadProjection,
  requested: Map<string, PullCheck>,
  failing: Set<string>,
  remaining: Set<string>,
): void {
  const check = requested.get(row.id);
  // A mailbox the user disconnected is gone, not failing: its check, cached
  // answer and arrival eligibility retire with it.
  if (row.status === "disabled") {
    failing.delete(row.id);
    remaining.delete(row.id);
    requested.delete(row.id);
    return;
  }
  // An existing outage stays visible until a successful scan. Only a new
  // failure counts as the answer to this retry.
  const retrying =
    row.status === "error" &&
    check?.retryCount !== undefined &&
    "retryCount" in row &&
    row.retryCount === check.retryCount &&
    !mailboxErrorNeedsAction(row);
  const failed =
    !retrying &&
    (serverUnreachable(row) ||
      row.status === "error" ||
      row.syncBlockedReason === "awaiting_credentials" ||
      row.syncBlockedReason === "provider_unavailable");
  if (failed) failing.add(row.id);
  else if (check ? !retrying && pullChecked(row, check.since) : !retrying) failing.delete(row.id);
  // A paired desktop's local pull cannot settle a hosted request.
  if (check && (failed || (!retrying && pullChecked(row, check.since)))) {
    requested.set(row.id, { ...check, answer: row });
    remaining.delete(row.id);
  }
}

async function pullOnce(
  engine: Engine,
  probe: MailboxProbe | undefined,
  alive: { readonly current: boolean },
  gate: PullGate,
  checking: (count: number, checks: ReadonlyMap<string, PullCheck>) => void,
): Promise<Result> {
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Result = { key: "pullPending" };
  const deadline = new Promise<Result>((resolve) => {
    timer = setTimeout(() => {
      expired = true;
      resolve(pending);
    }, SETTLE_CAP_MS);
  });
  const active = () => alive.current && !expired;
  const check = async (): Promise<Result> => {
    const isNew = newMailSince(engine.read().entries<CheckedLetter>("message"));
    // Show already stored mail even while the pull request is still in flight.
    void engine.syncOnce().catch(() => undefined);
    // The transport deadline can outlast the visible check.
    gate.requesting = true;
    const rang = await engine
      .requestPull(undefined, (wait) => {
        gate.limitedUntil = performance.now() + Math.max(SETTLE_CAP_MS, wait ?? 0);
      })
      .finally(() => {
        gate.requesting = false;
      });
    if (!active()) return;
    if (!rang) return gate.limitedUntil > performance.now() ? undefined : { key: "pullFailed" };
    if (rang.fetching?.behind === true) return { key: "pullPaused" };
    const requested = new Map<string, PullCheck>();
    for (const { id, requestedAt, retryCount } of rang.mailboxes) {
      const since = Date.parse(requestedAt);
      requested.set(id, { since, retryCount });
    }
    // A truncated or repeated row leaves at least one check unaccounted for.
    const incomplete = requested.size < rang.requested;
    // The unaccounted checks stay in the count: they are still owed.
    const missing = incomplete ? rang.requested - requested.size : 0;
    checking(incomplete ? rang.requested : requested.size, new Map(requested));
    if (!probe) return;
    const remaining = new Set(requested.keys());
    const failing = new Set<string>();
    while (active()) {
      await new Promise<void>((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
      if (!active()) return;
      const facts = await probe({ pull: true }).catch(() => null);
      if (!facts) continue;
      if (!active()) return;
      for (const row of facts) settleRow(row, requested, failing, remaining);
      const firstFailing = [...failing][0];
      const failure: PullBinding["result"] =
        firstFailing === undefined ? undefined : { key: "pullMailboxFailed", mailboxId: firstFailing };
      checking(remaining.size + missing, new Map(requested));
      const waitingFor =
        !incomplete && remaining.size === 1 ? facts.find((row) => remaining.has(row.id))?.id : undefined;
      pending = failure ?? { key: "pullPending", waitingFor };
      if (incomplete || remaining.size > 0) {
        // Show commits from the other mailboxes even if their peer never answers.
        void engine.syncOnce().catch(() => undefined);
        continue;
      }
      if (requested.size === 0) return failure;
      // A drain already running at the stamp may finish on a pre-commit page.
      // Only a drain begun after it can prove that nothing new arrived.
      pending = failure ?? { key: "pullPending" };
      await engine.syncOnce().catch(() => undefined);
      if (!active()) return;
      try {
        await engine.syncOnce();
      } catch {
        return failure ?? { key: "pullPaused" };
      }
      if (failure || !active()) return failure;
      let arrived = 0;
      for (const letter of engine.read().list<CheckedLetter>("message")) {
        const asked = requested.get(letter.mailboxId);
        if (asked && isNew(letter, asked.since)) arrived++;
      }
      return arrived ? { arrived } : { key: "pullCurrent" };
    }
    return pending;
  };
  try {
    return await Promise.race([check(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** The rail, a list's head or menu and the touch gesture share one request and its result. */
export function usePullNewMail(probe: MailboxProbe | undefined): PullBinding {
  const engine = useEngine();
  const demo = useDemoMode();
  const online = useBrowserOnline();
  const [checks, setChecks] = useState<PullBinding["checks"]>();
  const [checking, setChecking] = useState<number>();
  const [pulling, setPulling] = useState(false);
  const [result, setResult] = useState<Result>();
  const alive = useRef(true);
  const forget = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dismiss = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(dismiss.current);
      clearTimeout(forget.current);
    };
  }, []);
  const gate = useRef<PullGate>({ running: false, requesting: false, limitedUntil: 0, retryAt: 0 });

  const start = useCallback(
    (retry: boolean) => {
      const current = gate.current;
      const now = performance.now();
      if (!online || current.running || current.requesting || now < current.limitedUntil) return;
      if (!retry && now < current.retryAt) return;
      current.running = true;
      clearTimeout(dismiss.current);
      clearTimeout(forget.current);
      setResult(undefined);
      setChecking(undefined);
      setChecks(undefined);
      setPulling(true);
      void (async () => {
        try {
          const next = await pullOnce(engine, probe, alive, current, (count, progress) => {
            setChecking(count);
            setChecks(progress);
          });
          if (!alive.current) return;
          // Keep an early failure in place through the manual retry gap. A
          // deliberate row retry still goes through the server's own gap.
          current.retryAt = next && "mailboxId" in next ? now + SETTLE_CAP_MS : 0;
          setResult(next);
          // The open card can see later checks on its own refresh without keeping
          // the button busy or starting another polling loop.
          forget.current = setTimeout(() => setChecks(undefined), 60_000);
          if (next) {
            // Expire from the answer, even if a busy tab delays the next render.
            dismiss.current = setTimeout(
              () => setResult(undefined),
              "mailboxId" in next && next.mailboxId ? 15_000 : 5_000,
            );
          }
        } finally {
          current.running = false;
          if (alive.current) setPulling(false);
        }
      })();
    },
    [engine, probe, online],
  );
  const pull = useCallback(() => start(false), [start]);
  const retry = useCallback(() => start(true), [start]);

  return {
    available: !demo && engine.pullAvailable(),
    pulling,
    pull,
    retry,
    checking,
    checks,
    ...(result && "arrived" in result ? result : { result }),
  };
}
