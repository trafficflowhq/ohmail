/**
 * ONE LETTER OF THE COLUMN: the kit's message sheet around the body the shell hands in. The wrapper carries the read
 * rule's facts; the text stands in its own block; the body's own controls stand in the head and above the text.
 */
import type { EngineMessage, MessageBody } from "@ohmail/wire";
import { startTransition, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LetterHistory, LetterViews, Message, MessageHead, TextNotKept } from "@ohmail/ui/mail";
import {
  emptiedForSpace,
  letterPictures,
  letterReady,
  letterStampInstant,
  readIsItsRelease,
  useJunkRefill,
  useLetterBody,
  withheldKeyOf,
} from "@ohmail/app-logic/reader";
import { useLiveBody } from "@ohmail/app-logic/reading";
import { hasVisibleName } from "@ohmail/app-logic/text/idn";
import { endOpen, markLetterShell } from "@ohmail/app-logic/session/ui-vitals";
import { useFrame } from "../frame/commands.js";
import { useSignal } from "../frame/feeds.js";
import { useMailboxStatus } from "../frame/room.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { CopyCode } from "./CopyCode.js";
import { BodyLoadStatus } from "./BodyLoadStatus.js";
import { DamageNote } from "./DamageNote.js";
import { LetterFiles } from "./files/Files.js";
import { useFilesAhead } from "./files/use-files-ahead.js";
import { inlineArtBody } from "./InlineArtBody.js";
import { useLetterHeadPresentation, type LetterHeadProps } from "./LetterHead.js";
import { useParts } from "./parts.js";
import type { LetterControl, LetterNotice, LetterViewProps, PendingSend } from "./ports.js";

/** A load the mail server refused: its own sentence. */
const REFUSED = {
  gone: "liveGone",
  too_large: "liveTooLarge",
  busy: "liveBusy",
  unreachable: "liveUnreachable",
  failed: "liveFailed",
} as const;

/** The words of each reason the text is kept elsewhere: a short title, its sentence, its fine line (`body.kept.*`). */
const KEPT = {
  withheld: "emptied",
  withheldJunk: "junk",
  withheldExpunged: "expunged",
  withheldTooLarge: "tooLarge",
} as const;

/** The sheet's heading: the letter's own subject when it draws words, else the column's caption. */
const sheetHeading = (own: string, caption: string | undefined, wanted: boolean): string | undefined =>
  (wanted && hasVisibleName(own) ? own : undefined) ??
  (caption && hasVisibleName(caption) ? caption : undefined);
export function Letter(props: LetterViewProps) {
  const {
    message,
    pendingSend,
    detailsState,
    onBodyLayout,
    retryBody,
    showSubject,
    compactSubject,
    clip,
    streamCard,
    markUnread,
    subject,
    opened,
    current = opened,
    previewSelection,
    unread,
    look,
    reading,
    presented,
    narrow,
    onPerson,
    card,
  } = props;
  const [t, messageText] = [useText("reader"), useText("message")];
  const content = useLetterContent(props, t);
  const { parts, body, views, history, invitation, Body, loaded, loadedRemote, copy } = content;
  const text = inlineArtBody(content.renderedText, message.art) ?? (
    <Body
      {...letterPictures(message, loadedRemote, parts.pictures, parts.files, reading, presented, current)}
      onBodyLayout={onBodyLayout}
      messageId={message.id}
      text={content.renderedText}
      html={loaded ? loaded.html : body.html}
      subject={message.subject}
      scheme={content.scheme}
      owner={pendingSend ? null : content.owner}
      onNotice={content.setNotice}
      onControls={content.setControls}
    />
  );
  const textState = !pendingSend && (
    <TextState
      message={message}
      body={body}
      live={content.live}
      retry={retryBody}
      refillExpired={content.refillExpired}
    />
  );
  useFilesAhead(parts, message.id, reading && presented && current && !pendingSend);
  const files =
    !pendingSend || parts.files !== NONE ? (
      <LetterFiles
        messageId={message.id}
        selection={previewSelection}
        parts={parts}
        omit={parts.invitationFile?.(message)}
      />
    ) : undefined;
  return (
    <div
      className={pendingSend ? "rd-letter write-out" : "rd-letter"}
      ref={pendingSend?.card}
      data-outgoing={pendingSend?.phase}
      data-lane={pendingSend?.lane}
      data-conv-id={pendingSend ? undefined : message.id}
      aria-current={current ? "true" : undefined}
      data-unseen={message.unread ? "" : undefined}
      data-body-ready={letterReady(message, body) ? "" : undefined}
    >
      {sendAnnouncement(pendingSend)}
      {unread ? <span className="oh-vh">{messageText("rowUnread")}</span> : null}
      <Message
        readerCard
        clip={clip}
        compactSubject={compactSubject}
        subject={sheetHeading(message.subject, subject, Boolean(clip || showSubject))}
        printSubject={
          current && !clip && !pendingSend && hasVisibleName(message.subject) ? message.subject : undefined
        }
        amount={clip || streamCard ? message.amount : undefined}
        head={
          <LetterHead
            message={message}
            detailsState={detailsState}
            pending={!!pendingSend}
            sendPhase={pendingSend?.phase}
            sendControls={pendingSend?.controls}
            unread={look === "dot" && unread}
            notice={content.notice}
            pictures={views.find((control) => control.id === "pictures")}
            copy={copy}
            codeAction={content.codeAction}
            narrow={narrow ?? false}
            streamCard={streamCard ?? (clip ? "open" : undefined)}
            markUnread={markUnread}
            onPerson={onPerson}
            card={card ?? null}
          />
        }
        unread={content.tinted}
        lead={views.length ? <LetterViews label={t("views")} views={views} /> : undefined}
        after={letterAfter(invitation, history, pendingSend)}
        files={files}
      >
        {invitation && <div className="rd-invitation-compact-slot" ref={content.invitationSlot} />}
        <div data-read-body="" {...outgoingText(pendingSend)}>
          {content.textFirst ? null : textState}
          {content.textDrawn ? text : null}
          {content.textFirst ? textState : null}
        </div>
      </Message>
    </div>
  );
}

