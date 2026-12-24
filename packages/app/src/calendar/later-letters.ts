/** Events of which a later letter of their organizer says that they changed or are cancelled, as the views draw them. */
import { useMemo } from "react";
import type { CalendarEventFace } from "./faces.js";
import type { CalendarEventView } from "./view.js";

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
