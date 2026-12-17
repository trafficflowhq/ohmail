"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { mailboxCheckedAt } from "@ohmail/client-engine";
import { useDemoMode, useEngine } from "../engine/context.js";
import { mailboxErrorNeedsAction, serverUnreachable } from "../mail-state/mail-state.js";
import type { MailboxProbe } from "../mail-state/mail-state-binding.js";

const SETTLE_POLL_MS = 2_000;
// One deadline includes the request, mailbox reads and both drains.
const SETTLE_CAP_MS = 5_000;
export const PULL_KEY = "p";

export interface PullBinding {
  available: boolean;
  pulling: boolean;
  pull: () => void;
  checking?: number;
  result?: { key: string; mailboxId?: string; waitingFor?: string };
  /** Newly mirrored messages, only after a successful check. */
  arrived?: number;
}

/**
 * THE ONE BINDING, HANDED: what binds it (the mail ground, once a frame) provides it here, and every part that draws a
 * pull reads it (the rail's foot, a list under a finger, a place's menu), so a finger, a menu and `p` are one flight.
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

async function pullOnce(
  engine: Engine,
  probe: MailboxProbe | undefined,
  alive: { readonly current: boolean },
  checking: (count: number) => void,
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
    const before = new Set(
      engine
        .read()
        .entries("message")
        .map((entry) => entry.id),
    );
    // Show already stored mail even while the pull request is still in flight.
    void engine.syncOnce().catch(() => undefined);
    const rang = await engine.requestPull();
    if (!active()) return;
    if (!rang) return { key: "pullFailed" };
    if (rang.fetching?.behind === true) return { key: "pullPaused" };
    const requested = new Map(rang.mailboxes.map((m) => [m.id, Date.parse(m.requestedAt)]));
    // A truncated or repeated row leaves at least one check unaccounted for.
    const incomplete = requested.size < rang.requested;
    checking(incomplete ? rang.requested : requested.size);
    if (!probe) return;
    let failure: PullBinding["result"];
    while (active()) {
      await new Promise<void>((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
      if (!active()) return;
      const facts = await probe({ pull: true }).catch(() => null);
      if (!facts) continue;
      if (!active()) return;
      const remaining = new Set(requested.keys());
      for (const row of facts) {
        const failed =
          row.status !== "disabled" &&
          (serverUnreachable(row) ||
            (row.status === "error" && (!requested.has(row.id) || mailboxErrorNeedsAction(row))));
        if (failed) failure ??= { key: "pullMailboxFailed", mailboxId: row.id };
        // Paired desktops stamp local pulls separately. Only the hosted scan
        // and the worker request share a clock. A missing row proves nothing.
        const since = requested.get(row.id) ?? Infinity;
        const checked = [row.inboxCheckedAt, mailboxCheckedAt(row)].some(
          (at) => at && Date.parse(at) >= since,
        );
        if (failed || checked) {
          remaining.delete(row.id);
        }
      }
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
      for (const letter of engine.read().list<{ id: string; mailboxId: string; folder: string }>("message")) {
        if (!before.has(letter.id) && requested.has(letter.mailboxId) && letter.folder === "INBOX") arrived++;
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

/** The rail, list menu and touch gesture share one request and its result. */
export function usePullNewMail(probe: MailboxProbe | undefined): PullBinding {
  const engine = useEngine();
  const demo = useDemoMode();
  const [checking, setChecking] = useState<number>();
  const [pulling, setPulling] = useState(false);
  const [result, setResult] = useState<Result>();
  const alive = useRef(true);
  const dismiss = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(dismiss.current);
    };
  }, []);
  const inFlight = useRef(false);

  const pull = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    clearTimeout(dismiss.current);
    setResult(undefined);
    setChecking(undefined);
    setPulling(true);
    void (async () => {
      try {
        const next = await pullOnce(engine, probe, alive, setChecking);
        if (!alive.current) return;
        setResult(next);
        if (next) {
          // Expire from the answer, even if a busy tab delays the next render.
          dismiss.current = setTimeout(
            () => setResult(undefined),
            "mailboxId" in next && next.mailboxId ? 15_000 : 5_000,
          );
        }
      } finally {
        inFlight.current = false;
        if (alive.current) setPulling(false);
      }
    })();
  }, [engine, probe]);

  return {
    available: !demo && engine.pullAvailable(),
    pulling,
    pull,
    checking,
    ...(result && "arrived" in result ? result : { result }),
  };
}
