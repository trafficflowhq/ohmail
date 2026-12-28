/** What the letter's card says beyond its own invitation: that a later letter changed or cancelled it, and that it repeats. */
import { useMemo, useState } from "react";
import { invitationStandingOf, type InvitationStanding } from "@ohmail/app-logic/calendar/invitations";
import { usePresentedMirror } from "@ohmail/app-logic/reading";
import type { CalendarEventRecord, CalendarTime, EngineMessage } from "@ohmail/wire";
import { repeatLine } from "../calendar/EventActionQuestion.js";
import { useLetterWay } from "../calendar/use-event-letters.js";
import { useLocale, useText } from "../text/index.js";
import type { InvitationLetterProps } from "./InvitationLetterCard.js";

type PresentedMirror = NonNullable<ReturnType<typeof usePresentedMirror>>;
/**
 * One mailbox, read once per version of it: a conversation of six revisions would otherwise read the whole mailbox
 * six times over. Only the invitation letters stay, in the mirror's own order; the mailbox itself is not kept.
 */
const bundles = new WeakMap<PresentedMirror, { stamp: number; letters: EngineMessage[] }>();

function invitationLetters(mirror: PresentedMirror, stamp: number): EngineMessage[] {
  const held = bundles.get(mirror);
  if (held?.stamp === stamp) return held.letters;
  const letters = mirror.list<EngineMessage>("message").filter((letter) => !!letter.invitation);
  bundles.set(mirror, { stamp, letters });
  return letters;
}

/** The repeat in words: a person who says Yes to a series knows it before the answer. */
function repeatWords(
  { repeat, copyable, listed }: InvitationLetterProps,
  start: CalendarTime | null | undefined,
  text: ReturnType<typeof useText>,
  reader: ReturnType<typeof useText>,
  locale: string,
): string | null {
  if (repeat && start) {
    const rule = repeatLine(repeat, start.value, text, locale, start.zone);
    return listed && !copyable ? reader("repeatExceptions", { rule }) : rule;
  }
  return listed && !copyable ? text("actions.repeat.dates") : null;
}

/** Whether a later letter of the organizer cancelled or changed this invitation: from the letters here, or the server's word. */
export function useStanding(
  props: InvitationLetterProps,
  record: CalendarEventRecord | undefined,
  start: CalendarTime | null | undefined,
) {
  const { message, invitation } = props;
  const text = useText("calendar");
  const reader = useText("readerInvitation");
  const locale = useLocale();
  const mirror = usePresentedMirror();
  const stamp = mirror?.stampOf("message");
  const openLetter = useLetterWay();
  const [told, learn] = useState<InvitationStanding | null>(null);
  const letters = useMemo(
    () => (mirror && stamp !== undefined ? invitationLetters(mirror, stamp) : []),
    [mirror, stamp],
  );
  // A linked Outlook card supplies the meeting apart from its plain letter, so compare with what the card shows.
  const here = useMemo(
    () => invitationStandingOf({ ...message, invitation }, letters),
    [message, invitation, letters],
  );
  const standing = here.cancelled || here.replacedBy ? here : (told ?? here);
  const cancelled = invitation.method === "CANCEL" || record?.status === "cancelled" || standing.cancelled;
  return {
    cancelled,
    cancelledBy: standing.cancelledBy,
    replacedBy: cancelled ? null : standing.replacedBy,
    newer: standing.replacedBy ? openLetter(standing.replacedBy) : undefined,
    repeats: repeatWords(props, start, text, reader, locale),
    learn,
  };
}
