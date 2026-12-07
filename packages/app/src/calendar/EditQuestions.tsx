/** The questions a change to a repeating or shared event asks before it is sent: which days, and whether to tell the guests. */
import type { RefObject } from "react";
import type { CalendarEventRecord, CalendarPort } from "@ohmail/app-logic/calendar";
import { QuestionBeforeAct } from "@ohmail/ui/calendar";
import { useLocale, useText } from "../text/index.js";
import type { EventDraft } from "./event-draft.js";
import { draftWhen, guestNames } from "./event-words.js";
import { editScopeLine, movedAcross, repeatLine } from "./EventActionQuestion.js";
import type { CalendarEventFace } from "./faces.js";
import type { useEditLeave } from "./use-edit-leave.js";

type EditQuestionsProps = Pick<
  ReturnType<typeof useEditLeave>,
  "scopeAsked" | "question" | "cancel" | "chooseScope" | "confirm"
> & {
  anchor: RefObject<HTMLDivElement | null>;
  scopeAnchor?: HTMLElement;
  draft: EventDraft;
  original: CalendarEventRecord;
  exception: CalendarEventRecord | null;
  port: CalendarPort;
  /** The day being changed: a day of the series moved across it is lost to This and following. */
  face: CalendarEventFace;
};

export function EditQuestions({
  anchor,
  scopeAnchor,
  draft,
  original,
  exception,
  port,
  face,
  scopeAsked,
  question,
  cancel,
  chooseScope,
  confirm,
}: EditQuestionsProps) {
  const locale = useLocale();
  const t = useText("calendar");
  const invited = question?.invited ?? [];
  const inviting = invited.length > 0;
  const names = inviting ? invited : question?.names;
  const whom = guestNames(names ?? [], locale, t);
  const title = draft.title.trim();
  const moved = original.repeat !== null && movedAcross(port.events(), original.uid, face.ref.occurrence);
  const scope = (id: Parameters<typeof chooseScope>[0], label: string, keyHint: string) => ({
    id,
    label: t(`edit.${label}`),
    keyHint,
    onPress: () => chooseScope(id),
  });
  return (
    <>
      {scopeAsked && (
        <QuestionBeforeAct
          open
          anchor={scopeAnchor ?? anchor}
          onClose={cancel}
          question={t("edit.changeSeries", { title })}
          follows={editScopeLine(
            repeatLine(original.repeat?.rules[0], original.start.value, t, locale),
            exception !== null,
            Number(exception?.recurrenceId) === Date.parse(original.startsAt),
            t,
            moved,
          )}
          cancel={t("edit.cancel")}
          scopes={[
            // A changed rule cannot be one occurrence's; a removed rule leaves no following part.
            ...(draft.repeat === (original.repeat?.rules[0] ?? null)
              ? [scope("occurrence", "thisEvent", "1")]
              : []),
            ...(draft.repeat !== null ? [scope("following", "following", "2")] : []),
            scope("record", "allEvents", "3"),
          ]}
        />
      )}
      {question && (
        <QuestionBeforeAct
          open
          anchor={anchor}
          onClose={cancel}
          question={t(inviting ? "edit.confirmInvite" : "edit.tell", { guests: whom })}
          follows={inviting ? t("edit.inviteFollows", { title, when: draftWhen(draft, locale) }) : title}
          cancel={t("edit.cancel")}
          answers={[
            {
              id: "send",
              label: inviting ? t("edit.sendInvitation", { count: invited.length }) : t("edit.sendUpdate"),
              keyHint: "↵",
              onPress: confirm,
            },
          ]}
        />
      )}
    </>
  );
}
