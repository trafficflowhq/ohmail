/**
 * What a later letter of its organizer says of an event the calendar holds: changed or cancelled, and said on the
 * event. A calendar app without mail is built without this file (`apps/mobile/scripts/build-shell.mjs`).
 */
import { useMemo } from "react";
import {
  clockTime,
  dayShort,
  daySpanOf,
  eventTimeOf,
  readerZones,
  yearOf,
  type CalendarConnectionRecord,
  type ShownOccurrence,
} from "@ohmail/app-logic/calendar";
import { laterWordsIn } from "@ohmail/app-logic/calendar/invitations";
import { usePresentedMirror } from "@ohmail/app-logic/reading";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import type { CalendarEventView } from "./view.js";

type Span = ReturnType<typeof daySpanOf>;
/** Where a move lands in words: null where nothing moved. The year is said wherever the day leaves it. */
function movedWhen(now: Span, next: Span, locale: string): string | null {
  if (!next) return null;
  if (next.first === now?.first && next.startMinute === now?.startMinute) return null;
  if (next.first === now?.first && next.startMinute !== null) return clockTime(next.startMinute, locale);
  const day = dayShort(next.first, locale, now ? yearOf(now.first) : undefined);
  return next.startMinute === null ? day : `${day}, ${clockTime(next.startMinute, locale)}`;
}
export function useLaterLetters(connections: ReadonlyMap<string, CalendarConnectionRecord>) {
  const mirror = usePresentedMirror();
  const stamp = mirror?.stampOf("message");
  const t = useText("calendar");
  const locale = useLocale();
  const zone = useTimeZone();
  // Read on every render: a device that changes its own offset must be answered with the new rules.
  const zones = readerZones();
  return useMemo(() => {
    if (!mirror || stamp === undefined) return undefined;
    const words = laterWordsIn(mirror, zones);
    return (o: ShownOccurrence): CalendarEventView["letter"] => {
      const mailbox = connections.get(o.calendar.connectionId)?.grantMailboxId ?? null;
      const later = words(o.record, o.key, mailbox);
      if (!later) return undefined;
      const { letter: id, cancelled } = later;
      if (cancelled) return { id, cancelled, text: t("letterCancelled") };
      const at = later.start && eventTimeOf(later.start);
      const next = at && daySpanOf({ start: at, end: at }, zone, zones);
      const now = daySpanOf({ start: o.occurrence.start, end: o.occurrence.start }, zone, zones);
      const when = movedWhen(now, next, locale);
      return { id, cancelled, text: when === null ? t("letterChanged") : t("letterMoved", { when }) };
    };
  }, [mirror, stamp, connections, t, locale, zone, zones]);
}
