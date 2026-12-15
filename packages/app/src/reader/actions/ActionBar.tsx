/**
 * THE ACTION PANEL of the open letter, at the foot of the column, and its More menu. Its buttons carry the names a
 * person and the journeys find them by. The stop of the read rule: what runs under it is not on screen.
 */
import { panelVerbs, usePanelHints, actionWords, type PanelRoom, type Placed } from "./panel-verbs.js";
export type { PanelRoom } from "./panel-verbs.js";
import type { EngineMessage, TagEntity } from "@ohmail/wire";
import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { ActionPanel, type PanelVerb } from "@ohmail/ui/mail";
import type { ReplyRunState } from "@ohmail/app-logic/piles";
import { useZoneIs } from "@ohmail/app-logic/keys";
import { useMirror, useOpenConversation } from "@ohmail/app-logic/reader";
import { useListVisit } from "@ohmail/app-logic/reading";
import { FrameContext } from "../../frame/commands.js";
import { useOwnGone } from "../../frame/own-gone.js";
import { useResurfaceTime } from "../../frame/room.js";
import { useText } from "../../text/index.js";
import { useCardKeys, useLetterKeys, useReaderKeys, type DeleteKeyTarget, type PanelMenu } from "../keys.js";
import { useHasOutgoingReply, useReplyVerbs } from "../parts.js";
import { ReplyPanel } from "./ReplyRun.js";
import { ActionMenus, useActionMenu, useReaderMore } from "./ActionMenus.js";
import { usePlaceMenu } from "./PlaceMenu.js";
import { useRowContact } from "../../place-list/use-row-contact.js";
import { usePillGroups } from "./use-pill-groups.js";
import { useSendRepeatGuard } from "./use-send-repeat-guard.js";
import { useVerbs, type Verbs } from "./use-verbs.js";

interface ActionBarProps {
  verbs: Verbs;
  /** Reserve the panel’s room while a newly sent letter awaits its stored copy. */
  inactive?: boolean;
  room?: PanelRoom;
  /** The letter the panel acts on, where the column has the keyboard: its verbs are bound by key too. */
  keys?: EngineMessage | null;
  card?: {
    letter: EngineMessage;
    keysHere: boolean;
    deleteTarget: DeleteKeyTarget | null;
    canAnswerKey?: (id: string) => boolean;
    watchAnswerKey?: (update: () => void) => () => void;
  };
  /** An open reply's verbs (`write`'s), shown in the letter's place: one panel for the column. Null: the letter's. */
  reply: readonly PanelVerb[] | null;
  run?: ReplyRunState | null;
  focus?: boolean;
  showPanel?: boolean;
  canAnswerFromPanel?: boolean;
  conversation?: boolean;
  replyToNewest?: boolean;
  /** The conversation draws an outgoing card for its own letters. */
  outgoingLetters?: readonly string[];
  onScreen?: (anchor: HTMLElement) => void;
  onScreenKey?: () => void;
  screeningDialog?: PanelVerb["dialog"];
  onCalendar?: () => void;
  /** The letter whose sender the place in the pill sends somewhere; null where none may be routed from here. */
  sender?: EngineMessage | null;
}

function useAvailableTags(verbs: Verbs) {
  const { mirror } = useMirror();
  const tags = verbs.tag === null ? [] : (mirror?.list<TagEntity>("tag") ?? []);
  return { tags, canTag: tags.length > 0 || verbs.createTag !== null };
}

const noWatch = () => () => {};
const noAnswerHint = () => false;

function useAnswerHint(card: ActionBarProps["card"], active: boolean): boolean {
  return useSyncExternalStore(
    active ? (card?.watchAnswerKey ?? noWatch) : noWatch,
    () => card === undefined || (active && card.canAnswerKey?.(card.letter.id) !== false),
    noAnswerHint,
  );
}

function menuState(verb: Placed, menu: string | null, screening: boolean, close: string | undefined): Placed {
  if (!verb.opens) return verb;
  return {
    ...verb,
    expanded: menu === verb.id || (verb.id === "place" && screening),
    closeLabel: menu === verb.id ? close : undefined,
  };
}

