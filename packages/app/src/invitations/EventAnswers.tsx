import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  viewOnlyOf,
  pressAndHear,
  type CalendarConnectionRecord,
  type CalendarEventRecord,
  type CalendarPort,
  type CalendarRecord,
} from "@ohmail/app-logic/calendar";
import {
  invitedByOthers,
  repliesUnsupported,
  type InvitationAnswer,
} from "@ohmail/app-logic/calendar/invitations";
import { NONE } from "../host/index.js";
import { useFrame, useReport } from "../frame/commands.js";
import { useCalendarOwnAddresses } from "../calendar/own-addresses.js";
import { useText } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";
import type { CalendarEventFace } from "../calendar/faces.js";
import { CalendarRecordScope } from "../calendar/EventActionQuestion.js";
import type { AnswerSwitchProps } from "@ohmail/ui/calendar";
import { AnswerChoices } from "./AnswerChoices.js";

const NO_OWN_ADDRESSES: ReadonlySet<string> = new Set();

export function useInvitationAnswer(port: CalendarPort | typeof NONE) {
  const { host } = useFrame();
  const addresses = useCalendarOwnAddresses();
  const calendarOnly = host.capabilities.products === "calendar";
  const own = useMemo(() => addresses && new Set(addresses.map((a) => a.trim().toLowerCase())), [addresses]);
  const report = useReport();
  const e = useResultText(useText("event"));
  const t = useResultText(useText("invitations"));
  const pending = useRef(new Map<string, symbol>());
  useLayoutEffect(
    () => () => {
      pending.current.clear();
    },
    [port, host.engine],
  );

  const invitation = (recordId: string) => {
    if (port === NONE || (own === null && !calendarOnly)) return null;
    const record = port.events().find((item) => item.record.id === recordId)?.record;
    const calendar = record
      ? host.engine.store.get<CalendarRecord>("calendar", record.calendarId)
      : undefined;
    if (
      !record ||
      record.heldBack ||
      record.status === "cancelled" ||
      !calendar?.shown ||
      !invitedByOthers(record, own ?? NO_OWN_ADDRESSES, calendar)
    )
      return null;
    const connection = host.engine.store.get<CalendarConnectionRecord>(
      "calendar_connection",
      calendar.connectionId,
    );
    return viewOnlyOf(calendar, connection) || repliesUnsupported(calendar, connection) ? null : record;
  };
  const answer = async (
    recordId: string,
    value: InvitationAnswer,
    reviewed: {
      base: string;
      seriesBase?: string;
      occurrence: string | null;
      copy?: { calendarId: string; attendee: string };
      answerAgain?: boolean;
    },
  ) => {
    if (port === NONE) return;
    const current = invitation(recordId);
    if (pending.current.has(recordId)) return;
    if (reviewed.base !== current?.updatedAt) {
      report(e.current("refusal.changed"));
      return;
    }
    if (!current?.myAnswer || (current.myAnswer === value && !reviewed.answerAgain)) return;
    const request = Symbol();
    pending.current.set(recordId, request);
    try {
      const outcome = await pressAndHear(port, {
        kind: "calendar_event_answer",
        eventId: recordId,
        base: reviewed.seriesBase ? `${reviewed.base}/${reviewed.seriesBase}` : reviewed.base,
        answer: value,
        ...(reviewed.copy && { copy: reviewed.copy }),
        scope:
          reviewed.occurrence === null ? { kind: "record" } : { kind: "occurrence", at: reviewed.occurrence },
      });
      if (pending.current.get(recordId) !== request) return;
      if (outcome.verdict?.kind === "taken") report(t.current(`answer.${value}`));
      else if (outcome.say !== null) report(e.current(outcome.say));
    } catch {
      if (pending.current.get(recordId) === request) report(e.current("refusal.unknown"));
    } finally {
      if (pending.current.get(recordId) === request) pending.current.delete(recordId);
    }
  };
  const answerRecord = (record: CalendarEventRecord, value: InvitationAnswer, seriesBase?: string) => {
    const occurrence = record.recurrenceId || null;
    if (occurrence !== null && !seriesBase) {
      report(e.current("refusal.changed"));
      return;
    }
    return answer(record.id, value, {
      base: record.updatedAt,
      seriesBase: occurrence === null ? undefined : seriesBase,
      occurrence,
      ...(record.hideAttendee && { copy: { calendarId: record.calendarId, attendee: record.hideAttendee } }),
    });
  };
  return { invitation, answer, answerRecord };
}

