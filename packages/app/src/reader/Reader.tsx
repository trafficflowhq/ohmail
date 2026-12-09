import { useFrame } from "../frame/index.js";
/**
 * THE READING COLUMN: the open conversation on the kit's reading sheet, its letters oldest first, the squares beside
 * them (in the bar over the column on a phone, where they stay while the letters scroll), the action panel at its
 * foot. With nothing open, the blank. The read rule runs here with the column's names; the visit is the list's where
 * the list that opened the letter handed one.
 */
import { useConversationColumn } from "./conversation-column.js";
import type { EngineMessage } from "@ohmail/wire";
import { memo, useEffect, useRef, type MutableRefObject, type ReactNode, type WheelEvent } from "react";
import { JumpBack } from "@ohmail/ui/base";
import { Sheet } from "@ohmail/ui/mail";
import { baseSubject, isForwardedByUs, isProtected, type ThreadWalk } from "@ohmail/app-logic/reader";
import { senderName } from "@ohmail/app-logic/text/format";
import { usePlaceVerbs } from "@ohmail/app-logic/place-list";
import { ListMoveContext } from "@ohmail/app-logic/reading";
import { scrollByHand } from "@ohmail/app-logic/session/programmatic-scroll";
import { KEY_WRITING } from "@ohmail/app-logic/keys";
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
import { InlineReply, SentReplies, useParts, useSentCopies } from "./parts.js";
import { useLetterKeys } from "./keys.js";
import { Squares } from "./Squares.js";
import { useWritingIfMounted } from "../write/above.js";
import { readSubjectDisplay } from "./subject-display.js";
import { Tags } from "./Tags.js";
import "./column.css";

const ConversationLetter = memo(Letter);

