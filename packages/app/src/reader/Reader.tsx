/**
 * THE READING COLUMN: the open conversation on the kit's reading sheet, its letters oldest first, the squares beside
 * them (in the bar over the column on a phone, where they stay while the letters scroll), the action panel at its
 * foot. With nothing open, the blank. The read rule runs here with the column's names; the visit is the list's where
 * the list that opened the letter handed one.
 */
import { useConversationColumn } from "./conversation-column.js";
import type { EngineMessage, MessageBody } from "@ohmail/wire";
import {
  memo,
  useContext,
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
  type WheelEvent,
} from "react";
import { JumpBack } from "@ohmail/ui/base";
import { Sheet } from "@ohmail/ui/mail";
import { baseSubject, isForwardedByUs, isProtected, type ThreadWalk } from "@ohmail/app-logic/reader";
import { usePlaceVerbs } from "@ohmail/app-logic/place-list";
import { useFiltering } from "@ohmail/app-logic/lists/quick-find";
import { ListMoveContext, ListMeetingContext } from "@ohmail/app-logic/reading";
import { scrollByHand } from "@ohmail/app-logic/session/programmatic-scroll";
import { KEY_WRITING, verticalReadingWheel } from "@ohmail/app-logic/keys";
import type { FrameCommands, PaneProps, Route } from "../frame/contract.js";
import { useText, useTextLookup } from "../text/index.js";
import { letterEventSeed, useNewEvent } from "../calendar/use-new-event.js";
import { NONE } from "../host/index.js";
import { usePlaceLiveArgs } from "../frame/place-live.js";
import { useWindowHost } from "../frame/windows.js";
import { useReaderOpen } from "../frame/commands.js";
import { useOwnAddresses } from "../frame/room.js";
import { usePlaceListOwn } from "../place-list/own.js";
import { DeliveryLabel } from "../place-list/DeliveryLabel.js";
import { ActionBar, type PanelRoom } from "./actions/ActionBar.js";
import { useReaderWindow } from "./actions/LetterMenu.js";
import { RunReadingHead } from "./actions/ReplyRun.js";
import { Blank, GoneLetter, type ReadingBack } from "./blank/Blank.js";
import { Contact } from "./contact/Screening.js";
import { Letter } from "./Letter.js";
import { InlineReply, SentReplies, useSentCopies } from "./parts.js";
import { useLetterKeys } from "./keys.js";
import { Squares, useSquaresPlace } from "./Squares.js";
import { usePendingLetter } from "../write/send/pending-letter.js";
import { useOpenMessageDraft } from "../write/open-message-draft.js";
import { useEachSubject } from "./subject-display.js";
import { threadName } from "./thread-name.js";
import { useHeadTags } from "./Tags.js";
import "./column.css";
import { ActionLine } from "./ActionLine.js";

const ConversationLetter = memo(Letter);

export function Reader({ route, plan, keysHere }: PaneProps) {
  const tp = useText("place");
  const search = useText("search");
  const drafts = useText("drafts");
  const readerOpen = useReaderOpen();
  const { landing, expired } = usePendingLetter(route);
  const detached = useWindowHost()?.current?.kind === "reader";
  /* The keyboard stood on the column's scroller when the letter it showed left: the next letter's takes it. */
  const keyboard = useRef(false);
  const meeting = useContext(ListMeetingContext);
  const filtering = useFiltering(route.place);
  const blank =
    expired ||
    route.open === null ||
    (!detached && filtering && meeting !== null && meeting.visit?.openId !== route.open);
  useEffect(() => {
    if (blank) keyboard.current = false;
  }, [blank]);
  if (blank) return <RestingReader />;
  const landingHere = landing?.id === route.open;
  const composeLanding = landing && (landingHere || landing.storedId === route.open) ? landing : null;
  const pending = landingHere && landing.message.local ? landing.message : undefined;
  const openedId = landingHere && !pending ? (landing.storedId ?? route.open) : route.open;
  const conversationRoute = openedId === route.open ? route : { ...route, open: openedId };
  /* The way back names where it goes, where the place has a word of its own. */
  const from =
    route.place === "drafts"
      ? drafts("title")
      : route.place === "search"
        ? search("title")
        : tp.has(route.place)
          ? tp(route.place)
          : "";
  const conversation = (
    <Conversation
      key={`${readerOpen}:${conversationRoute.wholeThread ? "thread" : "message"}:${composeLanding?.id ?? openedId}`}
      route={conversationRoute}
      openId={openedId}
      pending={pending}
      pressedBody={composeLanding?.body}
      composeLanding={composeLanding !== null}
      phone={plan.device === "phone"}
      narrow={plan.device === "fold"}
      room={plan.device === "fold" && plan.pose === "land" ? "foldl" : plan.device}
      keysHere={keysHere}
      from={from}
      keyboard={keyboard}
    />
  );
  return detached ? <DetachedReader>{conversation}</DetachedReader> : conversation;
}

