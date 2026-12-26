import type { ReactNode } from "react";
import type { CalendarEventRecord } from "@ohmail/app-logic/calendar";
import { useMailboxFacts } from "@ohmail/app-logic/mail-state";
import { senderCheckFact } from "@ohmail/app-logic/screener";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import { useSources } from "../calendar/where.js";
import { useFrame } from "../frame/commands.js";
import { InvitationLetterCard, type InvitationLetterProps } from "./InvitationLetterCard.js";

export function LinkedInvitation({
  message,
  match,
  fallback,
  compactTarget,
  reply,
}: Pick<InvitationLetterProps, "message" | "compactTarget" | "reply"> & {
  match: (records: CalendarEventRecord[]) => CalendarEventRecord | null;
  fallback: ReactNode;
}) {
  const { host } = useFrame();
  const port = host.wires.calendar;
  const sources = useSources(port);
  const mailbox = useMailboxFacts()?.find((m) => m.id === message.mailboxId);
  const address = mailbox?.address?.trim().toLowerCase();
  if (!address || mailbox?.addressIsOwn === false || senderCheckFact(message)?.reason === "failed")
    return fallback;
  const calendars = new Set(
    sources.calendars
      .filter((calendar) => {
        const connection = sources.connections.get(calendar.connectionId);
        return (
          calendar.shown &&
          calendar.access === "owner" &&
          connection?.provider === "microsoft" &&
          connection.status !== "removing" &&
          (!connection.grantMailboxId || connection.grantMailboxId === message.mailboxId)
        );
      })
      .map(({ id }) => id),
  );
  const record = match(
    sources.events
      .map(({ record }) => record)
      .filter(
        (r) =>
          calendars.has(r.calendarId) &&
          !r.cut &&
          !r.heldBack &&
          !r.ownOrganizer &&
          !!r.myAnswer &&
          !r.recurrenceId &&
          !r.hiddenOccurrences?.includes("") &&
          !r.removedOccurrences?.includes("") &&
          (!r.hideAttendee || r.hideAttendee === address) &&
          r.invitees.some((person) => person.address.trim().toLowerCase() === address),
      ),
  );
  if (!record?.organizer) return fallback;
  return (
    <InvitationLetterCard
      message={message}
      linkedRecord={record}
      reply={reply}
      compactTarget={compactTarget}
      title={record.title}
      when={null}
      place={record.place}
      from={displayAddressee(record.organizer.name, record.organizer.address)}
      start={record.start}
      end={record.end}
      repeat={record.repeat?.rules[0] ?? null}
      copyable={false}
      invitation={{
        method: record.status === "cancelled" ? "CANCEL" : "REQUEST",
        uid: record.uid,
        recurrenceId: record.recurrenceId,
        sequence: record.sequence,
        organizer: record.organizer.address,
        invitedAddress: address,
        start: record.start.value,
        startsAt: record.startsAt,
        answer: null,
        answeredAt: null,
      }}
    />
  );
}
