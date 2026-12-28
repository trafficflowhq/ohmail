import {
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type PointerEvent,
  type RefObject,
} from "react";
import type { EngineMessage } from "@ohmail/wire";
import { decodeMailSnippet, drawsNoWords, type ConversationShown } from "@ohmail/app-logic/reader";
import type { StreamModel } from "@ohmail/app-logic/streams";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { Button, mailContextTrigger, useReplacementFocus } from "@ohmail/ui/base";
import { Message, MessageHead, pressPicks, type MessageHeadProps } from "@ohmail/ui/mail";
import { presentsUnread, useStreamModel } from "@ohmail/app-logic/streams";
import { useRowRoutes } from "../reader/contact/route-sender.js";
import { LetterRowMenu, useRowMenuHold, type MenuTarget } from "../place-list/MailRowMenu.js";
import { useRowContact } from "../place-list/use-row-contact.js";
import { readSide, useRowSwipe } from "../touch/index.js";
import { useText } from "../text/index.js";
import { useWritingIfMounted } from "../write/above.js";
import { NONE, type ReaderEntry } from "../host/index.js";
import { BodyLoadStatus } from "../reader/BodyLoadStatus.js";
import { inlineArtBody } from "../reader/InlineArtBody.js";
import type { Text } from "../text/index.js";
import { useStreamItem } from "./use-stream-item.js";
import { senderOf, stampOf } from "./words.js";

interface StreamItemProps {
  m: EngineMessage;
  selection?: MessageHeadProps["selection"];
  reader: ReaderEntry | typeof NONE;
  t: Text;
  locale: string;
  now: Date;
  text: string | null;
  conversation?: ConversationShown;
  place: StreamModel["place"];
  bodyState: ReturnType<StreamModel["bodyStateOf"]>;
  phone: boolean;
  routeHeading?: boolean;
  whole: boolean;
  addressed: boolean;
  linked: boolean;
  opened: boolean;
  active: boolean;
  /** The column's action panel acts on this item: its sheet wears the column's marker. */
  marked: boolean;
  preview: boolean;
  markUnread: StreamModel["markUnread"];
  scroller: StreamModel["scroller"];
  open: StreamModel["open"];
  closeAddress: (id: string) => void;
  enter: StreamModel["read"]["enter"];
  hydrateOpened: StreamModel["hydrateOpened"];
  setWhole: (id: string, open: boolean) => void;
}

const FOLD_BUTTON = ".oh-message-more button[aria-expanded]";
const SENDER_KEY =
  "button.oh-messagehead-sender:not(:disabled), button.oh-messagehead-contact:not(:disabled)";

const LETTER = "[data-conv-id]";

type FoldSeat = { id: string; button: HTMLElement; letter: HTMLElement | null };

/** The keys as the fold press leaves them: the pressed control with the letter it stands in. */
function seatOnFold(card: RefObject<HTMLDivElement | null>, id: string): FoldSeat | null {
  const button = card.current?.querySelector<HTMLElement>(FOLD_BUTTON);
  return button && card.current?.ownerDocument.activeElement === button
    ? { id, button, letter: button.closest<HTMLElement>(LETTER) }
    : null;
}

/** After the fold, the keys come back: to the new fold control, or to the same letter's sender. */
function returnKeysAfterFold(card: RefObject<HTMLDivElement | null>, seat: FoldSeat, id: string): void {
  const doc = card.current?.ownerDocument;
  if (!doc || seat.button.isConnected) return;
  // The letter's own hook took the keys to its sheet when the control went away; that is the body too.
  const onSheet =
    doc.activeElement instanceof HTMLElement &&
    doc.activeElement.tabIndex === -1 &&
    seat.letter?.contains(doc.activeElement);
  if (doc.activeElement !== doc.body && !onSheet) return;
  const next = card.current?.querySelector<HTMLElement>(FOLD_BUTTON);
  if (next) {
    next.focus({ preventScroll: true });
  } else if (seat.letter && card.current?.contains(seat.letter) && seat.letter.dataset.convId === id) {
    seat.letter.querySelector<HTMLElement>(SENDER_KEY)?.focus({ preventScroll: true });
  }
}

