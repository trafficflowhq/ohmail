/**
 * ONE HELD LETTER, the Screener's own composition: the kit's message sheet around the body the shell hands the reader.
 * A held letter is shown, never read: nothing marks it read, it has no letter menu, and its pictures stay blocked
 * (`reading` and `presented` are false: no automatic load, no embedded picture asked) until the person presses the
 * body's own Show pictures. A body that failed offers Retry, the one way past a server that refused. A letter in
 * Waiting shows its invitation above the body.
 */
import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { useEffect, useState } from "react";
import { useDemoMode } from "@ohmail/app-logic/engine";
import { useLiveBody, usePresentedMirror } from "@ohmail/app-logic/reading";
import {
  emptiedForSpace,
  isProtected,
  letterPictures,
  useJunkRefill,
  useLetterBody,
  useStoreLetterBody,
} from "@ohmail/app-logic/reader";
import { HELD_BODY_STALL_MS } from "@ohmail/app-logic/screener";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { RefusalLine } from "@ohmail/ui/base";
import { BlockedImages, LetterHistory, LetterViews, Message, MessageHead } from "@ohmail/ui/mail";
import { useFrame } from "../../frame/commands.js";
import { useSignal } from "../../frame/feeds.js";
import { NONE } from "../../host/index.js";
import { DamageNote } from "../../reader/DamageNote.js";
import { SealedNote } from "../../reader/SealedNote.js";
import { TextState } from "../../reader/Letter.js";
import { LetterFiles } from "../../reader/files/Files.js";
import type { LetterControl, LetterNotice } from "../../reader/index.js";
import { useText } from "../../text/index.js";
import { useHeldLetters, useScreenerBeside, type ScreenerSegment } from "../contract.js";
import type { HeldParts } from "../ports.js";
import { HeldInvitation } from "./HeldInvitation.js";
import { HeldUnsubscribe } from "./HeldUnsubscribe.js";

/** The held letter's body as its invitation note reads it: the text, the markup it is drawn from, whether it is whole. */
const invitationBody = (body: { text: string; html: string | null; state: string }) => ({
  text: body.text,
  html: body.html,
  full: body.state === "full",
});
export interface HeldLetterOf {
  readonly id: string;
  readonly subject: string;
  readonly time: string;
  readonly snippet?: string;
  /** Only the fictional demo letters carry their text on the sender row. */
  readonly body?: string;
}

/** Derived held rows are snapshots. Only the demo's full fixture text is read directly. */
const toMessage = (demo: boolean, letter: HeldLetterOf): EngineMessage =>
  ({ id: letter.id, snippet: letter.snippet ?? "", body: demo ? letter.body : undefined }) as EngineMessage;

/** The element id of a held letter's sheet: the kit's jump to a message, which the column's anchor takes. */
export const heldMark = (id: string): string => `sc-held-${id}`;

/** The body's folded reply behind the handle the reader gives it: nothing while the body is kept out. */
function historyFold(controls: readonly LetterControl[], kept: boolean) {
  const history = controls.find((c) => c.id === "history");
  return history && !kept ? (
    <LetterHistory label={history.label} open={history.expanded} onPress={history.onPress} />
  ) : undefined;
}

/** The letter's picture seams, all closed: a held letter is shown, never read, until the body's own press. */
const heldSeams = (letter: HeldLetterOf, checked: unknown, letters: HeldParts) =>
  letterPictures(
    { id: letter.id, senderCheck: checked },
    false,
    letters.pictures,
    letters.files,
    false,
    false,
  );

interface HeldLetterProps {
  letter: HeldLetterOf;
  position?: { at: number; total: number };
  showBody?: boolean;
  stored?: { mailboxId?: string };
  from: EmailAddress;
  /** What ohmail measured about the sender: a claim keeps every picture back. */
  checked: unknown;
  segment: ScreenerSegment;
  /** False where an invitation is never offered: a letter that failed its sender check. */
  invites: boolean;
  onPerson: (anchor: HTMLElement) => void;
  onRetry: (id: string) => void;
  onUnsubscribed?: () => void;
}

export function HeldLetter(props: HeldLetterProps) {
  const letters = useHeldLetters();
  if (props.showBody === false) {
    const { letter, from, onPerson, position } = props;
    return (
      <Message
        id={position ? heldMark(letter.id) : undefined}
        position={position}
        head={<HeldHead letter={letter} from={from} onPerson={onPerson} />}
        subject={letter.subject}
      >
        {null}
      </Message>
    );
  }
  return <HeldLetterContent {...props} letters={letters} />;
}

function HeldHead({
  letter,
  from,
  onPerson,
  note,
}: Pick<HeldLetterProps, "letter" | "from" | "onPerson"> & { note?: React.ReactNode }) {
  const address = displayAddress(from.address);
  return (
    <MessageHead
      staticMetadata
      sender={{ name: from.name?.trim() || address, address, onPress: onPerson }}
      note={note}
      stamp={{ when: letter.time, full: false, title: letter.time }}
    />
  );
}

