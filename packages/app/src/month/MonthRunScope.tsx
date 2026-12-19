import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { dayOfIso, isoOfDay, nowIn, readerZones } from "@ohmail/app-logic/calendar";
import { useNow, useSettings } from "../calendar/where.js";
import { useFrame } from "../frame/commands.js";
import { useTimeZone } from "../text/index.js";
import { useMonthRun, type MonthRun } from "./use-month-run.js";

type ShownMonth = Pick<MonthRun, "month" | "visibleFirst" | "visibleLast">;
type RememberedMonth = { owner: object; sub: string | null; shown: ShownMonth };
type PhonePick = { owner: object; sub: string | null; day: string };
const MonthRunContext = createContext<{
  run: MonthRun | null;
  saved?: RememberedMonth;
  phoneDay?: string;
  setPhoneDay?: (day?: string, sub?: string | null) => void;
}>({ run: null });

/** The grid, heading and sidebar all follow the same visible weeks. */
export function MonthRunScope({ children }: { children: ReactNode }) {
  const { host, plan, route } = useFrame();
  const zone = useTimeZone();
  const { weekStart } = useSettings(host.wires.calendar);
  const [phonePick, setPhonePick] = useState<PhonePick>();
  const phone = plan.device === "phone" && route.place === "month";
  const phoneDay =
    phone && phonePick?.owner === host.engine && phonePick.sub === route.sub ? phonePick.day : undefined;
  if (phonePick && !phoneDay) setPhonePick(undefined);
  const setPhoneDay = phone
    ? (day?: string, sub = route.sub) => setPhonePick(day ? { owner: host.engine, sub, day } : undefined)
    : undefined;

  const active = route.place === "month" && !phoneDay && route.stage === null;
  const now = useNow(active);
  const picked = active ? (dayOfIso(route.sub) ?? nowIn(now, zone, readerZones())?.day) : null;
  const run = useMonthRun(picked ? isoOfDay(picked) : null, weekStart, host.engine);
  const last = useRef<RememberedMonth | undefined>(undefined);
  useLayoutEffect(() => {
    if (run) {
      const { month, visibleFirst, visibleLast } = run;
      last.current = { owner: host.engine, sub: route.sub, shown: { month, visibleFirst, visibleLast } };
    }
  }, [run, route.sub, host.engine]);
  const saved = plan.device !== "phone" && last.current?.owner === host.engine ? last.current : undefined;
  return (
    <MonthRunContext.Provider value={{ run, saved, phoneDay, setPhoneDay }}>
      {children}
    </MonthRunContext.Provider>
  );
}

export const useMonthViewport = () => useContext(MonthRunContext).run;
export const useMonthDraftRange = () => useContext(MonthRunContext);
