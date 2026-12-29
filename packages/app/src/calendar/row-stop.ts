import { useContext, useLayoutEffect, useState } from "react";
import { useRowHold } from "@ohmail/app-logic/lists/row-hold";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { CalendarMenu } from "./event-menu-trigger.js";
import { useMailPatterns } from "./patterns.js";
import { useText, type Text } from "../text/index.js";

/** One row's key across the whole list: a trip has separate rows on separate days. */
export function rowKey(day: string, key: string) {
  return `${day}|${key}`;
}

/** The stop follows the selected key, not its place: rows added before it leave the keys on the same row. */
export function useRowStop(keys: readonly string[], open: number) {
  const [pair, setPair] = useState({ key: "", index: 0 });
  const enabled = useMailPatterns();
  const openKey = open >= 0 ? keys[open] : "";
  useLayoutEffect(() => {
    if (enabled && open >= 0) setPair({ key: openKey, index: open });
  }, [enabled, openKey, open]);
  const remembered = keys.indexOf(pair.key);
  const clamped = Math.min(pair.index, Math.max(0, keys.length - 1));
  const at = open >= 0 ? open : remembered >= 0 ? remembered : clamped;
  return enabled
    ? (index: number, position: number, size: number) => ({
        position,
        total: size,
        stop: index === at,
        select: () => setPair({ key: keys[index], index }),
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
 * carries waiting and status; the name adds a cancellation, an unlisted wait, the status, and a
 * tentative meeting's word. A folded clock (force) alone asks for a name too.
 */
export function eventRowLabel(
  item: ViewEvent,
  words: string,
  calendar: Text,
  listed: boolean,
  force = false,
): string | undefined {
  const letter = "letter" in item ? item.letter : undefined;
  const suffix = letter
    ? undefined
    : item.state === "off"
      ? calendar("edit.cancelled")
      : !listed && item.waits
        ? calendar("toAnswer")
        : undefined;
  const maybe = item.state === "maybe" ? calendar("edit.maybe") : undefined;
  const status = listed ? undefined : item.status?.text;
  if (!force && suffix === undefined && maybe === undefined && status === undefined) return undefined;
  const parts = [item.title, words, item.second, ...item.people];
  return [...parts, suffix, maybe, status].filter(Boolean).join(" · ");
}