function HeldLetterContent({
  letter,
  from,
  position,
  checked,
  stored,
  segment,
  invites,
  onPerson,
  onRetry,
  onUnsubscribed,
  letters,
}: HeldLetterProps & { letters: HeldParts | typeof NONE }) {
  const t = useText("screener");
  const bodyWords = useText("body");
  const { host } = useFrame();
  const scheme = useSignal(host.device.appearance).scheme;
  const { message, source, body, live, refillExpired, status } = useHeldContent(letter, stored, onRetry);
  const { invitation } = useScreenerBeside();
  const readerInvitation = letters === NONE ? undefined : letters.invitation;
  const Invitation = invites && segment === "waiting" ? (readerInvitation ?? NONE) : NONE;
  const [notice, setNotice] = useState<LetterNotice | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [controls, setControls] = useState<readonly LetterControl[]>([]);
  const views = controls.filter((c) => c.id !== "history");
  let text;
  if (letters === NONE) text = <p className="oh-text">{body.text}</p>;
  else {
    const Body = letters.body;
    text = (
      <Body
        {...heldSeams(letter, checked, letters)}
        messageId={letter.id}
        text={body.text}
        html={body.html}
        subject={letter.subject}
        scheme={scheme}
        owner={host.session.scope}
        onNotice={setNotice}
        onControls={setControls}
      />
    );
  }
  const blockedImages = notice ? (
    <BlockedImages
      describe
      caption={notice.caption}
      sentence={notice.text}
      pictures={views.find((control) => control.id === "pictures")}
      open={noticeOpen}
      onOpen={() => setNoticeOpen(true)}
      onClose={() => setNoticeOpen(false)}
    />
  ) : undefined;
  return (
    <Message
      id={heldMark(letter.id)}
      position={position}
      head={<HeldHead letter={letter} from={from} onPerson={onPerson} note={blockedImages} />}
      subject={letter.subject}
      lead={
        <>
          {views.length > 0 ? <LetterViews label={t("place.views")} views={views} /> : null}
          {Invitation !== NONE ? (
            <Invitation
              messageId={letter.id}
              invitationWithoutEvent={message?.invitationWithoutEvent === true}
              {...invitationBody(body)}
            />
          ) : invites && invitation !== NONE ? (
            <HeldInvitation messageId={letter.id} segment={segment} />
          ) : null}
        </>
      }
      after={historyFold(controls, body.state === "withheld")}
      files={
        letters !== NONE && message && !isProtected(message) ? (
          <LetterFiles messageId={letter.id} parts={letters} />
        ) : null
      }
    >
      {status.failed ? (
        <RefusalLine way={{ label: t("retry"), onPress: status.retry }}>{t("place.bodyFailed")}</RefusalLine>
      ) : null}
      {status.waiting && !status.failed ? (
        <p className="oh-text" role="status">
          {bodyWords("loading")}
        </p>
      ) : null}
      {body.state === "withheld" && body.withheld === "too_large" ? (
        <RefusalLine>{bodyWords("withheldTooLarge")}</RefusalLine>
      ) : null}
      {message && source.state === "withheld" && source.withheld !== "too_large" ? (
        <TextState message={message} body={source} live={live} refillExpired={refillExpired} />
      ) : null}
      {source.state === "full" && source.damaged === true ? <DamageNote /> : null}
      {source.state === "full" && !source.damaged && letters !== NONE ? (
        <SealedNote messageId={letter.id} body={source} files={letters.files} />
      ) : null}
      {body.state === "withheld" ? null : <div data-read-body="">{text}</div>}
      {/* A kept-out sender's letter, once its text (and so its headers' posture) has arrived. */}
      {segment !== "waiting" && body.state === "full" ? (
        <HeldUnsubscribe
          messageId={letter.id}
          state={body.unsubscribe}
          url={body.unsubscribeUrl}
          onSent={onUnsubscribed}
        />
      ) : null}
    </Message>
  );
}

function useHeldContent(
  letter: HeldLetterOf,
  stored: HeldLetterProps["stored"],
  onRetry: HeldLetterProps["onRetry"],
) {
  const { host } = useFrame();
  const asMessage = toMessage.bind(null, useDemoMode());
  const mirrored = useLetterBody(asMessage(letter));
  const presented = usePresentedMirror();
  const local = presented?.get<EngineMessage>("message", letter.id);
  // The queue can name a letter outside the local window. Keep its body only while it is open.
  const remote =
    stored && !local
      ? { ...asMessage(letter), mailboxId: stored.mailboxId ?? "", folder: "ohmail/Screener" as const }
      : null;
  const fetched = useStoreLetterBody(remote);
  const message = local ?? remote;
  const source = fetched?.body ?? mirrored;
  const refillExpired = useJunkRefill(message ?? asMessage(letter), source);
  const wire = host.wires.liveBody;
  const live = useLiveBody(letter.id, emptiedForSpace(source) && wire !== NONE ? wire : undefined);
  const body =
    "kind" in live.live && live.live.kind === "loaded"
      ? { ...source, state: "full" as const, text: live.live.text, html: live.live.html }
      : source;
  const status = useHeldBodyStall(letter.id, body.state, fetched?.retry ?? onRetry);
  return { message, source, body, live, refillExpired, status };
}

function useHeldBodyStall(
  id: string,
  state: ReturnType<typeof useLetterBody>["state"],
  onRetry: HeldLetterProps["onRetry"],
) {
  const [attempt, setAttempt] = useState(0);
  const [stalled, setStalled] = useState(false);
  const waiting = state === "loading";
  useEffect(() => {
    setStalled(false);
    if (!waiting) return;
    const timer = setTimeout(() => setStalled(true), HELD_BODY_STALL_MS);
    return () => clearTimeout(timer);
  }, [id, waiting, attempt]);
  const failed = state === "failed" || (waiting && stalled);
  const retry = () => {
    setAttempt((n) => n + 1);
    onRetry(id);
  };
  return { waiting, failed, retry };
}
