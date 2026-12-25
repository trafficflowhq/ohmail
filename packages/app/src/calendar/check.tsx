import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useCalendarMirror, useSetupPort } from "../calsetup/index.js";
import { useText } from "../text/index.js";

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
  // The language on screen when the refusal lands, not the one held when the press began.
  const words = useRef(t);
  useLayoutEffect(() => {
    words.current = t;
  }, [t]);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const check = setup === NONE ? NONE : setup.check;
  const connections =
    mirror?.connections.filter((c) => c.provider !== "caldav" || c.status !== "reconnect") ?? [];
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
              if (results.some((result) => result.status === "rejected" && checkNeedsWord(result.reason)))
                report(words.current("notChecked"));
            });
          },
        }
      : null;
  return <Check.Provider value={value}>{children}</Check.Provider>;
}
