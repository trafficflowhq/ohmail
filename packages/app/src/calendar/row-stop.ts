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
 * The row's name where the drawn words do not say enough. A letter's row takes no suffix because its word
 * stands on the second line already, but a failed save still names itself. The listing's description
 * carries waiting and status; the name adds a cancellation, an unlisted wait, and the status.
 */
export function eventRowLabel(
  item: ViewEvent,
  words: string,
  calendar: Text,
  listed: boolean,
): string | undefined {
  const letter = "letter" in item ? item.letter : undefined;
  const suffix = letter
    ? undefined
    : item.state === "off"
      ? calendar("edit.cancelled")
      : !listed && item.waits
        ? calendar("toAnswer")
        : undefined;
  const status = listed ? undefined : item.status?.text;
  if (suffix === undefined && status === undefined) return undefined;
  const parts = [item.title, words, item.second, ...item.people];
  return [...parts, suffix, status].filter(Boolean).join(" · ");
}