function useActionBar({
  verbs,
  room = "desktop",
  keys,
  card,
  reply,
  run = null,
  focus = false,
  showPanel = true,
  canAnswerFromPanel = showPanel,
  conversation = false,
  replyToNewest,
  outgoingLetters,
  onScreen,
  onScreenKey,
  screeningDialog,
  onCalendar,
  sender = null,
}: ActionBarProps) {
  const t = useText("reader");
  const showsOutgoingReply = useHasOutgoingReply(outgoingLetters ?? []);
  /* Where the thread draws a send as a message of its own, that message says it: no second word beside the panel. */
  const words = actionWords(t, useText("message"), replyToNewest);
  const screening = useText("screening");
  const shortcuts = useText("shortcuts");
  /* What did not fit the panel: offered first behind More, in the panel's order. */
  const [folded, setFolded] = useState<readonly string[]>([]);
  /* The panel's wrapper: the read rule's stop (`data-read-stop`). */
  const stop = useRef<HTMLDivElement | null>(null);
  const menus = useActionMenu(stop, verbs, onScreenKey);
  const { menu, toggle, byKey } = menus;
  const { more, catchMoreRepeat } = useReaderMore(room, menu, words.more, toggle("more"));
  const catchSendRepeat = useSendRepeatGuard(reply !== null);
  /* The account's resurface hour and its writer, as the shell handed them to the room. */
  const hour = useResurfaceTime();
  const { tags, canTag } = useAvailableTags(verbs);
  const cardKeys = card?.keysHere === true && reply === null;
  const hintsActive = card === undefined ? keys != null : cardKeys;
  const canHintAnswer = useAnswerHint(card, cardKeys && canAnswerFromPanel);
  const hints = usePanelHints(verbs.readSlot, hintsActive, canHintAnswer);
  const calendarAction = useCalendarVerb(reply === null && run === null ? onCalendar : undefined);
  const touchClose = room === "phone" ? screening("closeGroup") : undefined;
  const place = usePlaceMenu(sender, onScreen, room === "phone");
  const all = panelVerbs(
    t,
    words,
    useText("ohbox"),
    verbs,
    canTag,
    toggle,
    room,
    hints,
    conversation,
    onScreen
      ? { label: screening("action"), dialog: screeningDialog, onPress: onScreen, place: place?.trigger }
      : undefined,
  ).map((verb) => menuState(verb, menu, screeningDialog?.open === true, touchClose));
  const groups = usePillGroups(
    Boolean(place && showPanel && !reply && !run),
    room === "phone",
    menus,
    onScreen,
  );
  const replyItems = reply && card ? [...reply, ...all.filter((v) => v.id === "later")] : reply;
  const behind = [
    ...(replyItems?.filter((verb) => folded.includes(verb.id)) ?? []),
    ...behindMore(all, folded, reply !== null, card !== undefined),
  ];
  usePanelKeyboard({
    card,
    cardKeys,
    byKey,
    showPanel: canAnswerFromPanel,
    keys,
    verbs,
    stop,
    focus,
    replying: reply !== null,
    screeningLabel: place ? screening("routeKey") : onScreenKey ? shortcuts("screen") : undefined,
    calendarAction,
    tagLabel: canTag && reply === null && run === null ? words.tag : undefined,
  });
  const closeLabel = place && menu === "more" ? touchClose : undefined;
  const apart = verbs.done && room === "phone";
  return {
    stop,
    groups,
    catchMoreRepeat,
    catchSendRepeat,
    showPanel,
    waiting: showPanel && verbs.pendingReplyCopy && !showsOutgoingReply,
    t,
    replyPanel:
      run !== null || reply !== null ? { run, reply: replyItems, more, folded, onFold: setFolded } : null,
    panel: {
      label: t("panel"),
      items: all.filter((v) => !v.behind),
      folded,
      onFold: setFolded,
      more: { ...more, closeLabel, apart },
    },
    menus: {
      ...menus,
      phone: room === "phone",
      words,
      hour,
      tags,
      verbs,
      behind,
      separate: reply !== null,
      calendarAction,
      confirm: !menus.trashAcknowledged,
      place: place?.menu,
    },
  };
}

export function ActionBar(props: ActionBarProps) {
  const bar = useActionBar(props);
  return (
    <div
      className="rd-stop"
      data-read-stop={bar.showPanel && !props.inactive ? "" : undefined}
      inert={props.inactive}
      style={props.inactive ? { visibility: "hidden" } : undefined}
      ref={bar.stop}
      {...bar.groups}
      onClickCapture={(event) => {
        bar.groups.onClickCapture?.(event);
        if (event.defaultPrevented) return;
        bar.catchMoreRepeat(event);
        if (!event.defaultPrevented) bar.catchSendRepeat(event);
      }}
    >
      {bar.waiting && (
        <div className="oh-text" role="status" title={bar.t("replyCopyWaiting")}>
          {bar.t("replyCopySending")}
        </div>
      )}
      {bar.showPanel &&
        (bar.replyPanel ? <ReplyPanel {...bar.replyPanel} /> : <ActionPanel {...bar.panel} />)}
      <ActionMenus {...bar.menus} />
    </div>
  );
}

function behindMore(all: readonly Placed[], folded: readonly string[], replying: boolean, card: boolean) {
  if (!replying) return all.filter((verb) => verb.behind || folded.includes(verb.id));
  return all.filter(
    ({ id }) => id !== "reply" && id !== "reply_all" && id !== "forward" && (!card || id !== "later"),
  );
}

function useCalendarVerb(onPress: (() => void) | undefined) {
  const t = useText("reader");
  return onPress ? { label: t("actions.addToCalendar"), onPress } : undefined;
}

/**
 * The panel for one letter where a list draws it in place: the list's visit where it handed one, else the reader's
 * runners through the room's seam. With neither (no visit, and a place whose room is off) nothing is drawn.
 */
