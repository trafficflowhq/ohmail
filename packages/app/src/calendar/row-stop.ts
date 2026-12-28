import { useContext, useLayoutEffect, useState } from "react";
import { useRowHold } from "@ohmail/app-logic/lists/row-hold";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { CalendarMenu } from "./event-menu-trigger.js";
import { useMailPatterns } from "./patterns.js";
import { useText, type Text } from "../text/index.js";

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

/**
 * The row's name where the drawn words do not say enough. A later letter says its word on the second
 * line already, so a letter's row stays without a name. The listing's description carries waiting and
 * status; the name adds only a cancellation.
 */
export function eventRowLabel(
  item: ViewEvent,
  words: string,
  calendar: Text,
  listed: boolean,
): string | undefined {
  if ("letter" in item && item.letter) return undefined;
  const parts = [item.title, words, item.second, ...item.people];
  if (listed) {
    if (item.state !== "off") return undefined;
    return [...parts, calendar("edit.cancelled")].filter(Boolean).join(" · ");
  }
  const suffix =
    item.state === "off" ? calendar("edit.cancelled") : item.waits ? calendar("toAnswer") : undefined;
  if (suffix === undefined && item.status?.text === undefined) return undefined;
  return [...parts, suffix, item.status?.text].filter(Boolean).join(" · ");
}
