import { useLayoutEffect, useState } from "react";
import { InvitationLetterCard, LinkedInvitation, type InvitationLetterProps, type ReaderInvitationProps } from "@ohmail/app/reader";
import { mayFetchUnasked, type DistinctCalendarEvent } from "@ohmail/client-engine";
import { useDemoMode } from "@ohmail/app-logic/engine";
import { useDoors, type AttachmentsChrome } from "@ohmail/app-logic/reader/doors";
import { correspondentName } from "@ohmail/app-logic/text/format";
import { displayAddressee } from "@ohmail/app-logic/text/idn";
import type { CalendarTime, InvitationAnswerBody, InvitationAnswerResult, MessageInvitationDTO } from "@ohmail/wire";
import { isCalendarMime, linkedOutlookEvent, owaInvitationStub, owaStubDrawn, type IcsEventPreview, type IcsTime } from "@trafficflow/core/ics";
import { useFrame } from "@ohmail/app/frame";
import { cssRect } from "@ohmail/ui/viewport";
import { api } from "../api-client";
import { formatWhen, IcsEventCards } from "./IcsEventCard";
import { InvitationNote } from "./InvitationNote";

const requestMethod = "REQUEST";
const cancelMethod = "CANCEL";

const sameAddress = (a: string | null | undefined, b: string | null) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** A name as the card shows it: the reader's own rule — invisible names and repeats of the address say nothing. */
const shownName = (name: string | null | undefined, address: string) =>
  name && correspondentName({ name, address }) ? name : null;

function matches(event: IcsEventPreview, invitation: MessageInvitationDTO) {
  const request = invitation.method === requestMethod && (event.method === requestMethod || event.method === null) && !event.cancelled;
  const cancellation = invitation.method === cancelMethod && (event.cancelled || event.method === null);
  return (request || cancellation) &&
    event.uid === invitation.uid && (event.recurrenceId ?? "") === invitation.recurrenceId &&
    (event.sequence === null || event.sequence === invitation.sequence) &&
    sameAddress(event.organizer?.email, invitation.organizer);
}

export function invitationPart(
  message: NonNullable<ReaderInvitationProps["message"]>,
  events: readonly DistinctCalendarEvent[],
) {
  const invitation = message.invitation;
  return invitation ? events.find(({ event }) => matches(event, invitation)) : undefined;
}

/** Whether the letter stands with a meeting card: a request or its cancellation. */
const activeInvitation = (invitation: MessageInvitationDTO | null | undefined) =>
  !!invitation && (invitation.method === requestMethod || invitation.method === cancelMethod);

/**
 * The file a meeting card stands for, which the letter's own list leaves out. While the letter's one calendar file is on
 * its way to the card, the card has not said that it takes it: it is left out then as well, so that it does not appear
 * for a moment and go. Only a file that is being fetched is, for that ends by itself: where nothing is fetched without a
 * press (Trash, Spam), where the read failed, and in a letter without a card or with several calendar files, it stands.
 */
export function invitationFileOf(
  message: NonNullable<ReaderInvitationProps["message"]>,
  files: Pick<AttachmentsChrome, "eventsOf" | "eventsPending" | "itemsOf">,
): string | undefined {
  if (!message.invitation) return undefined;
  const taken = invitationPart(message, files.eventsOf(message.id, { attachmentTiles: true }))?.partId;
  if (taken !== undefined || !activeInvitation(message.invitation) || files.eventsPending?.(message.id) !== true) return taken;
  if (!mayFetchUnasked(message, undefined, true)) return undefined;
  const list = files.itemsOf(message.id);
  const calendars = list.state === "ready" ? list.items.filter((item) => isCalendarMime(item.mimeType)) : [];
  return calendars.length === 1 && calendars[0]!.state === "loading" ? calendars[0]!.id : undefined;
}

const pad = (value: number, digits = 2) => String(value).padStart(digits, "0");

function storedTime(time: IcsTime): CalendarTime {
  const { year, month, day, hour, minute } = time.wall;
  const date = pad(year, 4) + pad(month) + pad(day);
  if (time.allDay) return { kind: "date", value: date };
  const value = date + "T" + pad(hour) + pad(minute) + pad(time.epochMs === null ? 0 : new Date(time.epochMs).getUTCSeconds());
  if (time.tzid) return { kind: "zoned", zone: time.tzid, value };
  return time.utc ? { kind: "instant", value: value + "Z" } : { kind: "floating", value };
}

function dayEnd(time: IcsTime): CalendarTime | null {
  if (!time.allDay || time.epochMs === null) return null;
  const next = new Date(time.epochMs + 86_400_000);
  return { kind: "date", value: next.toISOString().slice(0, 10).replaceAll("-", "") };
}

function retainedStart(invitation: MessageInvitationDTO): CalendarTime | null {
  const start = invitation.start;
  if (start && /^\d{8}$/.test(start)) return { kind: "date", value: start };
  if (invitation.startsAt)
    return { kind: "instant", value: invitation.startsAt.slice(0, 19).replace(/[-:]/g, "") + "Z" };
  return start && /^\d{8}T\d{6}$/.test(start) ? { kind: "floating", value: start } : null;
}

