/**
 * THE REPLY, docked at the foot of the conversation it answers, which scrolls above it: the kit's composer as a
 * reply, its people folded into names until they are changed, its subject one line of the head, the shell's editor
 * as its text, its files, and for a forward the original's files and, for a letter ohmail flagged, the question
 * first. Every word, person and file lives in the composition, planned by it (`Writing.reply`); this view holds
 * nothing of the letter. Once sent it is a message of the thread (`send/Outgoing.tsx`) and the dock is gone.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useReplyRunState } from "@ohmail/app-logic/piles";
import { Dialog } from "@ohmail/ui/base";
import { Composer } from "@ohmail/ui/mail";
import { inlineForwardKey, SEND_IN_FLIGHT_PHASES } from "@ohmail/app-logic/writing/mail-send";
import { letterCap } from "@ohmail/app-logic/write/files";
import { modalIsOpen, pageModal } from "@ohmail/app-logic/session/modal-gate";
import { useText, type Text } from "../text/index.js";
import { useWriteBeside, useWriting } from "./above.js";
import { DockSend } from "./dock/DockSend.js";
import { DockLine, DockTools, useReplyDock } from "./dock/ReplyDock.js";
import "./dock/dock.css";
import { useDraftOffer } from "./draft/Draft.js";
import { useFiles } from "./files/Files.js";
import { useForwarded } from "./files/Forwarded.js";
import { fieldIn } from "./head/field.js";
import { useFromLine } from "./head/From.js";
import { named, names, replyNote, ReplyPeople } from "./head/ReplyHead.js";
import { useReplyKeys } from "./keys.js";
import { useWriteParts } from "./parts.js";
import type { EditorHandle, WriteReply } from "./ports.js";
import { useReplyGate, useReplyVerbs, useShowsSend } from "./reply-gate.js";
import { Outgoing } from "./send/Outgoing.js";
import { captureMorph } from "./send/morph.js";
import { Status } from "./status/Status.js";
import { useEmoji } from "./text/Emoji.js";
import { useMarks } from "./text/Marks.js";
import { useQuotedHistory } from "./text/QuotedHistory.js";
import { useSignature } from "./text/Signature.js";
import { unwritten } from "./text/unwritten.js";

/** The reader's slot: the open reply, when the letter it answers is one of these. */
export function ReplySheet({
  letters,
  keysHere = false,
  docked = false,
}: {
  readonly letters: readonly string[];
  readonly keysHere?: boolean;
  /** At the foot of a reading column. Left out (a stream's card): in the card's own place, where its message stands too. */
  readonly docked?: boolean;
}) {
  const w = useWriting();
  const reply = w.reply;
  if (reply === null || !letters.includes(reply.messageId)) return null;
  if (reply.mode === "forward" && w.forwardAsk !== null) return <ForwardAsk ask={w.forwardAsk} />;
  /* On its way, it is a message of the thread: the composer is back only once it is taken back or edited. */
  if (w.outgoing(laneOf(reply)) !== null) {
    return docked ? null : <Outgoing lane={laneOf(reply)} messageId={reply.messageId} inPlace />;
  }
  return (
    <ReplyLetter key={`${reply.mode} ${reply.messageId}`} reply={reply} keysHere={keysHere} docked={docked} />
  );
}

const laneOf = (reply: Pick<WriteReply, "mode" | "messageId">): string =>
  reply.mode === "forward" ? inlineForwardKey(reply.messageId) : reply.messageId;

/** The reader's thread: the messages these letters have on their way, each a sheet at the conversation's end. */
export function ReplySent({ letters }: { readonly letters: readonly string[] }) {
  return (
    <>
      {letters.flatMap((id) => [
        <Outgoing key={id} lane={id} messageId={id} />,
        <Outgoing key={inlineForwardKey(id)} lane={inlineForwardKey(id)} messageId={id} />,
      ])}
    </>
  );
}

/**
 * A forward of a letter ohmail flagged: why, and the question, before anything is written. It is a question that
 * waits for its answer (an alert dialog named by it), and the keys start on the answer that sends nothing: the press
 * of Forward that asked it leaves the panel's verbs, and an Enter there must never forward the letter.
 */
function ForwardAsk({ ask }: { readonly ask: string }) {
  const t = useText("write");
  const w = useWriting();
  return (
    <Dialog
      open
      alert
      hot
      title={t("reply.ask.question")}
      line={askWords(t, ask)}
      onClose={w.closeReply}
      confirm={{ label: t("reply.ask.confirm"), onPress: w.confirmForward, guardRepeat: true }}
      cancel={{ label: t("reply.ask.cancel"), keyHint: "Esc" }}
      keysOn="cancel"
    />
  );
}

function askWords(t: Text, ask: string): string {
  switch (ask) {
    case "otp":
      return t("reply.ask.otp");
    case "verification":
      return t("reply.ask.verification");
    case "password_reset":
      return t("reply.ask.password_reset");
    case "security_alert":
      return t("reply.ask.security_alert");
    default:
      return t("reply.ask.sensitive");
  }
}