export const StreamItem = memo(function StreamItem(props: StreamItemProps) {
  const {
    m,
    reader,
    t,
    locale,
    now,
    text,
    conversation,
    place,
    phone,
    whole,
    addressed,
    opened,
    active,
    scroller,
    open,
    closeAddress,
    enter,
    hydrateOpened,
    setWhole,
  } = props;
  const { card, fold, receiptEvents, inControl } = useStreamItem(
    m,
    whole,
    setWhole,
    hydrateOpened,
    conversation,
  );
  const foldKeys = useRef<FoldSeat | null>(null);
  const seat = useReplacementFocus(card, ".oh-found button:not(:disabled)", SENDER_KEY);
  const control = (): void => {
    if (phone) {
      open(m.id);
      return;
    }
    foldKeys.current = seatOnFold(card, m.id);
    fold();
    if (!whole) open(m.id);
    else closeAddress(m.id);
  };
  useLayoutEffect(() => {
    const held = foldKeys.current;
    if (held?.id !== m.id) return;
    returnKeysAfterFold(card, held, m.id);
    foldKeys.current = null;
  }, [card, whole, m.id]);
  // A linked News card hands its landing to the thread reader.
  const anchorThread = props.linked || (place === "receipts" && addressed);
  const subject = whole ? m.subject?.trim() : undefined;
  return (
    <div
      ref={card}
      className={text === null ? "st-item st-pend" : "st-item"}
      data-stream-item={m.id}
      data-held={whole && active ? "" : undefined}
      data-markable={!phone && place === "receipts" ? "" : undefined}
      data-marked={props.marked ? "" : undefined}
      data-expanded={whole || conversation !== undefined ? "" : undefined}
      data-unseen={m.unread ? "" : undefined}
      tabIndex={whole ? 0 : undefined}
      role={whole ? "group" : undefined}
      aria-label={whole ? (subject && !drawsNoWords(subject) ? subject : senderOf(m).name) : undefined}
      onFocus={(event) => {
        const card = event.currentTarget;
        if (
          place === "receipts" &&
          !whole &&
          conversation === undefined &&
          card.contains(event.target) &&
          event.target.closest(".oh-found")
        )
          seat.onFocus(event);
        if (
          foldKeys.current?.id !== m.id &&
          !phone &&
          (whole || conversation !== undefined) &&
          !addressed &&
          card.contains(event.target) &&
          !event.target.closest('.oh-over, .oh-messagehead-tools [aria-haspopup="menu"]') &&
          !card.contains(event.relatedTarget)
        )
          open(m.id);
      }}
      onBlur={seat.onBlur}
      data-open={opened ? "" : undefined}
      onPointerDown={(e) => {
        if (e.button === 0 && !inControl(e.target) && !picksHead(e, props.selection)) enter();
      }}
      onClick={(e) => {
        if (inControl(e.target)) return;
        if (!phone && !whole) fold();
        // A heading press reads here, while opening from the list or body can land the letter.
        open(m.id, false, true, !phone && e.target instanceof Element && e.target.closest("h2") !== null);
      }}
    >
      {(whole || conversation !== undefined) && reader !== NONE && reader.OpenCard ? (
        <reader.OpenCard
          message={m}
          markUnread={props.markUnread}
          opened={opened}
          addressed={anchorThread}
          conversation={conversation}
          scroller={scroller}
          onEnter={() => enter(m.id)}
          clip={whole ? { open: true, word: t("item.collapse"), onPress: control } : undefined}
        />
      ) : (
        <FoldedCard {...props} onPress={control} receiptEvents={receiptEvents} />
      )}
    </div>
  );
});