export function Reader({ route, plan, keysHere }: PaneProps) {
  const tp = useText("place");
  const search = useText("search");
  const drafts = useText("drafts");
  const readerOpen = useReaderOpen();
  const writing = useWritingIfMounted();
  const { reply } = useParts();
  const Sent = reply === "none" ? undefined : reply.LetterSent;
  const detached = useWindowHost()?.current?.kind === "reader";
  /* The keyboard stood on the column's scroller when the letter it showed left: the next letter's takes it. */
  const keyboard = useRef(false);
  const blank = route.open === null;
  useEffect(() => {
    if (blank) keyboard.current = false;
  }, [blank]);
  const landing = writing?.composeLanding;
  const { commands } = useFrame();
  useEffect(() => {
    if (landing && !landing.message.local && route.open === landing.id)
      commands.go({ place: "ohbox", open: landing.message.id }, { replace: true });
  }, [commands, landing, route.open]);
  if (route.open === null)
    return (
      <>
        <RestingKeys />
        <Blank />
      </>
    );
  const landingHere = landing?.id === route.open;
  if (Sent && landingHere && (landing.message.local || landing.storedId === null)) {
    return <Sent route={route} plan={plan} keysHere={keysHere} onBack={() => commands.open(null)} />;
  }
  const openedId = landingHere ? (landing.storedId ?? route.open) : route.open;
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
      key={`${readerOpen}:${conversationRoute.wholeThread ? "thread" : "message"}:${openedId}`}
      route={conversationRoute}
      openId={openedId}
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
function RestingKeys() {
  useLetterKeys(true, null);
  return null;
}

interface ConversationProps {
  /** Where the column stands: a link the store does not answer either is dropped from it. */
  route: Route;
  openId: string;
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

function Conversation({ route, openId, phone, keysHere, from, narrow, room, keyboard }: ConversationProps) {
  const text = useTextLookup();
  const view = useConversationColumn(route, openId, keysHere, keyboard, phone);
  const {
    shown: { subject: shownSubject },
    messages,
    newestFirst,
    opened,
    state,
    reply,
    replyVerbs,
    step,
    walk,
    verbs,
    person,
    closeCard,
    scroller,
  } = view;
  const back = phone ? readerBack(from, text("reader")("back"), view.commands) : undefined;
  /* A message still drawn as on its way stands for its own copy until it has said that it went. */
  const letters = messages.map((m) => m.id);
  const copies = useSentCopies(reply, messages);
  const calendarAction = useCalendarAction(opened, view.host.features.calendar !== NONE);
  const readerWindow = useReaderWindow(opened);
  if (opened === null && state === "gone") return <GoneLetter back={back} />;
  if (opened === null) return <Sheet kind="reading" label={text("reader")("pane")} back={back} />;
  const mailbox = view.mailboxWord(opened.mailboxId);
  const threaded = messages.length > 1;
  const squares = threadSquares(messages, walk, scroller.current, phone, narrow);
  const latest = newestFirst ? 0 : messages.length - 1;
  const eachSubject = readSubjectDisplay(view.host.session.scope) === "each";
  const subject = baseSubject(shownSubject);
  const current = walk.here < 0 ? latest : walk.here;
  const newest = messages[latest];
  /* On a phone the subject stands in the bar, beside the way back, so the letter has the height under it. */
  const barSubject = phone && !eachSubject && shownSubject ? shownSubject : undefined;
  const people = facesOf(threaded ? view.people : []);
  const told = !phone || step !== null || threaded || opened.labels.length > 0 || Boolean(mailbox);
  return (
    <div
      className="rd-column"
      data-read-column={opened.id}
      data-reader-actions={replyVerbs === null && step === null ? "" : undefined}
      ref={view.columnRoot}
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
        manualScrollAnchor={threaded}
        label={text("reader")("pane")}
        back={back}
        title={barSubject}
        top={phone ? squares : undefined}
        gutter={!phone && !narrow ? squares : undefined}
        head={
          told ? (
            <RunReadingHead
              run={step}
              under={view.under}
              squares={narrow ? squares : undefined}
              subject={eachSubject || phone ? undefined : shownSubject}
              {...people}
              tags={opened.labels.length > 0 ? <Tags labels={opened.labels} /> : undefined}
              mailbox={
                mailbox ? (
                  <DeliveryLabel title={text("message")("deliveredToTitle", { label: mailbox })}>
                    {mailbox}
                  </DeliveryLabel>
                ) : undefined
              }
            />
          ) : undefined
        }
        dock={<InlineReply reply={reply} letters={letters} keysHere={keysHere} docked />}
        foot={
          <ActionBar
            key={openId}
            verbs={verbs}
            conversation={threaded}
            replyToNewest={current !== latest && newest ? senderName(newest) : undefined}
            outgoingLetters={letters}
            room={room}
            keys={keysHere ? opened : null}
            reply={replyVerbs}
            run={step}
            onScreen={view.canScreen ? view.screenSender : undefined}
            onScreenKey={view.canScreen ? view.screenByKey : undefined}
            screeningDialog={view.screeningDialog}
            onCalendar={calendarAction}
          />
        }
        jump={squares && <WayToLatest walk={walk} index={latest} newestFirst={newestFirst} />}
      >
        {messages.map((m, index) =>
          copies.has(m.id) ? null : (
            <ConversationLetter
              key={m.id}
              message={m}
              {...letterProps(view, { place: route.place, openId, narrow }, m, index === current)}
              showSubject={
                eachSubject || (threaded && separateSubject(m, subject, phone && index === latest))
              }
              compactSubject={eachSubject}
              subject={phone && threaded && index === latest ? m.subject || shownSubject : undefined}
            />
          ),
        )}
        <SentReplies reply={reply} letters={letters} />
      </Sheet>
      <Contact person={person} onClose={closeCard} />
      {readerWindow.menu}
    </div>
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

function threadSquares(
  messages: readonly EngineMessage[],
  walk: ThreadWalk,
  column: HTMLElement | null,
  phone: boolean,
  narrow: boolean,
) {
  if (messages.length < 2) return null;
  const place = phone ? "top" : narrow ? "heading" : "column";
  return <Squares messages={messages} walk={walk} place={place} column={column} />;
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
  walk,
  index,
  newestFirst,
}: {
  walk: ThreadWalk;
  index: number;
  newestFirst: boolean;
}) {
  const t = useText("reader");
  return (
    <JumpBack
      label={t("latest")}
      to={newestFirst ? "top" : "end"}
      shown={walk.latestFar}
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
    e.ctrlKey ||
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