function DetachedReader({ children }: { children: ReactNode }) {
  const args = usePlaceLiveArgs();
  const { verbs } = usePlaceVerbs(args, usePlaceListOwn(), []);
  return (
    <ListMoveContext.Provider
      value={(message, destination) => verbs.onMessageAction(`move:${destination}`, message, "letter")}
    >
      {children}
    </ListMoveContext.Provider>
  );
}

/** With nothing open the letter's keys rest for want of a cursor, listed as the key sheet lists them. */
function RestingReader() {
  useLetterKeys(true, null);
  return <Blank />;
}

interface ConversationProps {
  /** Where the column stands: a link the store does not answer either is dropped from it. */
  route: Route;
  openId: string;
  pending?: EngineMessage;
  pressedBody?: MessageBody;
  composeLanding: boolean;
  phone: boolean;
  /** The upright foldable's column: a letter's head prints its stamp short. */
  narrow: boolean;
  /** Where the panel stands: what it keeps behind More. */
  room: PanelRoom;
  keysHere: boolean;
  /** The place's word, for the way back; "" where it has none. */
  from: string;
  /** Whether the letter shown before this one held the keyboard on its scroller; this one's takes it then. */
  keyboard: MutableRefObject<boolean>;
}

const Conversation = memo(function Conversation(props: ConversationProps) {
  const { route, openId, pending, composeLanding, phone, keysHere, keyboard } = props;
  const { pressedBody, from, narrow, room } = props;
  const view = useConversationColumn(route, openId, keysHere, keyboard, phone, composeLanding, pending);
  const text = useTextLookup();
  const detailsState = useState(false);
  const {
    shown: { subject: threadSubject },
    messages,
    newestFirst,
    opened,
    state,
    reply,
    step,
    walk,
    verbs,
    scroller,
  } = view;
  const shownSubject = pending?.subject ?? threadSubject;
  const displayed = opened ?? pending;
  const threaded = messages.length > 1;
  const place = useSquaresPlace(phone, narrow, displayed ? threaded : undefined);
  useOpenMessageDraft(route.place === "drafts" ? null : opened, messages);
  const back = phone ? readerBack(from, text("reader")("back"), view.commands) : undefined;
  const letters = messages.map((m) => m.id);
  const ComposeSent = reply === "none" ? undefined : reply.ComposeSent;
  const copies = useSentCopies(reply, messages);
  const calendarAction = useCalendarAction(opened, view.host.features.calendar !== NONE);
  const readerWindow = useReaderWindow(opened);
  const eachSubject = useEachSubject(view.host.session.scope);
  if (!displayed && state === "gone") return <GoneLetter back={back} />;
  if (!displayed) return <Sheet kind="reading" label={text("reader")("pane")} back={back} />;
  const squares = (
    <Squares messages={messages} walk={walk} place={place} column={scroller.current} enterOnGrowth />
  );
  const latest = newestFirst ? 0 : messages.length - 1;
  const subject = baseSubject(shownSubject);
  const current = walk.here < 0 ? latest : walk.here;
  return (
    <div
      className="rd-column"
      data-read-column={displayed.id}
      data-reader-actions={view.replyVerbs === null && step === null ? "" : undefined}
      ref={view.columnRoot}
      onMouseDownCapture={readerWindow.onMouseDownCapture}
      onContextMenu={readerWindow.onContextMenu}
      onWheel={(event) => scrollConversation(event, scroller.current)}
      role={step ? "dialog" : undefined}
      aria-modal={step ? true : undefined}
      aria-label={step ? text("later")("run.label") : undefined}
    >
      <Sheet
        kind="reading"
        extendTop={!phone}
        flushFoot
        scrollLabel={threadName(threaded && !eachSubject, shownSubject, messages.length, text)}
        manualScrollAnchor={threaded || !view.endTaken}
        label={text("reader")("pane")}
        back={back}
        title={phone && !eachSubject && shownSubject ? shownSubject : undefined}
        top={phone ? squares : undefined}
        gutter={place === "column" ? squares : undefined}
        head={
          <ConversationHeading
            view={view}
            message={displayed}
            separatePeople={room === "fold"}
            squares={place === "heading" ? squares : undefined}
            subject={eachSubject || phone ? undefined : shownSubject}
          />
        }
        dock={<InlineReply {...{ reply, letters, keysHere, newestFirst }} docked />}
        foot={
          <ActionBar
            key={composeLanding ? "sent" : openId}
            inactive={pending !== undefined}
            verbs={verbs}
            conversation={threaded}
            replyToNewest={current !== latest}
            outgoingLetters={letters}
            room={room}
            keys={keysHere ? opened : null}
            reply={view.replyVerbs}
            run={step}
            onScreen={view.canScreen ? view.screenSender : undefined}
            onScreenKey={view.canScreen ? view.screenByKey : undefined}
            screeningDialog={view.screeningDialog}
            onCalendar={calendarAction}
            sender={view.canScreen && route.place !== "screener" && route.place !== "drafts" ? opened : null}
          />
        }
        jump={threaded && <WayToLatest view={view} index={latest} focusTarget={scroller.current} />}
      >
        <ActionLine action={view.visit?.action ?? null} />
        {pending && ComposeSent && <ComposeSent showSubject={eachSubject} detailsState={detailsState} />}
        {newestFirst ? <SentReplies reply={reply} letters={letters} newestFirst /> : null}
        {messages.map((m, index) =>
          copies.has(m.id) ? null : (
            <ConversationLetter
              key={m.id}
              message={m}
              previewBody={m.id === openId ? pressedBody : undefined}
              detailsState={composeLanding && m.id === openId ? detailsState : undefined}
              {...letterProps(view, { place: route.place, openId, narrow }, m, index === current)}
              showSubject={
                eachSubject || (threaded && separateSubject(m, subject, phone && index === latest))
              }
              compactSubject={eachSubject}
              subject={phone && threaded && index === latest ? shownSubject : undefined}
            />
          ),
        )}
        {newestFirst ? null : <SentReplies reply={reply} letters={letters} />}
      </Sheet>
      <Contact person={view.person} onClose={view.closeCard} />
      {readerWindow.menu}
    </div>
  );
});

