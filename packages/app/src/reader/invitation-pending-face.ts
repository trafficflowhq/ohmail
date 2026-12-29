import type { CalendarEventFace } from "../calendar/faces.js";
import type { InvitationLetterProps } from "./InvitationLetterCard.js";

// Moved out of invitation-letter-view.ts, which is at its line limit.
export function pendingFace(
  props: InvitationLetterProps,
  day: string,
  start: CalendarEventFace["start"],
  end: CalendarEventFace["end"],
): CalendarEventFace {
  const id = `invitation-${props.message.id}`;
  const cancelled = props.invitation.method === "CANCEL";
  return {
    id,
    recordId: id,
    ref: { event: id, occurrence: null, day },
    title: props.title,
    start,
    end,
    state: cancelled ? "off" : "to-answer",
    waits: !cancelled,
    second: props.place,
    tone: null,
    repeats: null,
    viewOnly: false,
    status: null,
    people: props.from ? [props.from] : [],
    notes: null,
  };
}