function useReplyActions(
  reply: WriteReply,
  gate: ReturnType<typeof useReplyGate>,
  w: ReturnType<typeof useWriting>,
  leave: ReturnType<typeof useWriting>["closeReply"],
) {
  const { mayGo, tooLong, refused, empty } = gate;
  const { told } = empty;
  const nothing = empty.empty;
  const send = useCallback(() => w.sendReply(reply.messageId), [w, reply.messageId]);
  /* Nobody named: the press is the composition's own, which says why and sends nothing (today's chord). */
  const wantsPerson = reply.refusal === "incomplete";
  return useMemo(
    () => ({
      send: () =>
        mayGo ? send() : tooLong ? refused() : nothing ? told() : wantsPerson ? send() : undefined,
      leave,
    }),
    [mayGo, tooLong, refused, nothing, told, wantsPerson, send, leave],
  );
}

/**
 * What the reply's sheet is drawn from: its files, gate, signature, dock, marks and drafter, and the one press its
 * Send, its chord and its signature's order go through.
 */
function useReplyLetter(reply: WriteReply, keysHere: boolean, docked: boolean) {
  const t = useText("write");
  const w = useWriting();
  const beside = useWriteBeside();
  const forward = reply.mode === "forward";
  const going = SEND_IN_FLIGHT_PHASES.has(reply.send.phase);
  useShowsSend(reply);
  const [handle, setHandle] = useState<EditorHandle | null>(null);
  const files = useFiles({
    list: w.replyAttachments,
    onList: w.setReplyAttachments,
    cap: letterCap(reply.from.maxMessageBytes, beside.surface),
    locked: going,
    forward,
    focusEditor: () => handle?.focus({ preventScroll: true }),
  });
  const forwarded = useForwarded(forward ? w.replyForwardFiles : null, going);
  const fromLine = useFromLine(reply.from, going, (id) => w.setReplyFromId(id));
  const gate = useReplyGate(reply, files.model.attaching.length > 0);
  const run = useReplyRunState();
  const step = run?.at === reply.messageId ? run : null;
  const go = useReplyActions(reply, gate, w, step?.exit ?? w.closeReply);
  const signed = useSignature(
    { state: w.replySig, mailboxId: reply.from.mailboxId, set: w.onReplySig, remove: w.removeReplySig },
    go,
  );
  const sheet = useRef<HTMLElement | null>(null);
  const dock = useReplyDock(sheet, handle, docked);
  /* The press on Send: where the text stands is kept first, so the message it becomes starts there. */
  const then = (going: "send" | "leave"): void => {
    if (going === "leave" && dock.expanded) return dock.setExpanded(false);
    if (going === "send" && gate.mayGo) captureMorph(laneOf(reply), sheet.current);
    signed.then(going);
  };
  const marks = useMarks(handle, !going, dock.marksShown);
  useMarksBehindAa(dock.compact === true, marks.format);
  useReplyModalKeys(keysHere, then, step !== null, sheet);
  /* Send + Done, asked at every render of the letter as the Ohbox shows it: null where it has nothing to finish. */
  useReplyVerbs(reply, gate, () => then("send"));
  /* The drafter writes replies: a forward's note is never drafted into; a host with no draft wire offers none. */
  const drafted = useDraftOffer(reply.messageId, forward, keysHere);
  useForwardAsksWhom(forward, reply.messageId, sheet, t("to"));
  const emoji = useEmoji(handle, going || drafted?.drafting === true);
  const placeholder = forward
    ? t("reply.forwardPlaceholder")
    : t(drafted === null ? "reply.placeholder" : "reply.draftPlaceholder");
  return {
    t,
    w,
    forward,
    going,
    handle,
    setHandle,
    files,
    forwarded,
    fromLine,
    gate,
    signature: signed.signature,
    sheet,
    dock,
    then,
    marks,
    drafted,
    emoji,
    placeholder,
    label: replyLabel(t, reply.audience),
  };
}

/** In a short window the marks wait behind "Aa", once: a person who brings them out keeps them. */
function useMarksBehindAa(
  compact: boolean,
  format: { pressed: boolean; onPress?: () => void } | undefined,
): void {
  const done = useRef(false);
  const known = format !== undefined;
  const press = format?.pressed === true ? format.onPress : undefined;
  useEffect(() => {
    /* Not before the marks' own press stands: the editor brings it a moment after the sheet. */
    if (!compact || done.current || !known) return;
    done.current = true;
    press?.();
  }, [compact, known, press]);
}

