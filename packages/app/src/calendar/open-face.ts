import { recurrenceKeyOf, recurrenceKeyString, readerZones } from "@ohmail/app-logic/calendar";
import type { CalendarEventFace } from "./faces.js";

/** The event the address names, or the invitation that waits for an answer. Beside the canvas and its gestures: mail asks it too. */
export function openFace(
  route: { open: string | null; words: { panel?: string; invitation?: string } },
  events: readonly CalendarEventFace[],
  beside?: readonly CalendarEventFace[],
  pending?: CalendarEventFace | null,
) {
  if (route.open === null || route.words.panel === "new") return undefined;
  const selected =
    events.find((event) => event.id === route.open) ?? beside?.find((event) => event.id === route.open);
  if (selected || pending?.id !== route.open || pending.id !== route.words.invitation) return selected;
  // The earlier appointment can still be on this day while its new time awaits an answer.
  if (pending.waits) return pending;
  // Two shifts of one record share a day: open the face standing on the invitation's own occurrence.
  const given = pending.invitation?.invitation.recurrenceId;
  const key =
    typeof given === "string" && given !== ""
      ? given
      : pending.start
        ? recurrenceKeyString(recurrenceKeyOf(pending.start, readerZones()))
        : "";
  let first: CalendarEventFace | undefined;
  let sameDay: CalendarEventFace | undefined;
  for (const event of events) {
    if (event.recordId !== pending.invitation?.invitation.calendarEventId) continue;
    first ??= event;
    if (event.ref.day !== pending.ref.day) continue;
    if (key !== "" && event.ref.occurrence === key) return event;
    sameDay ??= event;
  }
  return sameDay ?? first ?? pending;
}
