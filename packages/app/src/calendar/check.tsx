import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useCalendarMirror, useSetupPort } from "../calsetup/index.js";
import { useText } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";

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
  const pending = useRef(false);
  const checking = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);
  const check = setup === NONE ? NONE : setup.check;
  const connections =
    mirror?.connections.filter((c) => c.status !== "reconnect" && c.status !== "removing") ?? [];
  // A refusal that lands after the connection left the mirror says nothing about the rest.
  useLayoutEffect(() => {
    checking.current = check === NONE ? new Set<string>() : new Set(connections.map(({ id }) => id));
    return () => {
      checking.current = new Set<string>();
    };
  });
  const value =
    check !== NONE && connections.length
      ? {
          busy,
          run: () => {
            if (pending.current) return;
            pending.current = true;
            setBusy(true);
            void Promise.allSettled(connections.map(({ id }) => check(id))).then((results) => {
              pending.current = false;
              setBusy(false);
              if (
                results.some(
                  (result, index) =>
                    result.status === "rejected" &&
                    checkNeedsWord(result.reason) &&
                    checking.current.has(connections[index]!.id),
                )
              )
                report(words.current("notChecked"));
            });
          },
        }
      : null;
  return <Check.Provider value={value}>{children}</Check.Provider>;
}
