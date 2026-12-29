import { useRef } from "react";
import { HeldRow } from "../calendar/HeldRow.js";
/**
 * ONE INVITATION IN THE PANEL: its row, with the answers on the open row, and under the open one its facts. A
 * calendar that can only be looked at shows the answer given as a tag and draws no answers; a cancelled one is struck
 * and offers nothing. Where the answer waits, and why a write was not saved, are said from the row itself.
 */
import { Button, RefusalLine, Tag } from "@ohmail/ui/base";
import { EventCard, type CalendarTone } from "@ohmail/ui/calendar";
import { FAULT_KEYS, REFUSAL_KEYS } from "@ohmail/app-logic/calendar";
import type { InvitationAnswer, InvitationRow } from "@ohmail/app-logic/calendar/invitations";
import { useLocale, useText } from "../text/index.js";
import { whenOf } from "./words.js";

import { AnswerChoices, isAnswer } from "./AnswerChoices.js";

export interface InvitationItemProps {
  readonly row: InvitationRow;
  readonly open: boolean;
  readonly today: string;
  readonly calendar: { readonly name: string; readonly tone: CalendarTone };
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onAnswer: (answer: InvitationAnswer) => void;
  readonly onRetry: (row: InvitationRow) => void;
  readonly onLetGo: (writeId: string) => void;
}

/** Why the last write of this invitation was not saved, as a sentence of the event's namespace. */
function faultKey(refusal: NonNullable<InvitationRow["refusal"]>, unsupported?: boolean): string {
  if (unsupported && refusal === "invitees_unsupported") return "fault.repliesUnsupported";
  if (refusal === "version_stale") return "fault.answerStale";
  return refusal in FAULT_KEYS
    ? FAULT_KEYS[refusal as keyof typeof FAULT_KEYS]
    : REFUSAL_KEYS[refusal as keyof typeof REFUSAL_KEYS];
}

export function InvitationItem(p: InvitationItemProps) {
  const t = useText("invitations");
  const e = useText("event");
  const locale = useLocale();
  const { row } = p;
  const rowRef = useRef<HTMLDivElement>(null);
  const organizer = row.organizer.trim();
  const calendarName = p.calendar.name.trim();
  const unverified = row.refusal === "answer_unverified";
  const confirmationNote = unverified
    ? e("fault.answerUnverified")
    : row.refusal === "answer_unconfirmed"
      ? e("replyMayNotHaveReachedOrganizer")
      : null;
  const when = whenOf(row.when, row.day, p.today, locale, t);
  const waits = !row.cancelled && !row.repliesUnsupported && row.answer === "none";
  const given = isAnswer(row.answer) ? row.answer : null;
  const answers =
    !row.cancelled && !row.viewOnly && p.open ? (
      <AnswerChoices answer={row.answer} onAnswer={p.onAnswer} />
    ) : undefined;
  const status =
    row.replyUnconfirmed || unverified
      ? e("replyUnconfirmed")
      : row.waiting !== null
        ? e(`waiting.${row.waiting}`)
        : null;
  const second = `${when} · ${status ?? (row.cancelled ? t("cancelled") : row.organizer)}`;
  const tagText = given && (!p.open || row.viewOnly) ? t(`answer.${given}`) : null;
  /* A cancelled row keeps the struck-through meaning in its name: cancellation and state stand as separate words. */
  const spoken =
    status === null
      ? null
      : row.cancelled
        ? [when, t("cancelled"), status]
        : organizer !== ""
          ? [when, organizer, status]
          : null;
  const label =
    calendarName || spoken !== null
      ? [row.title, tagText, spoken ? spoken.join(" · ") : second, calendarName].filter(Boolean).join(" · ")
      : null;
  return (
    <>
      <HeldRow
        ref={rowRef}
        mark={{ kind: "calendar", tone: p.calendar.tone }}
        title={row.title}
        time=""
        second={second}
        {...(tagText !== null ? { tag: <Tag>{tagText}</Tag> } : {})}
        {...(label === null ? {} : { label })}
        waits={waits}
        off={row.cancelled}
        quiet={given === "declined"}
        open={p.open}
        tail={answers}
        onOpen={p.onOpen}
      />
      {p.open ? (
        <EventCard
          frame="inline"
          neutralHead
          title={row.title}
          tone={p.calendar.tone}
          when={whenOf(row.when, row.day, p.today, locale, t, true)}
          {...(row.place?.trim() ? { where: [{ text: row.place.trim() }] } : {})}
          tags={[
            ...(row.cancelled ? [{ text: t("cancelled"), hot: true }] : []),
            /* A card set into a list draws no head act: why it cannot be answered stands with its tags. */
            ...(row.viewOnly && !row.repliesUnsupported
              ? [{ text: e(row.connectionStopped ? "refusal.connection" : "refusal.readOnly") }]
              : []),
          ]}
          close={{
            label: t("close"),
            /* The keyboard returns to the row the details came from, before they go. */
            onPress: () => {
              rowRef.current?.focus({ preventScroll: true });
              p.onClose();
            },
          }}
          rows={[
            ...(organizer ? [{ label: t("from"), text: organizer }] : []),
            ...(calendarName ? [{ label: t("calendar"), tone: p.calendar.tone, text: calendarName }] : []),
            ...(row.repliesUnsupported && !row.cancelled && row.refusal !== "invitees_unsupported"
              ? [{ label: "", note: e("fault.repliesUnsupported") }]
              : []),
            ...(row.refusal === null
              ? []
              : [
                  {
                    ...(confirmationNote !== null
                      ? { label: e("replyUnconfirmed"), note: confirmationNote }
                      : {
                          label: e("notSaved"),
                          wrap: true,
                          text: e(faultKey(row.refusal, row.repliesUnsupported)),
                        }),
                    ...(row.refusedWriteId === null ? {} : { children: <Ways {...p} /> }),
                  },
                ]),
          ]}
        />
      ) : null}
    </>
  );
}

function Ways({ row, onRetry, onLetGo }: Pick<InvitationItemProps, "row" | "onRetry" | "onLetGo">) {
  const t = useText("invitations");
  const e = useText("event");
  const id = row.refusedWriteId;
  const resendReply = row.refusal === "answer_unconfirmed";
  if (
    id === null ||
    row.refusal === "answer_changed" ||
    row.refusal === "answer_unverified" ||
    (resendReply && (row.cancelled || row.viewOnly))
  )
    return null;
  return (
    <>
      {!row.repliesUnsupported && (
        <Button kind="two" size="s" onPress={() => onRetry(row)}>
          {resendReply ? e("sendReplyAgain") : t("sendAgain")}
        </Button>
      )}
      {!resendReply && (
        <Button kind="quiet" size="s" onPress={() => onLetGo(id)}>
          {t("letGo")}
        </Button>
      )}
    </>
  );
}

export function InvitationRefusal(p: Pick<InvitationItemProps, "row" | "onRetry" | "onLetGo">) {
  const t = useText("event");
  const fault = p.row.refusal;
  if (!fault) return null;
  if (fault === "answer_unconfirmed" || fault === "answer_unverified")
    return (
      <div>
        <p className="cal-invitation-detail">{t("replyUnconfirmed")}</p>
        <p className="cal-invitation-detail">
          {t(fault === "answer_unverified" ? "fault.answerUnverified" : "replyMayNotHaveReachedOrganizer")}
        </p>
        <Ways {...p} />
      </div>
    );
  return (
    <div>
      <RefusalLine>{t(faultKey(fault, p.row.repliesUnsupported))}</RefusalLine>
      <Ways {...p} />
    </div>
  );
}
