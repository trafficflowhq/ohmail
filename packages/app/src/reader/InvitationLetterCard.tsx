import { InvitationGuests } from "./InvitationGuests.js";
import { linkedText } from "../text/linked-text.js";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Button, Dot, EndDot, RefusalLine } from "@ohmail/ui/base";
import { InvitationCard, type EventCardRow } from "@ohmail/ui/calendar";
import { InvitationCalendarSlot } from "./InvitationCalendarSlot.js";
import type { CalendarEventRecord, CalendarPort } from "@ohmail/app-logic/calendar";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import { useDoors } from "@ohmail/app-logic/reader/doors";
import type { DistinctCalendarEvent } from "@ohmail/client-engine";
import type {
  CalendarTime,
  EngineMessage,
  InvitationAnswer,
  InvitationAnswerBody,
  InvitationAnswerResult,
} from "@ohmail/wire";
import { useCalendarInvitation, useFrame } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { useInvitationAnswer } from "../invitations/EventAnswers.js";
import { AnswerChoices } from "../invitations/AnswerChoices.js";
import { useLetterView, withLetterAnswer, type LetterView } from "./invitation-letter-view.js";
import { useLetterWays } from "./invitation-letter-ways.js";
import type { CalendarEventFace } from "../calendar/faces.js";
import { useInvitationFiling } from "./use-invitation-filing.js";
import { refusedAnswer, useLetterRemoval } from "./invitation-letter-acts.js";
import { useCalendarLetter } from "../calendar/use-event-letters.js";
import { letterLabel } from "../calendar/letter-label.js";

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
  /** Its days are listed one by one, beside or instead of a rule. */
  listed?: boolean;
  /** Its calendar file is still being fetched: what it lacks cannot be said yet. */
  filePending?: boolean;
  detailsFrom?: (events: readonly DistinctCalendarEvent[]) => InvitationDetails | null;
  chosenCalendarId?: string;
  reply: (body: InvitationAnswerBody, key: string) => Promise<InvitationAnswerResult>;
  /** A portal target in the letter head for the compact view of a long invitation. */
  compactTarget?: HTMLElement | null;
}
type InvitationDetails = Pick<
  InvitationLetterProps,
  "title" | "when" | "place" | "from" | "start" | "end" | "repeat" | "copyable" | "listed"
>;
export function InvitationLetterCard(props: InvitationLetterProps) {
  const { host } = useFrame();
  return <LetterCard {...props} port={host.wires.calendar} />;
}

export type LetterCardProps = InvitationLetterProps & { port: CalendarPort | typeof NONE };

function unavailableCalendar({ port, filePending }: LetterCardProps, canFile: boolean) {
  if (port === NONE) return "calendarDisabled";
  return canFile || filePending ? null : "detailsUnavailable";
}