function ConversationHeading({
  view,
  message,
  separatePeople,
  squares,
  subject,
}: {
  view: ReturnType<typeof useConversationColumn>;
  message: EngineMessage;
  separatePeople: boolean;
  squares?: ReactNode;
  subject?: string;
}) {
  const text = useText("message");
  const mailbox = view.mailboxWord(message.mailboxId);
  const people = facesOf(view.messages.length > 1 ? view.people : []);
  return (
    <RunReadingHead
      run={view.step}
      reserveThreadRoom
      separateThreadPeople={separatePeople}
      under={view.under}
      squares={squares}
      subject={subject}
      {...people}
      tags={useHeadTags(message.labels)}
      mailbox={
        mailbox ? (
          <DeliveryLabel title={text("deliveredToTitle", { label: mailbox })}>{mailbox}</DeliveryLabel>
        ) : undefined
      }
    />
  );
}

/** What every letter of the column is handed of the column's own state. */
function letterProps(
  view: ReturnType<typeof useConversationColumn>,
  at: { readonly place: string; readonly openId: string; readonly narrow: boolean },
  m: EngineMessage,
  current: boolean,
) {
  const { walk, offMirrorRow, storeBody, visit, column, person } = view;
  return {
    onBodyLayout: walk.refreshLayout,
    offMirrorBody: offMirrorRow?.body ?? storeBody?.body,
    retryBody: offMirrorRow?.retry ?? storeBody?.retry,
    opened: m.id === at.openId,
    current,
    previewSelection: `${at.place}:${at.openId}`,
    unread: m.id === at.openId && visit !== null ? visit.unread : m.unread,
    look: column.wiring?.look ?? ("dot" as const),
    reading: !column.wiring?.previewing,
    presented: view.shown.presentedIds.has(m.id),
    narrow: at.narrow,
    onPerson: view.onPerson,
    card: person?.slot ?? null,
  };
}

