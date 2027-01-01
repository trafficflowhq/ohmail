import { useEditingReply } from "../write/open-message-draft.js";
import { useKeyboardStays } from "./column-keyboard.js";
import { cssRect } from "@ohmail/app-logic/geometry";
import type { EngineMessage, TagEntity } from "@ohmail/wire";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  continuedReply,
  landsOnFiledIn,
  markSeenOver,
  useColumnVisit,
  useConversationBodies,
  useMirror,
  useStoreLetterBody,
  useOpenConversation,
  useStoreLetter,
  useThreadWalk,
  type ConversationShown,
} from "@ohmail/app-logic/reader";
import { useTakeEntered } from "@ohmail/app-logic/place-list";
import { useReplyRunState } from "@ohmail/app-logic/piles";
import {
  useArchiveHit,
  useListBlank,
  useListVisit,
  useOffMirrorLetter,
  useThreadRead,
} from "@ohmail/app-logic/reading";
import { useFilterPosition } from "./reading-position.js";
import type { Route } from "../frame/contract.js";
import { columnTagOffers } from "./tag-palette-offers.js";
import { NONE } from "../host/index.js";
import type { FrameHost } from "../frame/contract.js";
import {
  useEntered,
  useFrame,
  usePaletteOffers,
  useReaderPosition,
  useResumingReader,
  useSelectionStanding,
} from "../frame/commands.js";
import { useOwnGone } from "../frame/own-gone.js";
import { fragmentOf } from "../frame/route.js";
import { useWindowHost } from "../frame/windows.js";
import { useText } from "../text/index.js";
import { useMailboxWord, useOwnAddresses, usePress, useRoomHolds } from "../frame/room.js";
import { useVerbs } from "./actions/use-verbs.js";
import { useOpenCard } from "./contact/Contact.js";
import { useHasOutgoingReply, useParts, useReplyLandingTarget, useReplyVerbs } from "./parts.js";
import { READER_DOM, scrollerOf } from "./read-dom.js";
import { useSentInView } from "./sent-in-view.js";
import { useThreadOrder } from "./thread-order.js";
import { useReaderKeys } from "./keys.js";
import { conversationPeople, nameOf } from "./conversation-people.js";

export function useConversationColumn(
  route: Route,
  openId: string,
  keysHere: boolean,
  keyboard: MutableRefObject<boolean>,
  phone: boolean,
  composeLanding = false,
  pending?: EngineMessage,
) {
  const { commands, host } = useFrame();
  const press = usePress();
  const { shown, opened, state, offMirrorRow, fromStore } = useShownConversation(
    openId,
    route,
    pending !== undefined,
  );
  const shownId = opened?.id ?? openId;
  const { messages, presentedIds } = shown;
  const newestFirst = useThreadOrder(host.session.scope)[0] === "top";
  const ordered = useMemo(() => (newestFirst ? [...messages].reverse() : messages), [messages, newestFirst]);
  useConversationBodies(opened === null || offMirrorRow !== null || fromStore ? null : shownId, messages);
  const storeBody = useStoreLetterBody(fromStore ? opened : null);
  const visit = useListVisit(shownId);
  const markSeen = useMemo(() => markSeenOver(press), [press]);
  const column = useColumnVisit(opened, visit?.wiring ?? null, markSeen);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [columnRoot, columnEl] = useKeyboardStays(setRoot, keyboard);
  const scroller = useMemo(() => ({ current: scrollerOf(root) }), [root]);
  const entry = useReaderEntry(host, route);
  const { saved, filterTop } = entry;
  useFilterPosition(scroller.current, filterTop);
  const under = useContentUnderHead(scroller.current, phone);
  useThreadRead({ scroller, wiring: column.wiring ?? undefined, active: opened !== null, names: READER_DOM });
  useOwnOpen(opened !== null, column);
  useTakeEntered(
    useEntered(),
    (id) => route.place === "search" && column.owner === "column" && opened?.id === id,
    column.enter,
  );
  const { reply } = useParts();
  const replyVerbs = useReplyVerbs();
  const replyTarget = useReplyLandingTarget(reply);
  const outgoing = useHasOutgoingReply(messages.map((message) => message.id));
  // What is written or on its way under the letters has the column's end.
  const endTaken = composeLanding || outgoing || ordered.some((m) => m.id === replyTarget);
  const run = useReplyRunState();
  const sent = useSentInView(openId, messages, replyVerbs !== null, outgoing, columnEl);
  const walk = useThreadWalk({
    scroller: scroller.current,
    messages: ordered,
    newestFirst,
    openedId: shownId,
    initialId:
      saved?.square ??
      (route.place === "search" || route.place === "parked" || landsOnFiledIn(opened, messages)
        ? shownId
        : undefined),
    channel: column.wiring?.walk,
    onEnter: column.enter,
    names: READER_DOM,
    anchor: filterTop === undefined,
    heights: entry.heights,
    scale: phone && entry.returning?.square ? arrivalScale : undefined,
    resume: saved,
    holdsEnd: () => endTaken || sent.moving(),
    standsDown: sent.claims,
  });
  const active = ordered[walk.here];
  useKeepReaderEntry(entry, scroller.current, active?.id, useEditingReply(messages));
  const verbs = useVerbs(
    opened ?? pending ?? null,
    visit,
    column.owner === "column" ? column.wiring : null,
    messages.at(-1),
    route.wholeThread ? messages : undefined,
    route.place === "history" && active?.id !== shownId ? active : undefined,
  );
  const { mirror } = useMirror();
  const palette = useText("palette");
  const tag = route.place === "ohbox" ? null : verbs.tag;
  const tags = tag === null ? [] : (mirror?.list<TagEntity>("tag") ?? []);
  /* While letters are picked in a list beside this column, the command is off: one letter's toggle is not the set's. */
  const standing = useSelectionStanding();
  usePaletteOffers(
    "mail",
    columnTagOffers((name) => palette("tagToggle", { name }), tags, verbs.tag, verbs.tagged, standing),
    true,
  );
  useReaderKeys(keysHere && opened !== null, { verbs, visit });
  const screening = useScreening(host, opened, root, openId);
  const mailboxWord = useMailboxWord();
  const people = usePeople(messages);
  return {
    commands,
    host,
    shown,
    opened,
    state,
    offMirrorRow,
    storeBody,
    messages: ordered,
    newestFirst,
    presentedIds,
    visit,
    column,
    reply,
    replyVerbs,
    step: run?.at === openId ? run : null,
    walk,
    verbs,
    ...screening,
    mailboxWord,
    people,
    columnRoot,
    scroller,
    under,
    endTaken,
  };
}

