import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useCalendarMirror, useSetupPort } from "../calsetup/index.js";
import { useText } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";
import { canBeChecked } from "./connection-notice.js";

type CalendarCheck = { busy: boolean; run: () => void };

const Check = createContext<CalendarCheck | null>(null);

/**
 * A refused Check now is said only when the person must act on it. A temporary refusal (asked a moment
 * ago, the provider's wait, a dropped request) leaves the scheduled check to retry quietly.
 */
export function checkNeedsWord(refusal: unknown): boolean {
  return (
    typeof refusal === "object" &&
    refusal !== null &&
    (refusal as { retryable?: unknown }).retryable === false
  );
}

export function useCalendarCheck() {
  return useContext(Check);
}

export function CalendarCheckScope({ children }: { children: ReactNode }) {
  const mirror = useCalendarMirror();
  const setup = useSetupPort();
  const report = useReport();
  const t = useText("calsettings");
  const words = useResultText(t);
  const pending = useRef(new Set<string>());
  const checking = useRef(new Map<string, string | null>());
  /** The run that asked each connection last: a later answer speaks for it. */
  const latest = useRef(new Map<string, symbol>());
  const [inflight, setInflight] = useState<ReadonlySet<string>>(() => new Set());
  const check = setup === NONE ? NONE : setup.check;
  const connections = mirror?.connections.filter(canBeChecked) ?? [];
  /** A connection in flight only matters while it is still on screen. */
  const overlaps = (ids: ReadonlySet<string>) => connections.some(({ id }) => ids.has(id));
  // A refusal that lands after the connection left the mirror or synced since the press says nothing about the rest.
  useLayoutEffect(() => {
    checking.current =
      check === NONE ? new Map() : new Map(connections.map(({ id, lastSyncedAt }) => [id, lastSyncedAt]));
    return () => {
      checking.current = new Map();
    };
  });
  const value =
    check !== NONE && connections.length
      ? {
          busy: overlaps(inflight),
          run: () => {
            if (overlaps(pending.current)) return;
            const turn = Symbol();
            for (const { id } of connections) {
              pending.current.add(id);
              latest.current.set(id, turn);
            }
            setInflight(new Set(pending.current));
            void Promise.allSettled(
              connections.map(async ({ id }) => {
                try {
                  await check(id);
                } finally {
                  pending.current.delete(id);
                  setInflight(new Set(pending.current));
                }
              }),
            ).then((results) => {
              if (
                results.some((result, index) => {
                  const { id, lastSyncedAt } = connections[index]!;
                  return (
                    result.status === "rejected" &&
                    checkNeedsWord(result.reason) &&
                    latest.current.get(id) === turn &&
                    checking.current.has(id) &&
                    checking.current.get(id) === lastSyncedAt
                  );
                })
              )
                report(words.current("notChecked"));
            });
          },
        }
      : null;
  return <Check.Provider value={value}>{children}</Check.Provider>;
}