function readerBack(from: string, fallback: string, commands: FrameCommands): ReadingBack {
  return { word: from || undefined, label: from || fallback, onPress: () => commands.open(null) };
}

function useCalendarAction(letter: EngineMessage | null, enabled: boolean) {
  const own = useOwnAddresses();
  const allowed =
    enabled && letter !== null && letter.sensitivity?.sensitive !== true && !isProtected(letter);
  const create = useNewEvent(
    allowed ? letterEventSeed(letter, own) : undefined,
    false,
    allowed ? letter.id : undefined,
  );
  return allowed && create ? () => create() : undefined;
}

/** The way back to a conversation's latest message, standing while the column is far from it. */
function WayToLatest({
  view,
  index,
  focusTarget,
}: {
  view: { walk: ThreadWalk; newestFirst: boolean };
  index: number;
  focusTarget: HTMLElement | null;
}) {
  const t = useText("reader");
  const { walk, newestFirst } = view;
  return (
    <JumpBack
      label={t("latest")}
      to={newestFirst ? "top" : "end"}
      shown={walk.latestFar}
      focusTarget={focusTarget}
      onPress={() => {
        walk.jump(index);
      }}
    />
  );
}

/** The faces a conversation's head stands, as the studio's byline does (`ui.faces(voices, 4)`); the rest are counted. */
const FACES = 4;

/** The head's people: four faces, the count of the rest, and every name; nobody for a single letter. */
function facesOf(people: readonly { name: string; address: string }[]) {
  return {
    people: people.slice(0, FACES),
    peopleMore: people.length > FACES ? `+${people.length - FACES}` : undefined,
    names: people.length > 0 ? people.map((p) => p.name).join(", ") : undefined,
  };
}

/** A wheel beside the sheets scrolls them as the person's own scroll. Over the reply being written it is the reply's
    own: its text scrolls inside itself and the conversation stays where it was read. */
function scrollConversation(e: WheelEvent<HTMLDivElement>, sc: HTMLElement | null): void {
  // Portaled menus and suggestions scroll independently of the conversation.
  const target = e.target as Element;
  if (
    !sc ||
    !verticalReadingWheel(e.nativeEvent) ||
    !e.currentTarget.contains(target) ||
    sc.contains(target) ||
    target.closest?.(`[data-popover], [${KEY_WRITING}]`)
  )
    return;
  const dy = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? sc.clientHeight : 1);
  if (dy !== 0) scrollByHand(sc, dy, { deltaY: e.deltaY, deltaMode: e.deltaMode });
}

function separateSubject(message: EngineMessage, subject: string, lastOnPhone: boolean): boolean {
  return baseSubject(message.subject) !== subject || isForwardedByUs(message) || lastOnPhone;
}