function FoldedCard({
  m,
  selection,
  reader,
  t,
  locale,
  now,
  text,
  place,
  bodyState,
  routeHeading,
  phone,
  whole,
  preview,
  markUnread,
  onPress,
  receiptEvents,
}: StreamItemProps & {
  onPress: () => void;
  receiptEvents: ReturnType<typeof useStreamItem>["receiptEvents"];
}) {
  const pending = bodyState === "loading";
  const showStatus = pending || bodyState === "failed";
  const words = showStatus || text === null ? decodeMailSnippet(m.snippet ?? "") : text;
  const who = senderOf(m);
  const stamp = stampOf(m.date, t, locale, now);
  const amountInHead = place === "receipts" && !m.subject;
  const headingAmount = amountInHead ? undefined : m.amount;
  const PreviewBody = reader !== NONE && preview ? reader.PreviewBody : undefined;
  const canReply = phone && place === "news" && routeHeading && reader !== NONE && reader.useInlineReply;
  const previewHead =
    reader !== NONE && reader.PreviewHead ? (
      <reader.PreviewHead
        message={m}
        hideBodyNotice={text === null}
        selection={selection}
        markUnread={markUnread}
      />
    ) : (
      <MessageHead
        sender={{ ...who, displayAddress: displayAddress(who.address) }}
        stamp={{ when: stamp.when, full: false, title: stamp.full }}
        amount={amountInHead ? m.amount : undefined}
        staticMetadata
        selection={selection}
      />
    );
  const hasReceiptEvents = receiptEvents !== null;
  return (
    <StreamPaper
      route={routeHeading ? { message: m, selection, open: onPress } : undefined}
      head={
        hasReceiptEvents ? (
          <>
            {previewHead}
            {headingAmount ? (
              <p className="oh-text oh-display oh-message-amount st-receipt-amount">{headingAmount}</p>
            ) : null}
            {m.subject ? <h2 className="oh-text oh-display oh-message-subject">{m.subject}</h2> : null}
            {receiptEvents}
          </>
        ) : (
          previewHead
        )
      }
      subject={hasReceiptEvents ? undefined : m.subject || undefined}
      amount={hasReceiptEvents ? undefined : headingAmount}
      files={m.hasAttachments ? <span className="oh-vh">{t("item.file")}</span> : undefined}
      clipAction={canReply ? <CardReply id={m.id} /> : undefined}
      clip={
        phone
          ? {
              open: false,
              word: t("item.full"),
              goes: true,
              incomplete: text === null,
              pending,
              onPress,
            }
          : {
              open: whole,
              word: t(whole ? "item.collapse" : "item.expand"),
              description: t("item.keyboardOpen"),
              incomplete: text === null,
              pending,
              onPress,
            }
      }
    >
      {showStatus ? (
        <>
          <BodyLoadStatus state={bodyState} messageId={m.id} preview />
          <div className="oh-message-body">{words}</div>
        </>
      ) : (
        (inlineArtBody(text ?? "", m.art) ??
        (PreviewBody ? (
          <div className="oh-message-body">
            <PreviewBody message={m}>{words}</PreviewBody>
          </div>
        ) : (
          words
        )))
      )}
    </StreamPaper>
  );
}

/** A press on the heading that only ticks the letter reads nothing. */
const picksHead = (event: PointerEvent<HTMLElement>, selection: StreamItemProps["selection"]): boolean =>
  event.target instanceof Element &&
  event.target.closest(".oh-messagehead") !== null &&
  pressPicks(event, selection?.control);

type PhoneActions = Pick<StreamItemProps, "selection"> & { message: EngineMessage; open: () => void };

function StreamPaper({ route, ...paper }: ComponentProps<typeof Message> & { route?: PhoneActions }) {
  return route ? <RoutablePaper {...route} {...paper} /> : <Message {...paper} />;
}

function RoutablePaper({
  message,
  selection,
  open,
  ...paper
}: ComponentProps<typeof Message> & PhoneActions) {
  const [target, setTarget] = useState<MenuTarget | null>(null);
  const hold = useRowMenuHold((at, anchor) => setTarget({ at, anchor }), selection?.control);
  const model = useStreamModel();
  const contact = useRowContact();
  const route = useRowRoutes(model.place === "news" ? "reads" : "receipts")(message, contact.screen(message));
  const reader = useText("reader");
  const swipe = useRowSwipe(
    message.id,
    route
      ? {
          right: route.right,
          tray: route.tray,
          left: readSide(presentsUnread(message), reader, (to) =>
            model.verbs?.bulkVerbs.run(to, [message.id]),
          ),
        }
      : {},
  );
  return (
    <>
      <div {...hold} {...mailContextTrigger((at, anchor) => setTarget({ at, anchor }))}>
        <Message {...paper} headingSwipe={swipe?.tray ? { id: message.id, swipe } : undefined} />
      </div>
      {target ? (
        <LetterRowMenu
          target={target}
          actions={{ message, verbs: model.verbs, screen: contact.screen(message) }}
          items={[]}
          open={open}
          pick={selection?.control}
          picked={selection?.picked}
          onClose={() => setTarget(null)}
        />
      ) : null}
      {contact.card}
    </>
  );
}

/**
 * A folded card's Reply on a phone. The composition is read here alone: it is drawn anew at every render of the frame,
 * and a card that read it was drawn again at each step of the cursor, every card of the stream with it.
 */
function CardReply({ id }: { readonly id: string }) {
  const writing = useWritingIfMounted();
  const reply = useText("reader")("verb.reply");
  return writing ? (
    <Button kind="two" size="s" icon="reply" onPress={() => writing.openReply(id, false)}>
      {reply}
    </Button>
  ) : null;
}
