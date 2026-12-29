import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import type { PanelVerb } from "@ohmail/ui/mail";
import { Button } from "@ohmail/ui/base";
import { EventBridge, type EventCardRow, type EventCardProps } from "@ohmail/ui/calendar";
import { useEventPlacement } from "./use-event-placement.js";
import type { Text } from "../text/index.js";
import { linkedText } from "../text/linked-text.js";
import { EventInvitees } from "./EventInvitees.js";
import { movePending } from "./editable-event.js";
import type { CalendarEventFace } from "./faces.js";
import type { useMaps } from "./use-place-suggestions.js";
import { reminderLine } from "./repeat.js";
import { repeatLine } from "./EventActionQuestion.js";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import { contactAddressKey as keyOf } from "@ohmail/app-logic/calendar/beside";
import { returnToCalendar } from "./return-to-calendar.js";

function peopleRows(
  record: CalendarEventRecord,
  confirmed: CalendarEventRecord | undefined,
  own: readonly string[] | null,
  t: Text,
): EventCardRow[] {
  const rows: EventCardRow[] = [];
  const { organizer } = record;
  const hostKey = organizer ? keyOf(organizer.address) : null;
  const invitees = record.invitees.filter(({ address }) => keyOf(address) !== hostKey);
  if (organizer && !record.ownOrganizer && own && !own.some((address) => keyOf(address) === hostKey)) {
    rows.push({ label: t("edit.from"), text: displayAddressee(organizer.name, organizer.address) });
  }
  if (!invitees.length) return rows;
  rows.push({
    label: t("edit.invitees"),
    children: <EventInvitees key={record.id} guests={invitees} organizer={organizer} confirmed={confirmed} />,
  });
  return rows;
}

export function eventDetails(
  record: CalendarEventRecord,
  confirmed: CalendarEventRecord | undefined,
  own: readonly string[] | null,
  t: Text,
  locale: string,
  occurrenceStart?: CalendarEventFace["start"],
): EventCardRow[] {
  const rows = peopleRows(record, confirmed, own, t);
  const { repeat, start, alarms } = record;
  if (movePending(record)) rows.push({ label: t("actions.moveTo"), text: t("actions.moving") });
  const captions: string[] = [];
  if (repeat && !repeat.added.length && repeat.rules.length) {
    // Distinct rules keep their first-seen order; a repeated stored rule is said once.
    const said = new Set(repeat.rules.map((rule) => repeatLine(rule, start.value, t, locale, start.zone)));
    captions.push(...said);
  } else if (repeat && repeat.rules.length === 0 && repeat.added.length) {
    // With no rule the dates sentence alone tells the reader the series is listed date by date.
    captions.push(repeatLine(undefined, start.value, t, locale, start.zone));
  }
  if (captions.length) {
    rows.push({
      label: t("edit.repeatLabel"),
      children: new Intl.ListFormat(locale).format(captions),
    });
  }
  if (alarms.length) {
    // The card lists lead times only; methods stay in the stored record. Only a notice's lead knows a real hour.
    const noticers = alarms.filter((alarm) => alarm.method === "notice");
    const notice = new Set(noticers.map((alarm) => alarm.minutesBefore));
    const day = start?.kind === "date" && occurrenceStart?.kind === "date" ? occurrenceStart : undefined;
    const alert = new Intl.ListFormat(locale).format(
      [...new Set(alarms.map((alarm) => alarm.minutesBefore))].map((lead) =>
        reminderLine(lead, start?.kind === "date", locale, t, notice.has(lead) ? day : undefined),
      ),
    );
    rows.push({ label: t("edit.alert"), text: alert, wrap: true });
  }
  return rows;
}

export function readCardDetails(
  event: CalendarEventFace,
  {
    when,
    rows,
    maps,
    invited,
    canEdit,
  }: {
    when: string;
    rows: EventCardRow[];
    maps: ReturnType<typeof useMaps>;
    invited: boolean;
    canEdit: boolean;
  },
  t: Text,
): Pick<EventCardProps, "title" | "when" | "tone" | "why" | "rows" | "status" | "where" | "notes"> {
  return {
    title: event.title,
    when,
    tone: event.tone,
    rows,
    why: event.viewOnly
      ? { text: t("edit.readOnlyCalendar"), locked: true }
      : invited && !canEdit
        ? { text: t("edit.invited") }
        : undefined,
    where: event.second ? [{ text: linkedText(event.second), maps }] : undefined,
    notes: event.notes ? linkedText(event.notes) : undefined,
    status: event.conflict && !event.status?.mark ? undefined : (event.status ?? undefined),
  };
}

