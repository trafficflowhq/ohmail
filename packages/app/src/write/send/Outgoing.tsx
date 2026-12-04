/**
 * THE MESSAGE ON ITS WAY, a message of the thread from the press on: the words as they were pressed, on a sheet of
 * their own at the conversation's end, and in its head what its send says. While it waits out its window: "Sending…"
 * with Undo, which takes it back with nothing sent. Sent: the time. Not sent, offline and not confirmed stand here
 * too, with the send line's own sentence and its answers at the sheet's foot. Nothing of it is said in the sidebar:
 * while it stands it is the one place that shows this send.
 */
import {
  createElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  Message,
  MessageHead,
  SendStateChip,
  SendStatus,
  UndoSend,
  type SendStateChipState,
} from "@ohmail/ui/mail";
import { MailStateContext } from "@ohmail/app-logic/mail-state";
import { ariaShortcut, useModGlyph, useOptionalKeyBindings } from "@ohmail/app-logic/keys";
import { scrollProgrammatically } from "@ohmail/app-logic/session/programmatic-scroll";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { COMPOSE_SEND_KEY, undoSendWindow } from "@ohmail/app-logic/writing/mail-send";
import { headStamp } from "@ohmail/app-logic/reader";
import { useLocale, useText, useTimeZone } from "../../text/index.js";
import { useWriteBeside, useWriting } from "../above.js";
import { useWriteParts } from "../parts.js";
import type { OutgoingSend } from "../ports.js";
import { Status } from "../status/Status.js";
import { playMorph, fadeCompose, captureComposeUndo } from "./morph.js";
import "./outgoing.css";

const NOTHING = (): void => undefined;
const HAND = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * The thread stays at its end while the message settles into it (the panel takes its place under it again, the
 * message's text lands), until the person scrolls or presses. Every move is the app's own stamped scroll.
 */
function holdAtEnd(port: HTMLElement, card: HTMLElement): () => void {
  if (typeof ResizeObserver !== "function") return NOTHING;
  const toEnd = (): void => scrollProgrammatically(port, port.scrollHeight - port.clientHeight);
  const watch = new ResizeObserver(toEnd);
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
 * conversation is held at its end.
 */
export function Outgoing({
  lane,
  messageId,
  inPlace = false,
  phone = false,
}: {
  readonly lane: string;
  readonly messageId: string | null;
  readonly inPlace?: boolean;
  readonly phone?: boolean;
}) {
  const w = useWriting();
  const out = w.outgoing(lane);
  return out === null ? null : (
    <OutgoingMessage out={out} messageId={messageId} inPlace={inPlace} phone={phone} />
  );
}

/** What the head's chip says of a send, and whether Undo still stands beside it. */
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
  const left = until === undefined ? 0 : until - Date.now();
  if (send.phase === "sent") {
    /* The time as every stamp of the thread prints it. */
    const at = new Date(out.sentAt ?? Date.now());
    const time = headStamp(at.toISOString(), at, zone, locale, { yesterday: (clock) => clock }).short;
    return { state: "sent", words: `${t("status.shortSent")} · ${time}`, undoLeft: null };
  }
  if (send.phase === "failed") return { state: "failed", words: t("status.shortFailed"), undoLeft: null };
  if (send.phase === "unverified") return { state: "held", words: t("status.shortHeld"), undoLeft: null };
  /* Held for the person's word: nothing tries it, so it is not said as sending, nor as waiting for a connection. */
  if (send.phase === "queued" && send.asks === true)
    return { state: "held", words: t("status.shortFailed"), undoLeft: null };
  const offline =
    send.phase === "queued" && until === undefined && send.accepted !== true && !beside.online();
  if (offline) return { state: "offline", words: t("status.shortOffline"), undoLeft: null };
  return { state: "sending", words: t("status.shortSending"), undoLeft: left > 0 ? left : null };
}

function OutgoingMessage({
  out,
  messageId,
  inPlace,
  phone,
}: {
  readonly out: OutgoingSend;
  readonly messageId: string | null;
  readonly inPlace: boolean;
  readonly phone: boolean;
}) {
  const t = useText("write");
  const w = useWriting();
  const { editor: Editor } = useWriteParts();
  const { lane, send } = out;
  const card = useRef<HTMLDivElement | null>(null);
  const said = useSaid(out);
  /* While it stands, this is where the send's ending is said: not in the sidebar, and not in a report. */
  const { showSend } = w;
  useEffect(
    () =>
      showSend(
        lane,
        lane === COMPOSE_SEND_KEY ? () => card.current?.isConnected === true : undefined,
        "ending",
      ),
    [showSend, lane],
  );
  /* It stands at the thread's end, in view, and its text starts where the composer's stood. In a column of many
     letters it stands where its editor stood, and the column is not moved. */
  useLayoutEffect(() => {
    const el = card.current;
    const port = inPlace ? null : el?.closest<HTMLElement>("[data-reading-scroll]");
    if (port) scrollProgrammatically(port, port.scrollHeight - port.clientHeight);
    const surface = el?.querySelector<HTMLElement>("[data-reader-card]") ?? null;
    if (!playMorph(lane, phone ? null : surface)) {
      if (lane === COMPOSE_SEND_KEY) fadeCompose(surface);
      else el?.setAttribute("data-arrives", "");
    }
    return el && port ? holdAtEnd(port, el) : undefined;
  }, [lane, out.at, inPlace, phone]);
  const compose = lane === COMPOSE_SEND_KEY;
  const undo = (): void => {
    if (compose) {
      captureComposeUndo(card.current?.querySelector("[data-reader-card]") ?? null);
      w.undoComposeSend();
    } else if (messageId !== null) w.undoReplySend(messageId);
  };
  const waits = said.undoLeft !== null;
  useUndoWindow(card, waits, undo, () => w.sendOutgoingNow(lane));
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
  return (
    <div ref={card} className="rd-letter write-out" data-outgoing={said.state} data-lane={lane}>
      <Message
        readerCard
        head={<OutgoingHead out={out} said={said} onUndo={undo} />}
        after={
          lined ? (
            <div className="write-out-says">
              {waitNote !== null ? <SendStatus place="start">{waitNote}</SendStatus> : null}
              <Status
                at="one"
                send={send}
                held={held}
                locked={null}
                onResolve={w.resolveHeldSend}
                onRetry={retry}
                onEdit={send.phase === "unverified" ? undefined : () => w.editOutgoing(lane)}
              />
            </div>
          ) : undefined
        }
      >
        <div data-outgoing-text="" className="write-out-text">
          {createElement(Editor, {
            value: { text: out.body, html: out.html ?? "" },
            onChange: NOTHING,
            label: t("out.text"),
            placeholder: "",
            editable: false,
            focusAtMount: false,
            onSendKey: NOTHING,
            onLeaveKey: NOTHING,
            onHandle: NOTHING,
          })}
        </div>
      </Message>
    </div>
  );
}

/**
 * WHILE THE SEND WAITS OUT ITS WINDOW: `z` and Mod+Z take it back from anywhere but a field, as the Undo beside it
 * does; and leaving ends the window, since the person has passed on Undo: the page going away, or on a phone the app
 * going to the background, where timers stop. The message then goes as a plain Send would.
 */
function useUndoWindow(
  card: RefObject<HTMLElement | null>,
  waits: boolean,
  undo: () => void,
  sendNow: () => void,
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
    win.addEventListener("pagehide", leaving);
    doc.addEventListener("visibilitychange", hidden);
    return () => {
      win.removeEventListener("pagehide", leaving);
      doc.removeEventListener("visibilitychange", hidden);
    };
  }, [card, waits]);
}