function ReplyLetter({
  reply,
  keysHere,
  docked,
}: {
  readonly reply: WriteReply;
  readonly keysHere: boolean;
  readonly docked: boolean;
}) {
  const { editor: Editor } = useWriteParts();
  const quotedHistory = useQuotedHistory(reply.messageId, reply.mode === "forward");
  const m = useReplyLetter(reply, keysHere, docked);
  const { t, w, forward, going, handle, files, forwarded, gate, sheet, dock, then, marks, drafted, emoji } =
    m;
  const send = (): void => then("send");
  const peopleFrom = m.fromLine
    ? { ...m.fromLine, sendState: <ReplySendStatus reply={reply} compact retry={send} /> }
    : m.fromLine;
  const first = reply.audience === "forward" ? undefined : reply.audience.to[0];
  return (
    <>
      {dock.aside ? (
        <DockLine
          dock={dock}
          label={m.label}
          person={first ? { name: named(first), address: first.address } : undefined}
          words={unwritten(w.replyBody) ? "" : w.replyBody.text}
          send={<DockSend reply={reply} gate={gate} onSend={send} bare />}
        />
      ) : null}
      <div className="write-dock" hidden={dock.aside}>
        <Composer
          ref={sheet}
          inert={files.previewOpen}
          label={m.label}
          reply
          docked={docked}
          expanded={dock.expanded}
          going={going}
          drafting={drafted?.drafting}
          draftPreview={drafted?.preview}
          tabs={drafted?.tabs}
          status={<ReplySendStatus reply={reply} compact={false} retry={send} />}
          head={
            <ReplyPeople
              reply={reply}
              from={peopleFrom}
              locked={going}
              sheet={sheet}
              tools={docked ? <DockTools dock={dock} /> : undefined}
              onSubjectEscape={() => handle?.focus({ preventScroll: true })}
            />
          }
          marks={marks.strip}
          signature={m.signature}
          forwarded={forwarded.forwarded}
          files={files.files}
          note={replyNote(reply, going, {
            tooLong: gate.longLine ?? gate.empty.line,
            notice: drafted?.notice ?? null,
            refusal: forwarded.refusal,
            files: files.note,
          })}
          onFiles={files.onFiles}
          heldDrop={files.heldDrop}
          placeholder={unwritten(w.replyBody) ? m.placeholder : undefined}
          foot={{
            label: t("foot"),
            attach: files.attach,
            format: marks.format,
            emoji: emoji.control,
            ...(drafted === null ? {} : { draft: drafted.control }),
            /* Compact: no panel stands under the sheet, so its own Send ends the foot. */
            ...(dock.compact === true ? { send: <DockSend reply={reply} gate={gate} onSend={send} /> } : {}),
          }}
        >
          <Editor
            quotedHistory={quotedHistory}
            value={w.replyBody}
            onChange={w.onReplyBody}
            label={forward ? t("reply.forwardText") : t("reply.text")}
            placeholder={m.placeholder}
            editable={!going && drafted?.drafting !== true}
            focusAtMount={!forward}
            onSendKey={() => {
              if (!modalIsOpen()) send();
            }}
            onLeaveKey={() => then("leave")}
            onHandle={m.setHandle}
          />
        </Composer>
      </div>
      {marks.card}
      {emoji.menu}
    </>
  );
}

function ReplySendStatus({
  reply,
  compact,
  retry,
}: {
  readonly reply: WriteReply;
  readonly compact: boolean;
  readonly retry: () => void;
}) {
  const w = useWriting();
  return (
    <Status
      at="one"
      send={reply.send}
      held={reply.held}
      locked={null}
      onResolve={w.resolveHeldSend}
      onRetry={retry}
      compact={compact}
    />
  );
}

/**
 * A FORWARD OPENS WITH THE KEYS IN ITS TO LINE: it names nobody yet, and whom it goes to is the first thing it asks
 * (a reply's keys are in its text, the editor's `focusAtMount`). Once per open, the line found by name inside the
 * forward's own sheet, as the reply's opened people find theirs.
 */
function useForwardAsksWhom(
  forward: boolean,
  messageId: string,
  sheet: RefObject<HTMLElement | null>,
  toWord: string,
): void {
  useEffect(() => {
    if (!forward) return;
    fieldIn(sheet.current, toWord)?.focus({ preventScroll: true });
  }, [forward, messageId, sheet, toWord]);
}

function useReplyModalKeys(
  keysHere: boolean,
  then: Parameters<typeof useReplyKeys>[1],
  inRun: boolean,
  sheet: { current: HTMLElement | null },
): void {
  useReplyKeys(
    keysHere,
    then,
    inRun
      ? (event) => {
          const editor = sheet.current;
          const target = event.target;
          if (editor === null || !(target instanceof Node)) return false;
          const modal = pageModal(editor.ownerDocument);
          return modal !== null && modal.contains(editor) && modal.contains(target);
        }
      : undefined,
  );
}

function replyLabel(t: Text, audience: WriteReply["audience"]): string {
  return audience === "forward" ? t("reply.forwardLabel") : t("reply.label", { name: names(audience.to) });
}
