import { useContext, useLayoutEffect, useState } from "react";
import { useRowHold } from "@ohmail/app-logic/lists/row-hold";
import { CalendarMenu } from "./event-menu-trigger.js";
import { useMailPatterns } from "./patterns.js";
import { useText } from "../text/index.js";

export function useRowStop(total: number, open: number) {
  const [cursor, setCursor] = useState(0);
  const enabled = useMailPatterns();
  const at = open >= 0 ? open : Math.min(cursor, Math.max(0, total - 1));
  useLayoutEffect(() => {
    if (enabled && open >= 0) setCursor(open);
  }, [enabled, open]);
  return enabled
    ? (index: number, position: number, size: number) => ({
        position,
        total: size,
        stop: index === at,
        select: () => setCursor(index),
      })
    : undefined;
}

export function useCalendarHold(id?: string, day?: string, fallback?: () => void) {
  const menu = useContext(CalendarMenu);
  const enabled = useMailPatterns();
  const hold = useRowHold((press) => {
    if (!enabled || (press.target as Element).closest("button,a,input,textarea,select")) return;
    if (!menu || !id) return fallback;
    const opener = press.currentTarget;
    return () => {
      if (opener.isConnected) menu.open({ kind: "event", id, day, at: opener, opener });
    };
  }, true);
  return enabled ? hold : undefined;
}

export function useRowDescription(waits: boolean, status: { text: string } | null) {
  const t = useText("calendar");
  return [waits ? t("toAnswer") : null, status?.text].filter(Boolean).join(" · ") || undefined;
}