/** Who it is from and to, and in the stamp's place what its send says, with Undo while it waits. */
function OutgoingHead({
  out,
  said,
  onUndo,
}: {
  readonly out: OutgoingSend;
  readonly said: ReturnType<typeof useSaid>;
  readonly onUndo: () => void;
}) {
  const t = useText("write");
  const mod = useModGlyph();
  const roster = useContext(MailStateContext)?.mailboxes;
  const own = roster?.find((mailbox) => mailbox.id === out.mailboxId);
  const name = (p: { name?: string | null; address: string }): string =>
    p.name?.trim() || displayAddress(p.address);
  const group = (word: string, people: OutgoingSend["to"]) =>
    people.length > 0 ? [{ word, people: people.map((p) => ({ name: name(p), textOnly: true })) }] : [];
  return (
    <MessageHead
      staticMetadata
      sender={{
        name: own?.displayName?.trim() || own?.address || t("out.you"),
        address: own?.address ?? "",
        printed: t("out.you"),
        displayAddress: own ? displayAddress(own.address) : "",
      }}
      to={[...group(t("out.to"), out.to), ...group(t("out.cc"), out.cc)]}
      stamp={{ when: "", full: false, title: "" }}
      state={
        <>
          <SendStateChip state={said.state} dot>
            {said.words}
          </SendStateChip>
          {said.undoLeft !== null ? (
            <UndoSend
              label={t("undo.word")}
              left={said.undoLeft}
              window={undoSendWindow()}
              shortcut={`${UNDO_KEY} ${ariaShortcut(UNDO_CHORD, mod)}`}
              onPress={onUndo}
            />
          ) : null}
        </>
      }
    />
  );
}
