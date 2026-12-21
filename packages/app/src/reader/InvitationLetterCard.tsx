import { InvitationGuests } from "./InvitationGuests.js";
import { linkedText } from "../text/linked-text.js";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Button, Dot, RefusalLine } from "@ohmail/ui/base";
import { InvitationCard, type EventCardRow } from "@ohmail/ui/calendar";
import { InvitationCalendarSlot } from "./InvitationCalendarSlot.js";
import type { CalendarEventRecord, CalendarPort } from "@ohmail/app-logic/calendar";
import { useDoors } from "@ohmail/app-logic/reader/doors";
import type { DistinctCalendarEvent } from "@ohmail/client-engine";
import type {
  CalendarTime,
  EngineMessage,
  InvitationAnswer,
  InvitationAnswerBody,
  InvitationAnswerResult,
} from "@ohmail/wire";
import { useCalendarInvitation, useFrame, useReport } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { commitAction } from "../calendar/commit-event-action.js";
import { useInvitationAnswer } from "../invitations/EventAnswers.js";
import { AnswerChoices } from "../invitations/AnswerChoices.js";
import { useLetterView, withLetterAnswer, type LetterView } from "./invitation-letter-view.js";
import type { CalendarEventFace } from "../calendar/faces.js";
import { useInvitationFiling } from "./use-invitation-filing.js";

export interface InvitationLetterProps {
  message: EngineMessage;
  linkedRecord?: CalendarEventRecord;
  invitation: NonNullable<EngineMessage["invitation"]>;
  title: string;
  when: string | null;
  place: string | null;
  from: string | null;
  start: CalendarTime | null;
  end: CalendarTime | null;
  repeat: string | null;
  copyable: boolean;
  detailsFrom?: (events: readonly DistinctCalendarEvent[]) => InvitationDetails | null;
  chosenCalendarId?: string;
  reply: (body: InvitationAnswerBody, key: string) => Promise<InvitationAnswerResult>;
  /** A portal target in the letter head for the compact view of a long invitation. */
  compactTarget?: HTMLElement | null;
}
type InvitationDetails = Pick<
  InvitationLetterProps,
  "title" | "when" | "place" | "from" | "start" | "end" | "repeat" | "copyable"
>;
export function InvitationLetterCard(props: InvitationLetterProps) {
  const { host } = useFrame();
  return <LetterCard {...props} port={host.wires.calendar} />;
}

type LetterCardProps = InvitationLetterProps & { port: CalendarPort | typeof NONE };

function unavailableCalendar(port: LetterCardProps["port"], canFile: boolean) {
  if (port === NONE) return "calendarDisabled";
  return canFile ? null : "detailsUnavailable";
}

