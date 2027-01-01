/** The pressed message in the reader, with Undo and any send outcome. */
import type { MessageBody } from "@ohmail/wire";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { LetterHistory, SendStatus, UndoSend, type SendStateChipState } from "@ohmail/ui/mail";
import { MailStateContext } from "@ohmail/app-logic/mail-state";
import { ariaShortcut, useModGlyph, useOptionalKeyBindings } from "@ohmail/app-logic/keys";
import { scrollProgrammatically } from "@ohmail/app-logic/session/programmatic-scroll";
import { COMPOSE_SEND_KEY, undoSendWindow } from "@ohmail/app-logic/writing/mail-send";
import { endLanding, headStamp } from "@ohmail/app-logic/reader";
import { composeLandingMessage } from "@ohmail/app-logic/writing/writing-of";
import { useFrame } from "../../frame/commands.js";
import { NONE } from "../../host/index.js";
import { Letter } from "../../reader/Letter.js";
import { PartsContext, useParts } from "../../reader/parts.js";
import { READER_DOM } from "../../reader/read-dom.js";
import type { LetterDetailsState } from "../../reader/ports.js";
import { useLocale, useText, useTimeZone } from "../../text/index.js";
import { useWriteBeside, useWriting } from "../above.js";
import type { OutgoingSend } from "../ports.js";
import { Status } from "../status/Status.js";
import { useOutgoingFiles } from "./outgoing-files.js";
import { captureComposeUndo } from "./morph.js";
import "./outgoing.css";