/**
 * THE HEAD FIRST, THE TEXT AFTER: a letter comes up with its sender, subject, date and marks in the commit that opens
 * it, and its text (the sanitising, the frame, the layout of a long page) is drawn after that commit, as a transition
 * a newer key or press interrupts. A deferred value would not do: a letter drawn in the column's own deferred pass
 * takes its final value at once.
 */
function useTextAfterHead(id: string): boolean {
  const [drawn, setDrawn] = useState<string | null>(null);
  useEffect(() => {
    if (drawn !== id) startTransition(() => setDrawn(id));
  }, [drawn, id]);
  return drawn === id;
}

function outgoingText(pending?: PendingSend) {
  return pending ? { "data-outgoing-text": "", role: "group", "aria-label": pending.bodyLabel } : undefined;
}

function sendAnnouncement(pending?: PendingSend) {
  if (!pending) return undefined;
  return (
    <span role="status" className="oh-vh">
      {pending.announcement}
    </span>
  );
}

function letterAfter(
  invitation: ReturnType<typeof useLetterContent>["invitation"],
  history: LetterControl | undefined,
  pending?: PendingSend,
) {
  if (!invitation && !history && !pending?.history && !pending?.status) return undefined;
  return (
    <>
      {invitation && <div className="rd-invitation">{invitation}</div>}
      {history && <LetterHistory label={history.label} open={history.expanded} onPress={history.onPress} />}
      {pending?.history}
      {pending?.status}
    </>
  );
}

function useLetterContent(
  {
    message,
    pendingSend,
    offMirrorBody,
    previewBody,
    clip,
    opened,
    look,
    unread,
    reading,
    presented,
  }: LetterViewProps,
  t: ReturnType<typeof useText>,
) {
  const parts = useParts();
  const afterHead = useTextAfterHead(message.id);
  const { host } = useFrame();
  const scheme = useSignal(host.device.appearance).scheme;
  const mirrorBody = useLetterBody(message);
  const fetched = offMirrorBody ?? mirrorBody;
  const body =
    previewBody && (fetched.state === "snippet" || fetched.state === "loading") ? previewBody : fetched;
  // Keep already visible text in the first layout so opening a preview does not collapse the stream.
  const textDrawn =
    afterHead || !!pendingSend || !!previewBody || (!!clip?.open && !body.html && body.state === "full");
  const refillExpired = useJunkRefill(message, body);
  /* THE OPEN'S MEASURE ENDS HERE, in the commit that put the opened letter's text in the document: never on a text
     still owed (its snippet, its loading), which would report the wait as over. Held as on screen until it leaves. */
  useLayoutEffect(() => {
    if (opened) markLetterShell(message.id);
    if (!opened || !textDrawn || body.state === "snippet" || body.state === "loading") return undefined;
    return endOpen(message.id);
  }, [opened, textDrawn, message.id, body.state]);
  const [notice, setNotice] = useState<LetterNotice | null>(null);
  const [controls, setControls] = useState<readonly LetterControl[]>([]);
  const liveWire = host.wires.liveBody;
  const live = useLiveBody(message.id, emptiedForSpace(body) && liveWire !== NONE ? liveWire : undefined);
  const loaded = "kind" in live.live && live.live.kind === "loaded" ? live.live : null;

  // The list treats a pin as unread until Done. The sheet follows the message’s actual read flag.
  const tinted = look === "tint" && (readIsItsRelease(message) ? message.unread : unread);
  const kept = body.state === "withheld" && loaded === null;
  /* What is said of the text stands under it where the text is kept elsewhere, and while it is on its way: what is
     kept of it then stands first, quieter, over the one line that says so. */
  const textFirst = kept || body.state === "snippet" || body.state === "loading";
  const copy = !pendingSend && parts.sentCopy !== NONE ? parts.sentCopy(message.id) : null;
  const views = controls.filter((c) => c.id !== "history");
  const history = controls.find((c) => c.id === "history");
  const Body = parts.body;
  const Invitation = pendingSend ? NONE : parts.invitation;
  const invitationSlot = useRef<HTMLDivElement>(null);
  const renderedText = loaded ? loaded.text : body.text;
  /* What the shell says of the letter's invitation stands below and outside its text. */
  const invitation =
    Invitation === NONE ? null : (
      <Invitation
        topSlot={invitationSlot}
        messageId={message.id}
        message={message}
        invitationWithoutEvent={message.invitationWithoutEvent === true}
        text={renderedText}
        html={loaded ? loaded.html : body.html}
        full={loaded !== null || body.state === "full"}
      />
    );
  return {
    parts,
    body,
    refillExpired,
    live,
    notice,
    tinted,
    textFirst,
    textDrawn,
    copy,
    views,
    history,
    invitation,
    invitationSlot,
    Body,
    renderedText,
    codeAction:
      message.sensitivity?.category === "otp" &&
      (loaded || body.state === "full") &&
      typeof parts.copy === "function" ? (
        <CopyCode key={message.id} text={renderedText} copy={parts.copy} />
      ) : null,
    loaded,
    loadedRemote: body.loadedRemoteContent,
    scheme,
    owner: host.session.scope,
    setNotice,
    setControls,
  };
}