function useLetterActions(props: LetterCardProps, view: LetterView) {
  const { invitation, port } = props;
  const { alreadyOnCalendar, record, target, face, placed, text } = view;
  const { commands } = useFrame();
  const pending = useCalendarInvitation();
  const provider = useInvitationAnswer(port);
  const [confirmed, setConfirmed] = useState<InvitationAnswer | null>(null);
  const [replyNotice, setReplyNotice] = useState<{ said: string; at: string | null } | null>(null);
  const request = useRef(false);
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useLayoutEffect(() => setConfirmed(null), [invitation.answeredAt]);

  const providerCopy =
    record && !view.personal && view.current && provider.invitation(record.id) ? record : null;
  const answer = confirmed ?? (providerCopy ? view.answer : view.letterAnswer);
  const { canFile, maySave, failed, waiting, save } = useInvitationFiling(props, answer, port, view, live);
  const mayAdd = !providerCopy && answer !== null && !waiting && maySave;
  /* With no calendar to keep it in, the answer still goes by mail; connecting one is offered beside it. */
  const connect =
    !target && !alreadyOnCalendar && !providerCopy && port !== NONE
      ? () => commands.go({ place: "calsettings", sub: "calaccounts" })
      : undefined;

  const send = async (value: InvitationAnswer) => {
    if (view.cancelled || waiting || request.current) return;
    request.current = true;
    setReplyNotice(null);
    try {
      if (providerCopy) {
        await provider.answerRecord(providerCopy, value, placed ? placed.seriesUpdatedAt : undefined);
        return;
      }
      if (props.linkedRecord) return;
      const result = await props.reply(
        { answer: value, basis: confirmed ?? invitation.answer },
        crypto.randomUUID(),
      );
      if (result.status !== "sent" && result.status !== "already") {
        const said = text(result.status === "unverified" ? "answerUnverified" : "answerPending");
        if (live.current) setReplyNotice({ said, at: invitation.answeredAt ?? null });
        return;
      }
      if (live.current) setConfirmed(value);
      if (canFile) await save(value);
    } catch {
      if (live.current) setReplyNotice({ said: text("answerUnverified"), at: invitation.answeredAt ?? null });
    } finally {
      request.current = false;
    }
  };
  const unavailableKey =
    providerCopy || alreadyOnCalendar || connect ? null : unavailableCalendar(port, canFile);
  const unavailable = unavailableKey && text(unavailableKey);
  const existingCopy = !!view.copy && !view.copy.uid.startsWith("pending:");
  const couldNotFile = !providerCopy && !canFile && answer !== null && (!existingCopy || confirmed !== null);
  const reason = failed ?? (couldNotFile ? unavailable : null);
  const shown = replyNotice?.at === (invitation.answeredAt ?? null) ? replyNotice.said : null;
  const notice =
    shown ?? (reason ? text(existingCopy ? "calendarUpdateRefused" : "calendarRefused", { reason }) : null);
  const open =
    face && !view.hidden
      ? () => {
          if (placed) {
            commands.go({
              place: "day",
              sub: face.ref.day,
              open: placed.id,
              words: { invitation: placed.id },
            });
          } else {
            if (target) view.choose(target.id);
            pending.current = {
              ...withLetterAnswer(face, answer),
              invitation: {
                ...props,
                invitation: { ...invitation, answer: confirmed ?? invitation.answer },
                chosenCalendarId: target?.id,
              },
            };
            commands.go({ place: "day", sub: face.ref.day, open: face.id, words: { invitation: face.id } });
          }
        }
      : undefined;
  const { remove, gone } = useLetterRemoval(props, view, live);

  const add = async () => {
    if (!mayAdd || answer === null || request.current) return;
    request.current = true;
    try {
      await save(answer, true);
    } finally {
      request.current = false;
    }
  };
  return {
    send,
    mayAnswerThroughProvider: !!providerCopy,
    linked: !!props.linkedRecord,
    canPropose: !!(providerCopy && placed && !placed.viewOnly && port !== NONE && port.holdProposal && open),
    open,
    remove,
    add,
    gone,
    answer,
    canFile,
    mayAdd,
    connect,
    notice,
    waiting,
    unavailable: !connect && reason && !shown ? null : unavailable,
    addLabel: text(existingCopy ? "retryUpdate" : "add"),
  };
}