export function LetterActions({
  messageId,
  deleteKeyId = messageId,
  canDeleteKey,
  canAnswerKey,
  watchAnswerKey,
  keysHere,
  focus,
  showPanel,
  canAnswerFromPanel,
  room,
  markUnread,
}: {
  messageId: string;
  deleteKeyId?: string;
  canDeleteKey?: (id: string) => boolean;
  canAnswerKey?: (id: string) => boolean;
  watchAnswerKey?: (update: () => void) => () => void;
  keysHere: boolean;
  focus?: boolean;
  showPanel?: boolean;
  canAnswerFromPanel?: boolean;
  room?: PanelRoom;
  markUnread?: (id: string) => void;
}) {
  const { mirror } = useMirror();
  const message = mirror?.get<EngineMessage>("message", messageId) ?? null;
  const visit = useListVisit(messageId);
  const thread = useOpenConversation(
    showPanel !== false && message?.threadId ? messageId : null,
    useOwnGone(),
  );
  const latest = thread.messages.at(-1);
  const reply = useReplyVerbs(messageId, thread.messages);
  const verbs = useVerbs(message, visit, markUnread ? { onMarkUnread: markUnread } : null, latest);
  const otherId = keysHere && deleteKeyId !== messageId ? deleteKeyId : null;
  const other = otherId === null ? null : (mirror?.get<EngineMessage>("message", otherId) ?? null);
  const otherVisit = useListVisit(otherId);
  const otherVerbs = useVerbs(other, otherVisit, null);
  const contact = useRowContact();
  if (message === null || verbs.idle) return null;
  const onScreen = contact.screen(message);
  const deleteTarget =
    otherId === null
      ? { letter: message, verbs, canDeleteKey }
      : other !== null && !otherVerbs.idle
        ? { letter: other, verbs: otherVerbs, canDeleteKey }
        : null;
  return (
    <>
      <ActionBar
        key={messageId}
        sender={message}
        onScreen={onScreen}
        verbs={verbs}
        card={{ letter: message, keysHere, deleteTarget, canAnswerKey, watchAnswerKey }}
        reply={reply}
        focus={focus}
        showPanel={showPanel}
        canAnswerFromPanel={canAnswerFromPanel}
        room={room}
      />
      {contact.card}
    </>
  );
}

/**
 * When a reply's verbs give the panel back (it was sent, discarded or closed) and the press that did it took the
 * keyboard with it, the keyboard goes to the letter's Reply: the verb that opened it, standing where it stood.
 */
function useKeyboardBack(replying: boolean, stop: RefObject<HTMLDivElement | null>): void {
  const was = useRef(replying);
  useLayoutEffect(() => {
    const back = was.current && !replying;
    was.current = replying;
    const panel = stop.current;
    if (!back || panel === null) return;
    const page = panel.ownerDocument;
    const at = page.activeElement;
    if (at !== null && at !== page.body && at.isConnected) return;
    const verb =
      panel.querySelector<HTMLButtonElement>('button[data-id="reply"]:not([hidden])') ??
      panel.querySelector<HTMLButtonElement>("button:not([hidden])");
    /* No scroll of the column: scroll-to-read would count one under a resting pointer as the person's. */
    verb?.focus({ preventScroll: true });
  }, [replying, stop]);
}

function usePanelKeyboard({
  card,
  cardKeys,
  byKey,
  showPanel,
  keys,
  verbs,
  stop,
  focus,
  replying,
  screeningLabel,
  calendarAction,
  tagLabel,
}: Pick<ActionBarProps, "card" | "keys" | "verbs"> & {
  cardKeys: boolean;
  byKey: (which: PanelMenu) => void;
  showPanel: boolean;
  stop: RefObject<HTMLDivElement | null>;
  focus: boolean;
  replying: boolean;
  screeningLabel: string | undefined;
  calendarAction?: { label: string; onPress: () => void };
  tagLabel: string | undefined;
}): void {
  const ohboxReader = useContext(FrameContext)?.api.route.place === "ohbox";
  const readerFocused = useZoneIs("reader");
  const scopedTag = !ohboxReader || readerFocused ? tagLabel : undefined;
  useCardKeys(
    cardKeys,
    card
      ? {
          letter: card.letter,
          verbs,
          menu: byKey,
          canAnswerKey: card.canAnswerKey,
          screeningLabel,
          tagLabel: scopedTag,
        }
      : null,
    card?.deleteTarget ?? null,
    showPanel,
  );
  useReaderKeys(cardKeys && verbs.readSlot !== null, { verbs, visit: null });
  useLetterKeys(
    keys != null,
    keys == null
      ? null
      : {
          letter: keys,
          verbs,
          menu: byKey,
          screeningLabel: screeningLabel,
          calendarAction,
          tagLabel: scopedTag,
        },
  );
  useKeyboardBack(replying, stop);
  useLayoutEffect(() => {
    if (focus)
      stop.current
        ?.querySelector<HTMLElement>('[role="toolbar"] button:not(:disabled)')
        ?.focus({ preventScroll: true });
  }, [focus, stop]);
}