export function eventTimeRestriction(
  event: CalendarEventFace,
  invited: boolean,
  t: Text,
): EventCardRow | undefined {
  if (invited) return { label: t("edit.time"), children: t("edit.organizerTime") };
  if (event.repeats && event.state !== "off") {
    return {
      label: t("edit.action"),
      children: t(
        event.viewOnly
          ? "edit.repeatReadOnly"
          : event.seriesUpdatedAt
            ? "edit.repeatElsewhere"
            : "edit.repeatUnavailable",
      ),
      note: event.viewOnly
        ? t(
            event.viewOnlyReason === "permission"
              ? "edit.askAccess"
              : event.viewOnlyReason === "subscription"
                ? "edit.changeSubscription"
                : "edit.checkConnection",
          )
        : undefined,
    };
  }
}

export function renderCardFoot(
  edit: EventCardProps["edit"] | null,
  panel: ReactNode,
  blocked: boolean,
  recovery?: readonly PanelVerb[],
) {
  return edit || panel || recovery ? (
    <>
      {recovery?.map((verb) => (
        <Button
          key={verb.id}
          kind="quiet"
          size="s"
          disabled={blocked || verb.disabled}
          onPress={(e) => verb.onPress?.(e.currentTarget)}
        >
          {verb.label}
        </Button>
      ))}
      {edit && (
        <Button kind="two" icon="write" disabled={blocked} onPress={edit.onPress}>
          {edit.label}
        </Button>
      )}
      {panel}
    </>
  ) : null;
}

export function eventTags(event: CalendarEventFace, t: Text) {
  return [
    ...(event.waits ? [{ text: t("toAnswer"), hot: true }] : []),
    ...(event.letter ? [{ text: event.letter.text, hot: true }] : []),
    ...(event.said && event.state !== "off"
      ? [{ text: t(event.said.apart ? "saidOne" : "said", { answer: event.said.answer }) }]
      : []),
    ...(event.state === "off" ? [{ text: t("edit.cancelled"), hot: true }] : []),
    ...(event.state === "maybe" && !event.said ? [{ text: t("edit.maybe") }] : []),
    ...(event.conflict &&
    event.state !== "off" &&
    (!event.answerRefusal || event.answerRefusal === "answer_changed")
      ? [
          {
            text: t(event.answerRefusal === "answer_changed" ? "edit.answerReset" : "edit.changedElsewhere"),
            hot: true,
          },
        ]
      : []),
  ];
}

export function useOpenEventPlacement(
  event: CalendarEventFace,
  phone: boolean,
  invited: boolean,
  revision: number | string | undefined,
  end: () => void,
) {
  const card = useRef<HTMLDivElement>(null);
  const seat = useEventPlacement(card, !phone, revision);
  const bridge = seat?.bridge && (
    <EventBridge {...seat.bridge} tone={invited && revision === undefined ? null : event.tone} />
  );
  const focus = useCardFocus(card, event.id, revision === undefined);
  return {
    card,
    seat,
    bridge,
    finish: () => {
      end();
      focus();
    },
  };
}

function useCardFocus(card: RefObject<HTMLDivElement | null>, id: string, reading: boolean) {
  const readAgain = useRef(false);
  useLayoutEffect(() => {
    if (reading && readAgain.current) {
      readAgain.current = false;
      card.current?.querySelector("button")?.focus();
    }
  }, [card, reading]);
  useLayoutEffect(() => {
    const page = card.current?.ownerDocument;
    const row = '.oh-erow[data-stop][aria-current="true"]';
    const stood = page?.activeElement;
    const opener: Element | null | undefined =
      stood instanceof HTMLElement && stood.matches(row)
        ? stood
        : (page?.querySelector<HTMLElement>(row) ?? page?.activeElement);
    const calendar = card.current?.closest<HTMLElement>(".cal-body[tabindex]");
    card.current?.querySelector("button")?.focus();
    return () => {
      if (opener instanceof HTMLElement) {
        if (opener.isConnected) opener.focus();
        if (calendar) returnToCalendar(opener, calendar);
      }
    };
  }, [card, id]);
  return () => {
    readAgain.current = true;
  };
}