function useLetterRemoval(props: LetterCardProps, view: LetterView, live: { current: boolean }) {
  const { invitation, message, port } = props;
  const { record, locale } = view;
  const report = useReport();
  const eventText = useText("event");
  const [gone, setGone] = useState(false);
  const removeRecord = view.hidden ? undefined : view.cancelled ? record : view.declinedCopy;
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
                ...(invitation.method === "CANCEL" && { cancelledBy: message.id }),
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

function LetterCard({ compactTarget, ...props }: LetterCardProps) {
  const { from, port } = props;
  const view = useLetterView(props);
  const { current, record, calendar, target, cancelled, conflicts, previous, text } = view;
  // A letter that carries no event of its own (an Outlook Web App link) shows its calendar event's title and place.
  const eventOnly = props.when === null && current && record ? record : null;
  const title = eventOnly?.title || props.title;
  const place = props.place ?? eventOnly?.place ?? null;
  const actions = useLetterActions(props, view);
  const { open, remove, gone, answer, waiting } = actions;
  const calendarText = useText("calendar");
  const answers = (compact = false) => (
    <>
      {(!remove || !actions.mayAnswerThroughProvider) && (
        <LetterAnswers view={view} actions={actions} compact={compact} />
      )}
      {compact && cancelled && !remove && text("cancelled")}
      {remove && (
        <Button kind="two" size="s" onPress={() => void remove()}>
          {calendarText(cancelled ? "actions.removeFromCalendar" : "actions.removeDeclined")}
        </Button>
      )}
    </>
  );
  const cardProps = {
    kind: text(cancelled ? "cancelled" : view.changed ? "changed" : "invitation"),
    title,
    when: view.when ?? "",
    compactWhen: view.compactWhen,
    compactNote: actions.notice ?? actions.unavailable ?? (waiting ? text("calendarPending") : undefined),
    was: previous ?? undefined,
    lines: [
      ...(place ? [linkedText(place)] : []),
      ...(from ? [text("from", { organizer: eventOnly?.organizer?.name || from })] : []),
      ...(eventOnly?.invitees.length
        ? [<InvitationGuests key={eventOnly.id} invitees={eventOnly.invitees} />]
        : []),
    ],
    around: conflicts,
    answers: answers(),
    goes: waiting ? (
      text("calendarPending")
    ) : !gone && current && calendar && !view.copy?.uid.startsWith("pending:") ? (
      <>
        {text("on", { title, calendar: calendar.name })}
        <Dot kind="ink" />
      </>
    ) : !cancelled && !record && actions.canFile && target && answer !== "declined" ? (
      <>
        {text.rich("goes", {
          title: title.split(",")[0]!,
          calendar: () => <InvitationCalendarSlot view={view} />,
        })}
        <Dot kind="hot" />
      </>
    ) : (
      text("notOn")
    ),
    show: port !== NONE && open ? { label: text("show"), onPress: open } : undefined,
  } satisfies ComponentProps<typeof InvitationCard>;
  return (
    <>
      <InvitationCard {...cardProps} />
      {compactTarget &&
        createPortal(
          <InvitationCard {...cardProps} compact answers={answers(true)} date={view.dateBlock()} />,
          compactTarget,
        )}
    </>
  );
}

function LetterAnswers({
  view,
  actions,
  compact = false,
}: {
  compact?: boolean;
  view: LetterView;
  actions: ReturnType<typeof useLetterActions>;
}) {
  const calendarText = useText("calendar");
  const pending = useCalendarInvitation();
  const propose =
    actions.canPropose && view.placed && view.record
      ? {
          label: calendarText("proposal.action"),
          onPress: () => {
            if (!view.placed || !view.record) return;
            pending.propose = { id: view.placed.id, base: view.record.updatedAt };
            actions.open?.();
          },
        }
      : undefined;
  if (view.cancelled || !view.mailAnswer || (actions.linked && !actions.mayAnswerThroughProvider))
    return null;
  const { text } = view;
  const { send, add, addLabel, answer, mayAdd, connect, unavailable, notice, waiting } = actions;
  return (
    <>
      {connect && (
        <Button kind={compact ? "two" : "quiet"} size="s" onPress={connect}>
          {text("connect")}
        </Button>
      )}
      {unavailable && !compact && (
        <RefusalLine start way={connect && { label: text("connect"), onPress: connect }}>
          {unavailable}
        </RefusalLine>
      )}
      {notice && !compact && (
        <RefusalLine start alert>
          {notice}
        </RefusalLine>
      )}
      {!(compact && notice && mayAdd) && (
        <AnswerChoices
          on="sheet"
          answer={answer ?? "none"}
          readOnly={waiting}
          propose={propose}
          onAnswer={(value) => void send(value)}
        />
      )}
      {mayAdd && (!compact || notice) && (
        <Button kind="quiet" size="s" onPress={() => void add()}>
          {addLabel}
        </Button>
      )}
    </>
  );
}

export interface PendingInvitationDetails {
  event: CalendarEventFace | null;
  rows: EventCardRow[];
  answers: ReactNode;
}

export function PendingInvitationControls({
  invitation,
  render,
}: {
  invitation: InvitationLetterProps;
  render: (details: PendingInvitationDetails) => ReactNode;
}) {
  const { host, commands } = useFrame();
  const t = useText("calendar");
  const text = useText("readerInvitation");
  const { files } = useDoors();
  const { detailsFrom, message } = invitation;
  const hold = files?.hold;
  // The preview can outlive the reader that began loading the calendar attachment.
  useEffect(() => detailsFrom && hold?.(message.id), [detailsFrom, hold, message.id]);
  const details = detailsFrom?.(files?.eventsOf(message.id) ?? []);
  const props = { ...invitation, ...details, port: host.wires.calendar };
  const view = useLetterView(props);
  const actions = useLetterActions(props, view);
  const rows: EventCardRow[] = [];
  if (view.target)
    rows.push({ label: text("destination"), children: <InvitationCalendarSlot view={view} /> });
  if (props.from) rows.push({ label: t("edit.from"), text: props.from });
  rows.push({
    label: t("actions.openLetter"),
    link: {
      label: invitation.message.subject,
      onPress: () => commands.go({ place: "ohbox", open: invitation.message.id }),
    },
  });
  return render({
    event: view.placed || (view.face && withLetterAnswer(view.face, actions.answer)),
    rows,
    answers: <LetterAnswers view={view} actions={actions} />,
  });
}
