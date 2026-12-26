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
  return events.find((event) => event.recordId === pending.invitation?.invitation.calendarEventId) ?? pending;
}