function useScreening(
  host: FrameHost,
  opened: EngineMessage | null,
  root: HTMLElement | null,
  openId: string,
) {
  const [person, onPerson, closeCard] = useOpenCard();
  const screeningId = useId();
  const canScreen =
    host.features.places.screener !== NONE ||
    (host.features.reader !== NONE && host.features.reader.Screening !== undefined);
  const screenSender = (anchor: HTMLElement) => {
    if (!opened) return;
    onPerson({
      name: nameOf(opened),
      displayName: opened.from.name,
      address: opened.from.address,
      anchor,
      slot: `${opened.id} screening`,
      messageId: opened.id,
      onSender: true,
      direct: true,
      cardId: screeningId,
    });
  };
  const screenByKey = () => {
    const letter = Array.from(root?.querySelectorAll<HTMLElement>("[data-conv-id]") ?? []).find(
      (element) => element.dataset.convId === openId,
    );
    letter?.querySelector<HTMLButtonElement>("button[data-sender-line]")?.click();
  };
  return {
    person,
    onPerson,
    closeCard,
    canScreen,
    screenSender,
    screenByKey,
    screeningDialog: canScreen ? { id: screeningId, open: person?.cardId === screeningId } : undefined,
  };
}

function useReaderEntry(host: FrameHost, route: Route) {
  const { address: browser } = host.device;
  const { scope } = host.session;
  const fragment = fragmentOf(route);
  const [entry] = useState(() => ({
    fragment,
    scope,
    position: scope === null ? undefined : (browser.readReaderPosition?.(scope, fragment) ?? undefined),
  }));
  const [resume] = useState(useResumingReader());
  const returning = resume?.address === fragment && entry.scope === scope ? resume : null;
  const filterTop = returning?.filterScope !== undefined ? returning.top : undefined;
  const saved =
    returning?.filterScope !== undefined
      ? undefined
      : (returning ?? (entry.fragment === fragment && entry.scope === scope ? entry.position : undefined));
  const heights = useMemo(
    () => (host.capabilities.products === "both" ? new Map<string, number>() : undefined),
    [host.capabilities.products],
  );
  return { browser, scope, fragment, saved, heights, returning, filterTop };
}

/** The phone scales the product on entry. Its scroll coordinates stay in layout pixels. */
function arrivalScale(port: HTMLElement): number {
  const frame = port.closest(".fr-frame");
  const transform = frame && port.ownerDocument.defaultView?.getComputedStyle(frame).transform;
  return transform && transform !== "none" ? new DOMMatrixReadOnly(transform).m22 : 1;
}

