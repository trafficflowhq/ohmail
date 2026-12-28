/** The questions a change to a repeating or shared event asks before it is sent: which days, and whether to tell the guests. */
import type { RefObject } from "react";
import type { CalendarConnectionRecord, CalendarEventRecord, CalendarPort } from "@ohmail/app-logic/calendar";
import { QuestionBeforeAct } from "@ohmail/ui/calendar";
import { useLocale, useText } from "../text/index.js";
import type { EventDraft } from "./event-draft.js";
import { guestNames } from "./event-words.js";
import { editScopeLine, movedAcross, repeatLine } from "./EventActionQuestion.js";
import { changeScopes } from "./change-scopes.js";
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
  connection: CalendarConnectionRecord | undefined;
  /** The change names another time. */
  moves: boolean;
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
  connection,
  moves,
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
  const whom = guestNames(question?.names ?? [], locale, t);
  const title = draft.title.trim();
  const moved =
    original.repeat !== null &&
    movedAcross(port.events(), original.uid, face.ref.occurrence, original.calendarId);
  const scopes = changeScopes(original, connection, moves);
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
          follows={
            original.status === "cancelled"
              ? t("edit.seriesOff")
              : editScopeLine(
                  repeatLine(original.repeat?.rules[0], original.start.value, t, locale, original.start.zone),
                  exception !== null && scopes.includes("following"),
                  Number(exception?.recurrenceId) === Date.parse(original.startsAt),
                  t,
                  moved && scopes.includes("following"),
                )
          }
          cancel={t("edit.cancel")}
          scopes={[
            // A changed rule cannot be one occurrence's; a removed rule leaves no following part.
            ...(scopes.includes("occurrence") && draft.repeat === (original.repeat?.rules[0] ?? null)
              ? [scope("occurrence", "onlyThisEvent", "1")]
              : []),
            ...(scopes.includes("following") && draft.repeat !== null
              ? [scope("following", "following", "2")]
              : []),
            ...(scopes.includes("record") ? [scope("record", "allEvents", "3")] : []),
          ]}
        />
      )}
      {question && question.invited.length === 0 && (
        <QuestionBeforeAct
          open
          anchor={anchor}
          onClose={cancel}
          question={t("edit.tell", { guests: whom })}
          follows={title}
          cancel={t("edit.cancel")}
          answers={[
            {
              id: "send",
              label: t("edit.sendUpdate"),
              keyHint: "↵",
              onPress: confirm,
            },
          ]}
        />
      )}
    </>
  );
}