/** The message head and its contextual menu share the letter's presentation state. */
export function LetterHead(props: LetterHeadProps) {
  const { head, stamp, full, setFull, menu } = useLetterHeadPresentation(props);
  return (
    <>
      <MessageHead
        {...head}
        stamp={{
          when: full ? stamp.full : props.narrow ? stamp.short : stamp.when,
          full,
          title: full ? stamp.when : stamp.full,
          at: letterStampInstant(props.message) ?? undefined,
          onPress: () => setFull((f) => !f),
        }}
      />
      {menu}
    </>
  );
}

/** What the column says of a letter's text that is not all here: on its way, not fetched, not kept, or damaged. */
export function TextState({
  message,
  body,
  live,
  retry,
  refillExpired,
}: {
  message: EngineMessage;
  body: MessageBody;
  refillExpired: boolean;
  live: ReturnType<typeof useLiveBody>;
  retry?: () => void;
}) {
  const tb = useText("body");
  const { commands, host } = useFrame();
  const settings = host.features.places.settings;
  const status = useMailboxStatus()(message.mailboxId);
  const { load } = live;
  const now = live.live;
  const loaded = "kind" in now && now.kind === "loaded";
  const busy = "state" in now && now.state === "loading";
  const refused = "kind" in now && now.kind === "refused" ? now.reason : null;
  if (body.state === "snippet" || body.state === "loading" || body.state === "failed")
    return (
      <BodyLoadStatus
        state={body.state === "failed" ? "failed" : "loading"}
        messageId={message.id}
        retry={retry}
      />
    );
  const storage =
    settings !== NONE && settings !== undefined
      ? { label: tb("kept.storage"), onPress: () => commands.go({ place: "settings", sub: "storage" }) }
      : undefined;
  if (loaded) return <TextNotKept kind="loaded" line={tb("keptLoaded")} more={storage} />;
  if (body.state !== "withheld") return body.state === "full" && body.damaged ? <DamageNote /> : null;
  const key = withheldKeyOf(body, message.folder);
  /* A Junk letter on its way back from the Junk folder is text on its way: one fine line. */
  if (key === "withheldJunkLoading")
    return refillExpired ? (
      <TextNotKept kind="refused" warn={tb("kept.failed")} />
    ) : (
      <TextNotKept kind="fine" line={tb(key)} live />
    );
  const words = KEPT[key];
  const emptied = key === "withheld";
  /* Emptied in a mailbox ohmail no longer reads (the mailbox facts say `disabled`): its text does not come back, and
     nothing loads it. */
  const removed = emptied && status === "disabled";
  return (
    <TextNotKept
      kind="kept"
      label={tb(`kept.${words}Title`)}
      line={tb(removed ? "kept.removedLine" : `kept.${words}Line`)}
      warn={refused !== null ? tb(REFUSED[refused]) : undefined}
      act={
        load && !removed
          ? { label: busy ? tb("keptLoading") : tb("liveLoad"), busy, onPress: load }
          : undefined
      }
      more={emptied ? storage : undefined}
      fine={removed || words === "tooLarge" ? undefined : tb(`kept.${words}Fine`)}
    />
  );
}
