/** Events the calendar holds, as a later letter of their organizer leaves them: changed or cancelled, and said on the event. */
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
import type { CalendarEventFace } from "./faces.js";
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

/** How a view draws it: a cancelled one struck, both with the open dot and the letter's word on the second line. */
export function asLetterSays<T extends CalendarEventView>(face: T): T {
  const { letter } = face;
  if (!letter) return face;
  return { ...face, state: letter.cancelled ? "off" : face.state, waits: true, second: letter.text };
}

/** The events a view draws: those of the span as their letters leave them, a draft and an invitation on its way. */
export function useDrawnEvents(
  found: readonly CalendarEventFace[],
  draft: CalendarEventFace | null | undefined,
  invitation: CalendarEventFace | null,
): readonly CalendarEventFace[] {
  return useMemo(() => {
    const drawn = found.map(asLetterSays);
    if (draft) drawn.push(draft);
    if (invitation) drawn.push(invitation);
    return drawn;
  }, [found, draft, invitation]);
}