const NOTHING = (): void => undefined;
const HAND = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * The thread stays with the message while it settles into it (the panel takes its place under it again, the
 * message's text lands), until the person scrolls or presses. Every move is the app's own stamped scroll.
 */
function holdLanding(port: HTMLElement, card: HTMLElement, land: () => void): () => void {
  if (typeof ResizeObserver !== "function") return NOTHING;
  const watch = new ResizeObserver(land);
  const release = (): void => {
    watch.disconnect();
    for (const event of HAND) port.removeEventListener(event, release, true);
  };
  watch.observe(card);
  watch.observe(port);
  if (card.parentElement) watch.observe(card.parentElement);
  for (const event of HAND) port.addEventListener(event, release, { passive: true, capture: true });
  return release;
}
const UNDO_KEY = "z";
const UNDO_CHORD = "mod+z";

/**
 * The message a lane has on its way, where one stands. `messageId`: the letter it answers; none for a new letter.
 * `inPlace`: it stands where its editor stood, under the letter it answers in a column of many letters (a stream),
 * and that column stays where the person reads; otherwise it is the conversation's last message and the
 * conversation is held at its end, or on the message's head where the message is taller than the column.
 */
export function Outgoing({
  lane,
  messageId,
  inPlace = false,
  newestFirst = false,
  showSubject = false,
  detailsState,
}: {
  readonly lane: string;
  readonly messageId: string | null;
  readonly inPlace?: boolean;
  readonly newestFirst?: boolean;
  readonly showSubject?: boolean;
  readonly detailsState?: LetterDetailsState;
}) {
  const w = useWriting();
  const out = w.outgoing(lane);
  return out === null ? null : (
    <OutgoingMessage
      out={out}
      messageId={messageId}
      inPlace={inPlace}
      newestFirst={newestFirst}
      showSubject={showSubject}
      detailsState={detailsState}
    />
  );
}

/** What the head announces of a send, and whether Undo still stands beside it. */
function useSaid(out: OutgoingSend): { state: SendStateChipState; words: string; undoLeft: number | null } {
  const t = useText("write");
  const locale = useLocale();
  const zone = useTimeZone();
  const beside = useWriteBeside();
  const { send } = out;
  const until = send.phase === "queued" ? send.undoUntil : undefined;
  /* Drawn again when the window ends, whatever else draws: Undo leaves at its instant. */
  const [, redraw] = useState(0);
  useEffect(() => {
    if (until === undefined) return undefined;
    const timer = setTimeout(() => redraw((n) => n + 1), Math.max(0, until - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [until]);
  const left = send.undoBeforePaintMs ?? (until === undefined ? 0 : until - Date.now());
  if (send.phase === "sent") {
    /* The time as every stamp of the thread prints it. */
    const at = new Date(out.sentAt ?? Date.now());
    const time = headStamp(at.toISOString(), at, zone, locale, { yesterday: (clock) => clock }).short;
    return { state: "sent", words: t("status.sentAt", { time }), undoLeft: null };
  }
  if (send.code === "schedule_unconfirmed")
    return { state: "held", words: t("status.scheduleUnconfirmed"), undoLeft: null };
  if (send.phase === "failed") return { state: "failed", words: t("status.unknown"), undoLeft: null };
  if (send.phase === "unverified") return { state: "held", words: t("status.unverified"), undoLeft: null };
  /* Held for the person's word: nothing tries it, so it is not said as sending, nor as waiting for a connection. */
  if (send.phase === "queued" && send.asks === true)
    return { state: "held", words: t("status.unknown"), undoLeft: null };
  const offline =
    send.phase === "queued" && until === undefined && send.accepted !== true && !beside.online();
  if (offline) return { state: "offline", words: t("status.offline"), undoLeft: null };
  return { state: "sending", words: t("status.sending"), undoLeft: left > 0 ? left : null };
}

function OutgoingMessage(props: {
  readonly out: OutgoingSend;
  readonly messageId: string | null;
  readonly inPlace: boolean;
  readonly newestFirst: boolean;
  readonly showSubject: boolean;
  readonly detailsState?: LetterDetailsState;
}) {
  const { out, messageId, inPlace, newestFirst, showSubject, detailsState } = props;
  const t = useText("write");
  const w = useWriting();
  const { host } = useFrame();
  const readerParts = useParts();
  const roster = useContext(MailStateContext)?.mailboxes;
  const own = roster?.find((mailbox) => mailbox.id === out.mailboxId);
  const [expandedHistory, setExpandedHistory] = useState<number | null>(null);
  const historyOpen = expandedHistory === out.at;
  const bodyText = useText("bodyText");
  const { lane, send } = out;
  const card = useRef<HTMLDivElement | null>(null);
  const said = useSaid(out);
  const files = useOutgoingFiles(out, card);
  /* While it stands, this is where the send's ending is said: not in the sidebar, and not in a report. */
  const { showSend } = w;
  const compose = lane === COMPOSE_SEND_KEY;
  useEffect(
    () => showSend(lane, compose ? () => card.current?.isConnected === true : undefined, "ending"),
    [showSend, lane, compose],
  );
  useOutgoingLanding(card, lane, out.at, inPlace, newestFirst);
  const undo = (): void => {
    if (compose) {
      captureComposeUndo(card.current?.querySelector("[data-reader-card]") ?? null);
      w.undoComposeSend();
    } else if (messageId !== null) w.undoReplySend(messageId);
  };
  const waits = said.undoLeft !== null;
  const { undoMounted } = send;
  useLayoutEffect(() => {
    if (waits && card.current) undoMounted?.(card.current.ownerDocument);
  }, [waits, undoMounted]);
  const sendOnPageHide = !compose || host.device.build.surface === "desktop";
  useUndoWindow(card, waits, undo, () => w.sendOutgoingNow(lane), sendOnPageHide);
  /* Send again, with the words as they stand in the editor behind it; with no editor open, back to the words. */
  const retry = (): void => {
    if (compose) w.sendCompose();
    else if (messageId !== null && w.replyTo === messageId) w.sendReply(messageId);
    else w.editOutgoing(lane);
  };
  const held = compose
    ? (w.composeHeld?.draftId ?? null)
    : messageId === null
      ? null
      : w.heldReplyRow(messageId);
  /* A send that waits past its window (offline, or the server not answering yet) says so here, with the way back. */
  const waiting = send.phase === "queued" && send.undoUntil === undefined && send.accepted !== true;
  const lined = send.phase === "failed" || send.phase === "unverified" || waiting;
  /* Why a new letter did not open over this one, while it waits: said before the send line's words. */
  const waitNote = compose ? w.composeWaitNote : null;
  const message = composeLandingMessage(
    `outgoing:${lane}:${out.at}`,
    out,
    host.session.scope ?? "",
    own?.address ?? null,
    (out.attachments?.length ?? 0) + (out.forwarded?.length ?? 0),
  );
  return (
    <PartsContext.Provider value={{ ...readerParts, ...files, pictures: NONE, invitationFile: undefined }}>
      <Letter
        message={{ ...message, from: { ...message.from, name: own?.displayName ?? null } }}
        offMirrorBody={outgoingBody(out)}
        detailsState={detailsState}
        showSubject={showSubject}
        compactSubject={showSubject}
        pendingSend={{
          card,
          lane,
          phase: said.state,
          announcement: said.words,
          bodyLabel: t("out.text"),
          controls: said.undoLeft === null ? null : <UndoControl left={said.undoLeft} onUndo={undo} />,
          history: out.history ? (
            <LetterHistory
              open={historyOpen}
              label={bodyText(historyOpen ? "hide" : "show")}
              onPress={() => setExpandedHistory(historyOpen ? null : out.at)}
            >
              <div className="write-out-history">{out.history}</div>
            </LetterHistory>
          ) : undefined,
          status:
            lined || waitNote !== null ? (
              <div className="write-out-says">
                {waitNote !== null ? <SendStatus place="start">{waitNote}</SendStatus> : null}
                {lined ? (
                  <Status
                    at="one"
                    send={send}
                    held={held}
                    locked={null}
                    onResolve={w.resolveHeldSend}
                    onRetry={retry}
                    onEdit={send.phase === "unverified" ? undefined : () => w.editOutgoing(lane)}
                  />
                ) : null}
              </div>
            ) : undefined,
        }}
        opened={false}
        current
        unread={false}
        look="dot"
        reading={false}
        presented={false}
        onBodyLayout={NOTHING}
        onPerson={NOTHING}
      />
    </PartsContext.Provider>
  );
}

function useOutgoingLanding(
  card: RefObject<HTMLDivElement | null>,
  lane: string,
  press: number,
  inPlace: boolean,
  newestFirst: boolean,
) {
  useLayoutEffect(() => {
    const el = card.current;
    const port = inPlace ? null : el?.closest<HTMLElement>("[data-reading-scroll]");
    if (!el || !port) return;
    const land = (): void => {
      const top = newestFirst ? 0 : endLanding(port, el, READER_DOM);
      if (port.scrollTop !== top) scrollProgrammatically(port, top);
    };
    land();
    return holdLanding(port, el, land);
  }, [card, lane, press, inPlace, newestFirst]);
}

function UndoControl({ left, onUndo }: { left: number; onUndo: () => void }) {
  const t = useText("write");
  const mod = useModGlyph();
  return (
    <UndoSend
      label={t("undo.word")}
      left={left}
      window={undoSendWindow()}
      shortcut={`${UNDO_KEY} ${ariaShortcut(UNDO_CHORD, mod)}`}
      onPress={onUndo}
    />
  );
}

/**
 * WHILE THE SEND WAITS OUT ITS WINDOW: `z` and Mod+Z take it back from anywhere but a field, as the Undo beside it
 * does. A reply leaves with the reader. A new letter keeps its deadline through a reload.
 */
function useUndoWindow(
  card: RefObject<HTMLElement | null>,
  waits: boolean,
  undo: () => void,
  sendNow: () => void,
  sendOnPageHide: boolean,
): void {
  const t = useText("write");
  useOptionalKeyBindings(
    waits
      ? [UNDO_KEY, UNDO_CHORD].map((chord) => ({
          chord,
          group: "message" as const,
          place: "composer" as const,
          label: t("undo.key"),
          inWriting: true,
          run: undo,
        }))
      : [],
    "overlay",
  );
  const go = useRef(sendNow);
  go.current = sendNow;
  useEffect(() => {
    const doc = card.current?.ownerDocument;
    const win = doc?.defaultView;
    if (!waits || !doc || !win) return undefined;
    const leaving = (): void => go.current();
    const hidden = (): void => {
      if (doc.visibilityState === "hidden" && win.matchMedia?.("(pointer: coarse)").matches === true)
        leaving();
    };
    if (sendOnPageHide) win.addEventListener("pagehide", leaving);
    doc.addEventListener("visibilitychange", hidden);
    return () => {
      win.removeEventListener("pagehide", leaving);
      doc.removeEventListener("visibilitychange", hidden);
    };
  }, [card, waits, sendOnPageHide]);
}

/** The content captured by Send, available before the reader can fetch the filed copy. */
export function outgoingBody(out: OutgoingSend): MessageBody {
  return {
    state: "full",
    text: out.body,
    html: out.html,
    loadedRemoteContent: false,
    unsubscribe: "no_header",
    unsubscribeUrl: null,
  };
}
