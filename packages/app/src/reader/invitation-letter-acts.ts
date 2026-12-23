import { useState } from "react";
import { commitAction } from "../calendar/commit-event-action.js";
import { useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import type { LetterCardProps } from "./InvitationLetterCard.js";
import type { LetterView } from "./invitation-letter-view.js";

/** What a refused answer means: the server's own word where it gave one, else that nobody can tell. */
export function refusedAnswer(error: unknown, view: LetterView): string | null {
  const { code, status, details } = (error ?? {}) as { code?: unknown; status?: unknown; details?: unknown };
  if (code === "invitation_cancelled") {
    view.learn({ cancelled: true, cancelledBy: null, replacedBy: null });
    return null;
  }
  if (code === "invitation_replaced") {
    const id = (details as { messageId?: unknown } | undefined)?.messageId;
    view.learn({ cancelled: false, cancelledBy: null, replacedBy: typeof id === "string" ? id : "" });
    return null;
  }
  if (code === "invitation_answered_elsewhere") return "answeredElsewhere";
  if ((code === "invitation_not_answerable" || code === "invitation_not_invited") && status === 422)
    return "answerRefused";
  return "answerUnverified";
}

export function useLetterRemoval(props: LetterCardProps, view: LetterView, live: { current: boolean }) {
  const { invitation, message, port } = props;
  const { record, locale } = view;
  const report = useReport();
  const eventText = useText("event");
  const [gone, setGone] = useState(false);
  // The server takes an event that still stands off the calendar only by the letter that cancelled it.
  const cancelledBy = invitation.method === "CANCEL" ? message.id : view.cancelledBy;
  const off = view.cancelled && (record?.status === "cancelled" || cancelledBy !== null);
  const removeRecord = view.hidden ? undefined : off ? record : view.declinedCopy;
  const remove =
    removeRecord && !gone && port !== NONE
      ? async () => {
          try {
            await commitAction(
              port,
              {
                kind: "calendar_event_delete",
                eventId: removeRecord.id,
                base: removeRecord.updatedAt,
                localOnly: true,
                scope: removeRecord.recurrenceId
                  ? { kind: "occurrence", at: removeRecord.recurrenceId }
                  : { kind: "record" },
                ...(off && cancelledBy !== null && { cancelledBy }),
              },
              [],
              locale,
              eventText,
              report,
              () => live.current,
              () => setGone(true),
            );
          } catch {
            if (live.current) report(eventText("refusal.unknown"));
          }
        }
      : undefined;

  return { remove, gone };
}
