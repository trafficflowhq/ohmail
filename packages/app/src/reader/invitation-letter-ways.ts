/** The card's two ways out of the letter: to the event in the calendar, or to connecting one where there is none. */
import type { InvitationAnswer } from "@ohmail/wire";
import { useCalendarInvitation, useFrame } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import type { LetterCardProps } from "./InvitationLetterCard.js";
import { withLetterAnswer, type LetterView } from "./invitation-letter-view.js";

export function useLetterWays(
  props: LetterCardProps,
  view: LetterView,
  said: { answer: InvitationAnswer | null; confirmed: InvitationAnswer | null; ofProvider: boolean },
) {
  const { invitation, port } = props;
  const { target, face, placed } = view;
  const { commands } = useFrame();
  const pending = useCalendarInvitation();
  const standing = !view.cancelled && view.replacedBy === null;

  /** The invitation as the calendar and its setup show it, and the id it goes by there. */
  const carry = (shown: NonNullable<typeof face>): string => {
    pending.current = {
      ...withLetterAnswer(shown, said.answer),
      invitation: {
        ...props,
        invitation: { ...invitation, answer: said.confirmed ?? invitation.answer },
        chosenCalendarId: target?.id,
      },
    };
    return shown.id;
  };

  /* With no calendar to keep it in, the answer still goes by mail; connecting one is offered beside it, and leads back
     to the invitation's day. */
  const connect =
    !target && !view.alreadyOnCalendar && !said.ofProvider && port !== NONE
      ? () =>
          commands.go({
            place: "calsettings",
            sub: "calaccounts",
            words: face && standing ? { invitation: carry(face) } : {},
          })
      : undefined;
  const open =
    face && !view.hidden && (placed || (target && standing))
      ? () => {
          if (!placed && target) view.choose(target.id);
          const id = placed ? placed.id : carry(face);
          commands.go({ place: "day", sub: face.ref.day, open: id, words: { invitation: id } });
        }
      : undefined;
  return { open, connect };
}