export type InvitationActions = ReturnType<typeof useInvitationAnswer>;

export function EventAnswers({
  reply,
  event,
  propose,
}: {
  reply: InvitationActions;
  event: CalendarEventFace;
  propose?: AnswerSwitchProps["propose"];
}) {
  const response = useEventResponse(reply, event);
  return response.answer ? (
    <>
      <AnswerChoices
        on="sheet"
        answer={response.answer}
        propose={propose}
        onAnswer={response.choose}
        allowCurrent={response.canAnswerSeries}
      />
      {response.question}
    </>
  ) : null;
}

export function useEventResponse(reply: InvitationActions, event: CalendarEventFace, done?: () => void) {
  const t = useText("calendar");
  const report = useReport();
  const e = useText("event");
  const [review, setReview] = useState<{
    anchor: HTMLElement;
    answer: InvitationAnswer;
    base: string;
    seriesBase: string;
    copy?: { calendarId: string; attendee: string };
  } | null>(null);
  const words = useText("invitations");
  const record = reply.invitation(event.recordId);
  const series = event.ref.occurrence !== null ? reply.invitation(event.ref.event) : null;
  const answer = record?.myAnswer ? (event.waits ? "none" : (event.said?.answer ?? record.myAnswer)) : null;
  const canAnswerSeries = series !== null && event.said?.apart === true && event.status === null;
  const close = () => {
    setReview(null);
    done?.();
  };
  const choose = (value: InvitationAnswer, anchor: HTMLElement) => {
    if (!record?.myAnswer || !event.updatedAt || (value === answer && !canAnswerSeries)) return;
    if (series) {
      if (!event.seriesUpdatedAt) return;
      setReview({
        anchor,
        answer: value,
        base: event.updatedAt,
        seriesBase: event.seriesUpdatedAt,
        copy: series.hideAttendee
          ? { calendarId: series.calendarId, attendee: series.hideAttendee }
          : undefined,
      });
    } else {
      done?.();
      if (event.ref.occurrence === null) {
        void reply.answer(event.recordId, value, {
          base: event.updatedAt,
          occurrence: null,
          ...(record.hideAttendee && {
            copy: { calendarId: record.calendarId, attendee: record.hideAttendee },
          }),
        });
      }
    }
  };
  const occurrence = !record?.thisAndFuture && event.ref.occurrence !== null && review?.answer !== answer;
  const question = review && record && series && (
    <CalendarRecordScope
      anchor={review.anchor}
      question={
        answer === "none" || review.answer === answer
          ? t("actions.answerScope", { title: event.title })
          : t("actions.changeAnswer", { answer: words(`answer.${review.answer}`) })
      }
      occurrence={occurrence}
      follows={occurrence ? t("actions.answerScopeHelp") : undefined}
      onClose={close}
      onChoose={(scope) => {
        close();
        if (review.base !== record.updatedAt || series.updatedAt !== review.seriesBase) {
          report(e("refusal.changed"));
          return;
        }
        // A provider exception is its own target. Keep the paired series stamp so the
        // write can verify both copies before answering that occurrence.
        const exception = scope === "occurrence" && record.id !== series.id;
        void reply.answer(exception ? record.id : series.id, review.answer, {
          base: exception ? review.base : review.seriesBase,
          ...(exception && { seriesBase: review.seriesBase }),
          occurrence: scope === "record" ? null : event.ref.occurrence,
          answerAgain: scope === "occurrence" && event.answerRefusal === "answer_changed",
          copy: review.copy,
        });
      }}
    />
  );
  return { answer, choose, canAnswerSeries, question, reviewing: review !== null };
}
