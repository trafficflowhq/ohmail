/**
 * THE REPLY'S HEAD AND ITS NOTES: who it goes to (folded into names until they are changed), its subject, and the
 * lines over its foot. Every person and word lives in the composition (`Writing.reply`).
 */
import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { SendStatus, type RecipientsProps } from "@ohmail/ui/mail";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { useText, type Text } from "../../text/index.js";
import { useWriting, useWriteBeside } from "../above.js";
import { FilesNote, MissingFilesNote } from "../files/Files.js";
import { ForwardRefusal } from "../files/Forwarded.js";
import type { WritePerson, WriteReply, Writing } from "../ports.js";
import { fieldIn } from "./field.js";
import { People } from "./People.js";

export const named = (p: WritePerson): string => {
  const address = displayAddress(p.address);
  if (p.name === null) return address;
  return p.elsewhere ? `${p.name} (${address})` : p.name;
};

/**
 * Who the reply goes to: folded into names until they are changed, then the three lines; its subject. Opening the
 * folded people puts the keys in the To line, where the person asked to change them (the old tests' ruling Q9: KEEP);
 * the press's own button leaves with the fold, so nothing else would hold them.
 */
export function ReplyPeople({
  reply,
  from,
  locked,
  sheet,
  tools,
  onSubjectEscape,
}: {
  readonly reply: WriteReply;
  readonly from: RecipientsProps["from"];
  readonly locked: boolean;
  /** Escape in the subject hands the keys back to the reply's text. */
  readonly onSubjectEscape: () => void;
  /** The reply's own sheet: where the To line is looked for once the people are opened. */
  readonly sheet: RefObject<HTMLElement | null>;
  /** The dock's own controls, at the end of the head's first line. */
  readonly tools: ReactNode;
}) {
  const t = useText("write");
  const w = useWriting();
  const audience = reply.audience;
  const [unfolded, setUnfolded] = useState(false);
  const toWord = t("to");
  /* Once the lines stand (the composition holds the opened envelope), not before. */
  const opened = w.replyEnvelope !== null;
  useEffect(() => {
    if (!unfolded || !opened) return;
    setUnfolded(false);
    fieldIn(sheet.current, toWord)?.focus({ preventScroll: true });
  }, [unfolded, opened, sheet, toWord]);
  /* Folded, who it goes from stands behind Change recipients with the rest: said only where it is not the letter's
     own mailbox, which the person must see before the press. */
  const folded = audience !== "forward" && w.replyEnvelope === null;
  return (
    <People
      reply
      allOpen
      from={folded && !reply.from.substituted ? undefined : from}
      tools={tools}
      rows={w.replyEnvelope ?? reply.seed}
      invalid={reply.invalid}
      whole={audience === "forward" ? undefined : elsewhereOf([...audience.to, ...audience.cc])}
      locked={locked}
      onRows={(rows) => w.setReplyEnvelope(rows)}
      {...(folded
        ? {
            folded: {
              label: t("reply.to"),
              asked: audience.to
                .filter((p) => p.elsewhere)
                .map((p) => ({ name: p.name, address: displayAddress(p.address) })),
              askedMore: (count: number) => t("reply.more", { count }),
              askedShown: (count: number) => t("reply.moreShown", { count }),
              names: foldedNames(
                audience.to.filter((p) => !p.elsewhere),
                audience.cc,
                t,
              ),
              change: {
                label: t("reply.change"),
                onPress: () => {
                  w.setReplyEnvelope(reply.seed);
                  setUnfolded(true);
                },
              },
            },
          }
        : {})}
      {...(folded
        ? {}
        : reply.subject.editable
          ? { subject: { value: reply.subject.value, onChange: w.onReplySubject, onEscape: onSubjectEscape } }
          : audience === "forward"
            ? { subject: { value: reply.subject.value } }
            : {})}
    />
  );
}

const elsewhereOf = (people: readonly WritePerson[]): ReadonlySet<string> =>
  new Set(people.filter((p) => p.elsewhere).map((p) => p.address.toLowerCase()));

/** The people beside those told by their address: the To line's, then the copies. */
function foldedNames(to: readonly WritePerson[], cc: readonly WritePerson[], t: Text): string {
  if (cc.length === 0) return to.length > 0 ? t("reply.names", { to: names(to) }) : "";
  return to.length > 0 ? t("reply.namesCc", { to: names(to), cc: names(cc) }) : `${t("cc")} ${names(cc)}`;
}

/**
 * The lines over the foot: why Send rests, the drafter's sentence, and the files' notes. Undefined: none stands, and
 * no row is drawn for them.
 */
export function replyNote(
  reply: WriteReply,
  going: boolean,
  said: {
    readonly planned?: Writing["plannedReply"];
    readonly tooLong: string | null;
    readonly notice: string | null;
    readonly refusal: string | null;
    readonly files: string | null;
  },
): ReactNode {
  const noted = [said.tooLong, said.notice, said.refusal, said.files].some((line) => line !== null);
  if (!said.planned && !noted && !reply.saveRefused && !reply.missingFiles && !reply.insteadOfAsked)
    return undefined;
  return (
    <ReplyNote
      {...said}
      saveRefused={reply.saveRefused === true}
      insteadOfAsked={reply.insteadOfAsked}
      missingFiles={going ? undefined : reply.missingFiles}
    />
  );
}

function ReplyNote(props: {
  readonly planned?: Writing["plannedReply"];
  readonly tooLong: string | null;
  readonly saveRefused: boolean;
  readonly notice: string | null;
  readonly refusal: string | null;
  readonly files: string | null;
  readonly missingFiles?: WriteReply["missingFiles"];
  readonly insteadOfAsked?: WritePerson;
}) {
  const compose = useText("compose");
  const { planned } = props;
  const { later } = useWriteBeside();
  const { editScheduled } = useWriting();
  const drafts = useText("drafts");
  const t = useText("write");
  return (
    <>
      {planned?.sendAt ? (
        <SendStatus
          place="foot"
          sign="clock"
          acts={[{ label: drafts("scheduledEdit"), onPress: () => editScheduled(planned) }]}
        >
          {t("reply.planned", { when: later.label(planned.sendAt) })}
        </SendStatus>
      ) : null}
      {props.insteadOfAsked ? (
        <SendStatus place="start" sign="user">
          {t("reply.insteadOfAsked", { name: named(props.insteadOfAsked) })}
        </SendStatus>
      ) : null}
      {props.tooLong !== null ? <SendStatus place="start">{props.tooLong}</SendStatus> : null}
      {props.saveRefused ? <SendStatus place="start">{compose("draftNotSaved")}</SendStatus> : null}
      {props.notice !== null ? (
        <SendStatus place="end" sign="spark">
          {props.notice}
        </SendStatus>
      ) : null}
      {props.refusal !== null ? <ForwardRefusal sentence={props.refusal} /> : null}
      {props.files !== null ? <FilesNote sentence={props.files} /> : null}
      {props.missingFiles ? <MissingFilesNote {...props.missingFiles} /> : null}
    </>
  );
}

export function names(people: readonly WritePerson[]): string {
  return people.map(named).join(", ");
}