function useLetterActions(props: LetterCardProps, view: LetterView) {
  const { invitation, port } = props;
  const { alreadyOnCalendar, record, placed, text } = view;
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
  const [owed, setOwed] = useState<{ letter: string; answer: InvitationAnswer } | null>(null);
  /* The letter's file or the list of calendars can still be on its way, so a sent answer may not be saveable yet. */
  const arriving =
    props.filePending === true || (port !== NONE && !view.target && !(view.calendars ?? []).length);
  /* One answer of this letter is kept, and only until another answer, another letter or the calendar speaks over it. */
  const kept =
    !providerCopy &&
    !view.cancelled &&
    view.replacedBy === null &&
    !view.alreadyOnCalendar &&
    !view.copy &&
    owed !== null &&
    owed.letter === props.message.id
      ? owed
      : null;
  /* Where there is no calendar to wait for, connecting one is offered beside the answer, as before. */
  const holding = (kept !== null && props.filePending === true && !!view.target) || waiting;
  useEffect(() => {
    /* What is kept is saved with what the card knows now, once, when it can be filed at all. */
    const due = kept;
    if (!due || !canFile) return;
    setOwed(null);
    void save(due.answer);
  }, [kept, canFile, save]);
  const mayAdd = !providerCopy && answer !== null && !waiting && maySave;
  const { open, connect } = useLetterWays(props, view, {
    answer,
    confirmed,
    ofProvider: providerCopy !== null,
  });

  const send = async (value: InvitationAnswer) => {
    if (view.cancelled || view.replacedBy !== null || waiting || request.current) return;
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
      else if (arriving && live.current) setOwed({ letter: props.message.id, answer: value });
    } catch (error) {
      const word = live.current && refusedAnswer(error, view);
      if (word) setReplyNotice({ said: text(word), at: invitation.answeredAt ?? null });
    } finally {
      request.current = false;
    }
  };
  const unavailableKey =
    providerCopy || alreadyOnCalendar || connect || holding ? null : unavailableCalendar(props, canFile);
  const unavailable = unavailableKey && text(unavailableKey);
  const existingCopy = !!view.copy && !view.copy.uid.startsWith("pending:");
  const couldNotFile = !providerCopy && !canFile && answer !== null && (!existingCopy || confirmed !== null);
  const reason = failed ?? (couldNotFile ? unavailable : null);
  const shown = replyNotice?.at === (invitation.answeredAt ?? null) ? replyNotice.said : null;
  const notice =
    shown ?? (reason ? text(existingCopy ? "calendarUpdateRefused" : "calendarRefused", { reason }) : null);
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
    holding,
    unavailable: !connect && reason && !shown ? null : unavailable,
    addLabel: text(existingCopy ? "retryUpdate" : "add"),
  };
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
  const { open, remove, gone, answer, holding } = actions;
  const calendarText = useText("calendar");
  const answers = (compact = false) => (
    <>
      {(!remove || !actions.mayAnswerThroughProvider) && (
        <LetterAnswers view={view} actions={actions} compact={compact} />
      )}
      {compact && cancelled && !remove && <span aria-hidden="true">{text("cancelled")}</span>}
      {remove && (
        <Button kind="two" size="s" onPress={() => void remove()}>
          {calendarText(cancelled ? "actions.removeFromCalendar" : "actions.removeDeclined")}
        </Button>
      )}
    </>
  );
  const cardProps = {
    kind: text(cancelled ? "cancelled" : view.changed || view.replacedBy !== null ? "changed" : "invitation"),
    title,
    when: view.when ?? "",
    compactWhen: view.compactWhen,
    compactNote: actions.notice ?? actions.unavailable ?? (holding ? text("calendarPending") : undefined),
    was: previous ?? undefined,
    lines: [
      ...(view.repeats ? [view.repeats] : []),
      ...(place ? [linkedText(place)] : []),
      ...(from
        ? [
            text("from", {
              organizer: eventOnly?.organizer
                ? displayAddressee(eventOnly.organizer.name, eventOnly.organizer.address)
                : from,
            }),
          ]
        : []),
      ...(eventOnly?.invitees.length
        ? [<InvitationGuests key={eventOnly.id} invitees={eventOnly.invitees} />]
        : []),
    ],
    around: conflicts,
    answers: answers(),
    goes: holding ? (
      text("calendarPending")
    ) : !gone && current && calendar && !view.copy?.uid.startsWith("pending:") ? (
      <EndDot kind="ink" wrapLastWord>
        {text("on", { title, calendar: calendar.name })}
      </EndDot>
    ) : !cancelled && !record && actions.canFile && target && answer !== "declined" ? (
      <>
        {text.rich("goes", {
          title,
          calendar: () => <InvitationCalendarSlot view={view} />,
        })}
        <Dot kind="hot" />
      </>
    ) : actions.connect ? (
      actions.answer && text("answerSent")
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
  if (view.replacedBy !== null) {
    const way = view.newer && { label: text("openNewer"), onPress: view.newer };
    return compact ? (
      way ? (
        <Button kind="two" size="s" onPress={way.onPress}>
          {way.label}
        </Button>
      ) : null
    ) : (
      <RefusalLine start way={way}>
        {text("replaced")}
      </RefusalLine>
    );
  }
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
  const letter = useCalendarLetter(message.id, message.mailboxId);
  const hold = files?.hold;
  // The preview can outlive the reader that began loading the calendar attachment.
  useEffect(() => detailsFrom && hold?.(message.id), [detailsFrom, hold, message.id]);
  const details = detailsFrom?.(files?.eventsOf(message.id) ?? []);
  const filePending = files?.eventsPending?.(message.id) === true;
  const props = { ...invitation, ...details, filePending, port: host.wires.calendar };
  const view = useLetterView(props);
  const actions = useLetterActions(props, view);
  const rows: EventCardRow[] = [];
  if (view.target)
    rows.push({ label: text("destination"), children: <InvitationCalendarSlot view={view} /> });
  if (props.from) rows.push({ label: t("edit.from"), text: props.from });
  if (view.repeats) rows.push({ label: t("edit.repeatLabel"), text: view.repeats });
  rows.push({
    label: t("actions.openLetter"),
    link: {
      label: letterLabel(invitation.message.subject, t),
      onPress: letter ? letter.open : () => commands.go({ place: "ohbox", open: invitation.message.id }),
    },
  });
  return render({
    event: view.placed || (view.face && withLetterAnswer(view.face, actions.answer)),
    rows,
    answers: <LetterAnswers view={view} actions={actions} />,
  });
}
