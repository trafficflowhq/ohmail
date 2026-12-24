/**
 * What a later letter of its organizer says of an event the calendar holds: changed or cancelled, and said on the
 * event. A calendar app without mail is built without this file (`apps/mobile/scripts/build-shell.mjs`).
 */
import { useMemo } from "react";
import {
  clockTime,
  daySpanOf,
  eventTimeOf,
  readerZones,
  type CalendarConnectionRecord,
  type ShownOccurrence,
} from "@ohmail/app-logic/calendar";
import { laterWordsIn } from "@ohmail/app-logic/calendar/invitations";
import { usePresentedMirror } from "@ohmail/app-logic/reading";
import { useLocale, useText, useTimeZone } from "../text/index.js";
import { eventWhen } from "./event-words.js";
import type { CalendarEventView } from "./view.js";

const zones = readerZones();
export function useLaterLetters(connections: ReadonlyMap<string, CalendarConnectionRecord>) {
  const mirror = usePresentedMirror();
  const stamp = mirror?.stampOf("message");
  const t = useText("calendar");
  const locale = useLocale();
  const zone = useTimeZone();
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
      const moved = next && (next.first !== now?.first || next.startMinute !== now.startMinute);
      const when = !moved
        ? null
        : next.first === now?.first && next.startMinute !== null
          ? clockTime(next.startMinute, locale)
          : eventWhen({ start: later.start! }, zone, zones, locale);
      return { id, cancelled, text: when === null ? t("letterChanged") : t("letterMoved", { when }) };
    };
  }, [mirror, stamp, connections, t, locale, zone]);
}
