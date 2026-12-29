import { useRef, useState } from "react";
import { pressAndHear, type CalendarPort } from "@ohmail/app-logic/calendar";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";
import type { CalendarEventFace } from "./faces.js";
import { useMailPatterns } from "./patterns.js";

type RecoveryEvent = Pick<
  CalendarEventFace,
  | "recordId"
  | "ref"
  | "localRefusal"
  | "retryWriteId"
  | "replyUnconfirmed"
  | "repliesUnsupported"
  | "guestRefused"
>;

export function useWriteRecovery(
  port: CalendarPort | typeof NONE,
  event: RecoveryEvent,
): { retry?: PanelVerb; discardWrite?: PanelVerb } {
  const calendar = useText("calendar");
  const t = useText("invitations");
  const e = useText("event");
  const words = useResultText(e);
  const report = useReport();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const patterns = useMailPatterns();
  const key = event.localRefusal;
  if (patterns && port !== NONE && port.letGo && key)
    return {
      discardWrite: {
        id: "discardWrite",
        label: e("letGo"),
        icon: "x",
        rank: 0,
        disabled: busy,
        onPress: () => {
          if (sending.current) return;
          sending.current = true;
          setBusy(true);
          void port
            .letGo?.(key)
            .catch(() => report(words.current("refusal.unknown")))
            .finally(() => {
              sending.current = false;
              setBusy(false);
            });
        },
      },
    };
  const writeId = event.retryWriteId;
  const resendReply = event.replyUnconfirmed === true;
  if (
    port === NONE ||
    !writeId ||
    port
      .events()
      .some(
        ({ record }) =>
          record.id === event.recordId &&
          record.writes.some(
            ({ id, act }) => id === writeId && act?.kind === "calendar_event_move" && act.copyThenRemove,
          ),
      )
  )
    return {};
  const run = async (dismiss: boolean) => {
    if (
      sending.current ||
      !port.events().some((item) => {
        const occurrence =
          item.record.id === event.ref.event
            ? item.answers?.find(
                ({ at, refusedWriteId }) => at === event.ref.occurrence && refusedWriteId === writeId,
              )
            : undefined;
        const refusal =
          occurrence?.refusal ??
          (patterns && item.record.id === event.recordId
            ? item.refusals?.find((r) => r.writeId === writeId)?.word
            : undefined) ??
          (item.record.id === event.recordId && item.refusedWriteId === writeId ? item.refusal : null);
        return (
          refusal !== null &&
          refusal !== "version_stale" &&
          // An answer can change after render. Leave the conflict for the next card.
          refusal !== "answer_changed" &&
          refusal !== "earlier_refused" &&
          (refusal === "answer_unconfirmed") === resendReply
        );
      })
    )
      return;
    sending.current = true;
    setBusy(true);
    try {
      const action = dismiss
        ? ({ kind: "calendar_write_dismiss", writeId } as const)
        : ({
            kind: "calendar_write_retry" as const,
            writeId,
            ...(resendReply && { resendReply: true as const }),
          } as const);
      const heard = await pressAndHear(port, action);
      if (heard.say) report(words.current(heard.say));
    } catch {
      report(words.current("refusal.unknown"));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const retry: PanelVerb = {
    id: "retry",
    label: resendReply ? e("sendReplyAgain") : t("sendAgain"),
    kind: "ink",
    icon: "pull",
    rank: 0,
    busy,
    disabled: busy,
    onPress: () => run(false),
  };
  // An unconfirmed invitation reply has its own explicit resend flow.
  if (resendReply) return { retry };
  const discardWrite: PanelVerb = {
    id: "discardWrite",
    label: patterns ? e("letGo") : calendar("edit.discard"),
    icon: "x",
    rank: 0,
    disabled: busy,
    onPress: () => run(true),
  };
  // The guests can never hear of the change either way: only letting the write go helps.
  return event.repliesUnsupported || event.guestRefused ? { discardWrite } : { retry, discardWrite };
}