function useKeepReaderEntry(
  { browser, scope, fragment, heights }: ReturnType<typeof useReaderEntry>,
  port: HTMLElement | null,
  square: string | undefined,
  reply: string | undefined,
): void {
  const memory = useReaderPosition();
  useLayoutEffect(() => {
    if (memory.current?.filterScope !== undefined && memory.current.address === fragment)
      memory.current = null;
  }, [memory, fragment]);
  useLayoutEffect(() => {
    if (!port || !square || (!heights && !browser.keepReaderPosition)) return;
    const win = port.ownerDocument.defaultView;
    if (!win) return;
    const letter = Array.from(port.querySelectorAll<HTMLElement>("[data-conv-id]")).find(
      (el) => el.dataset.convId === square,
    );
    if (!letter) return;
    let last = 0;
    let timer: number | undefined;
    const rememberPassage = () => {
      const offset = Math.round(
        (cssRect(letter).top - cssRect(port).top) / (heights ? arrivalScale(port) : 1),
      );
      if (heights) memory.current = { address: fragment, square, offset, heights };
      return offset;
    };
    const keep = () => {
      if (!letter.isConnected || port.clientHeight === 0) return;
      last = win.performance.now();
      const offset = rememberPassage();
      if (scope !== null) browser.keepReaderPosition?.(scope, fragment, { square, offset, reply });
    };
    const remember = () => {
      win.clearTimeout(timer);
      if (win.performance.now() - last >= 300) keep();
      else {
        if (heights) rememberPassage();
        timer = win.setTimeout(keep, 300);
      }
    };
    keep();
    port.addEventListener("scroll", remember, { passive: true });
    port.addEventListener("scrollend", keep);
    win.addEventListener("pagehide", keep);
    return () => {
      win.clearTimeout(timer);
      port.removeEventListener("scroll", remember);
      port.removeEventListener("scrollend", keep);
      win.removeEventListener("pagehide", keep);
    };
  }, [browser, fragment, scope, port, square, reply, heights, memory]);
}

/** The sticky head fades into the letter once content starts passing under it. */
function useContentUnderHead(scroller: HTMLElement | null, phone: boolean): boolean {
  const [under, setUnder] = useState(false);
  useLayoutEffect(() => {
    if (!scroller || phone) return;
    const update = () => setUnder(scroller.scrollTop > 2);
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    return () => scroller.removeEventListener("scroll", update);
  }, [scroller, phone]);
  return !phone && under;
}

/**
 * THE CONVERSATION SHOWN for the address's letter: the mirror's, or the store's where the mirror's window no longer
 * holds it; nothing while the room's own delete window holds it.
 */
function useShownConversation(addressedId: string, route: Route, pending: boolean) {
  const { host } = useFrame();
  const target = useWindowHost()?.current;
  const reference = target?.kind === "reader" ? (target.route === "#/trash" ? "trash" : "reader") : undefined;
  const raw = host.engine.read();
  const current = raw.get<EngineMessage>("message", addressedId);
  const continued = current ? undefined : continuedReply(host.engine.store, addressedId);
  const openId = continued?.id ?? addressedId;
  /* A letter this tab took away itself is the person's act: never said gone as another app's. */
  const mirrored = useOpenConversation(pending ? null : openId, useOwnGone());
  /* A letter inside the room's own delete window is the person's act, not a letter gone: nothing is drawn. */
  const { held } = useRoomHolds();
  const heldHere = held.has(openId);
  /* A link to a letter the mirror's window no longer holds: the store is asked for it by id. Found, it is read off
     the mirror, alone and not presented (it loads no picture by itself); held by no store either, the link is
     dropped from the address in place, so the way back does not lead to it again. */
  const listed = useOffMirrorLetter(openId);
  const carried = useArchiveHit(openId);
  const offMirrorRow = !heldHere && mirrored.state === "absent" ? listed : null;
  const absent =
    !pending &&
    (mirrored.state === "absent" || (reference === "trash" && mirrored.state === "gone")) &&
    !heldHere &&
    offMirrorRow === null &&
    continued === undefined;
  const row = useListVisit(openId)?.row;
  const stored = useStoreLetter(openId, absent, row, reference);
  const archive = absent && stored.state !== "missing" ? carried : null;
  const shown =
    offMirrorRow !== null
      ? offMirror(offMirrorRow.message)
      : stored.state === "found"
        ? offMirror(stored.message)
        : continued && mirrored.state === "absent"
          ? offMirror(continued)
          : archive !== null
            ? offMirror(archive)
            : mirrored;
  const missing =
    absent && (stored.state === "missing" || (stored.state === "unavailable" && archive === null));
  useEffect(() => {
    if (openId !== addressedId || missing) {
      host.device.address.write(fragmentOf({ ...route, open: missing ? null : openId }), "replace");
    }
  }, [addressedId, missing, host, openId, route]);
  const opened = heldHere ? null : shown.opened;
  const state = heldHere ? "absent" : shown.state;
  return { shown, opened, state, offMirrorRow, fromStore: stored.state === "found" };
}

/** An open is an open where no list stands; under one, its visit is the list's, also before it lists the letter. */
function useOwnOpen(open: boolean, column: ReturnType<typeof useColumnVisit>): void {
  const ownOpen = useListBlank() === undefined && open;
  const enter = useRef(column.enter);
  enter.current = column.enter;
  useEffect(() => {
    if (ownOpen && column.owner === "column") enter.current();
  }, [ownOpen, column.owner]);
}

function usePeople(messages: readonly EngineMessage[]): { name: string; address: string }[] {
  return conversationPeople(messages, useOwnAddresses());
}

/** A letter the store answered by id, as the column shows it: alone, read off no presented mirror. */
function offMirror(message: EngineMessage): ConversationShown {
  return {
    state: "letters",
    opened: message,
    messages: [message],
    subject: message.subject,
    presented: false,
    presentedIds: NOTHING_PRESENTED,
  };
}

const NOTHING_PRESENTED: ReadonlySet<string> = new Set();