function detailsOf(
  message: InvitationLetterProps["message"],
  invitation: MessageInvitationDTO,
  event: IcsEventPreview | undefined,
) {
  return {
    title: event?.summary || message.subject,
    when: event ? formatWhen(event.start, event.end) : null,
    place: event?.location ?? null,
    from:
      (event?.organizer && shownName(event.organizer.name, event.organizer.email ?? "")) ||
      (sameAddress(message.from.address, invitation.organizer) &&
        shownName(message.from.name, message.from.address)) ||
      (invitation.organizer ? displayAddressee(null, invitation.organizer) : null),
    start: event ? storedTime(event.start) : retainedStart(invitation),
    end: event ? (event.end ? storedTime(event.end) : dayEnd(event.start)) : null,
    repeat: event?.rule ?? null,
    copyable: !!event && !event.extraDates,
    listed: event?.extraDates === true,
  };
}

/**
 * How a host sends Yes, Maybe or No: the press's body under the press's key, for the frame's account (`scope`). It
 * resolves with the server's outcome and rejects when there is none to read.
 */
export type InvitationReply = (
  messageId: string, body: InvitationAnswerBody, key: string, scope: string | null,
) => Promise<InvitationAnswerResult>;

/** The web's: its own client, which keeps a press built for one account from leaving on another's session. */
const replyOverApi: InvitationReply = (messageId, body, key, scope) =>
  api<InvitationAnswerResult>(`/messages/${encodeURIComponent(messageId)}/invitation/answer`, {
    method: "POST", body, headers: { "Idempotency-Key": key }, expectedOwner: scope,
  });

/** The reader's invitation over a host's way of sending the answer. Made once per host, at module scope. */
export function readerInvitationVia(send: InvitationReply) {
  /** The Reader's file strip already holds this letter's list on the same scoped door. */
  return function ReaderInvitation({ messageId, message, invitationWithoutEvent, text, html, full, topSlot }: ReaderInvitationProps) {
    const { files } = useDoors();
    const demo = useDemoMode();
    const { host } = useFrame();
    const events = files?.eventsOf(messageId) ?? [];
    const invitation = message?.invitation;
    const active = activeInvitation(invitation);
    const action = message && invitationPart(message, events);
    const linked = message && !invitation && !events.length && full && text && owaInvitationStub(text) && (!html || owaStubDrawn(text, html));
    const compactTarget = useCompactTarget(topSlot, full && (active || !!linked || events.length > 0));
    const note = <InvitationNote message={{ invitationWithoutEvent }} text={text} html={html} full={full} className="rd-invitation-note" />;
    const reply = (body: InvitationAnswerBody, key: string) => send(messageId, body, key, host.session.scope);
    return (
      <>
        {/* A letter whose event is known (from its calendar part, or looked up for an Outlook Web App link) shows its card instead. */}
        {linked && message ? <LinkedInvitation message={message} compactTarget={compactTarget} reply={reply}
          match={(records) => linkedOutlookEvent(text, message, records)} fallback={note} /> : !active && note}
        {message && invitation && active && <InvitationLetterCard key={messageId}
          message={message} invitation={invitation} {...detailsOf(message, invitation, action?.event)}
          compactTarget={compactTarget} filePending={files?.eventsPending?.(messageId) === true}
          detailsFrom={action ? undefined : (events) => {
            const event = invitationPart(message, events)?.event;
            return event ? detailsOf(message, invitation, event) : null;
          }}
          reply={reply}
        />}
        <IcsEventCards reader={{ compactTarget: active ? null : compactTarget, demo }} events={action ? events.filter((row) => row !== action) : events} />
      </>
    );
  };
}

/** The web's reader invitation, answered over its own client. */
export const ReaderInvitation = readerInvitationVia(replyOverApi);

/** Compare the full card at the foot with one reading viewport, as if this letter were opened at its head. */
function useCompactTarget(slot: ReaderInvitationProps["topSlot"], eligible: boolean) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const top = slot?.current;
    const article = top?.closest("article");
    const cards = article?.querySelector<HTMLElement>(".rd-invitation");
    const pane = article?.closest<HTMLElement>("[data-reading-scroll]");
    if (!eligible || !top || !cards || !article || !pane) {
      setTarget(null);
      return;
    }
    const foot = pane.closest(".oh-sheet")?.querySelector(".oh-sheet-foot");
    const measure = () => {
      const card = cards.querySelector(".oh-invcard, .ics-card");
      if (!card) { setTarget(null); return; }
      const viewport = cssRect(pane);
      const footTop = foot ? cssRect(foot).top : undefined;
      const bottom = footTop && footTop > viewport.top ? Math.min(viewport.bottom, footTop) : viewport.bottom;
      // Discount our own height so shrinking the letter can remove the strip again.
      const extent = cssRect(card).bottom - cssRect(article).top - top.offsetHeight;
      setTarget(bottom > viewport.top && extent > bottom - viewport.top ? top : null);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    for (const node of [article, cards, pane, foot]) if (node) observer.observe(node);
    return () => observer.disconnect();
  }, [slot, eligible]);
  return eligible ? target : null;
}
