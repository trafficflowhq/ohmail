/**
 * ONE ROW OF THE OHBOX: the kit's row, said from the model (who waits, whether it is open, Done) and from the shell's
 * words (names, times, tags). A step of the cursor draws again the row it goes to and the row it leaves, and no other:
 * a row is held while what it draws of the model stands. Its actions read the model committed by the group.
 */
import { memo, useCallback, useSyncExternalStore, type RefObject } from "react";
import type { EngineMessage } from "@ohmail/wire";
import type { OhboxRow, ThreadMark } from "@ohmail/client-engine";
import { useWalkedSquares, type OhboxListModel } from "@ohmail/app-logic/ohbox";
import { claimFact, senderCheckSentence } from "@ohmail/app-logic/screener";
import { receivedMailboxIds } from "@ohmail/app-logic/ohbox/people";
import { Tag } from "@ohmail/ui/base";
import { ReadSquares, Row, type SquareKind } from "@ohmail/ui/mail";
import type { useHeldRowRoutes } from "../reader/contact/route-sender.js";
import { useMailboxWord } from "../frame/room.js";
import { useLocale, useText } from "../text/index.js";
import { useRowMenuHold } from "../place-list/MailRowMenu.js";
import { useRowSwipe } from "../touch/index.js";
import type { OhboxBeside } from "./beside.js";
import { ohboxRowSides } from "./row-sides.js";
import { rowList, rowPeople, spokenOf } from "./row-words.js";
import { useSquaresRun } from "./squares-run.js";

const SQUARE: Record<ThreadMark, SquareKind> = { read: "seen", unread: "unseen", mine: "own" };

export interface OhboxRowItemProps {
  newestFirst: boolean;
  /** How the list draws its rows: the receiving mailbox named. */
  look: { mailboxChip: boolean };
  model: OhboxListModel;
  committedModel: RefObject<OhboxListModel>;
  beside: OhboxBeside;
  row: OhboxRow;
  index: number | undefined;
  place?: { at: number; of: number };
  /** The row is the list's tab stop: it is open, or its key is the stop's answer. */
  stop: boolean;
  /** The group's name and this row's one-based place, spoken after the pick verb so alike rows tell apart. */
  pickPosition: string;
  /** A row's menu asked for, the same function for every row. */
  onMenu: (row: OhboxRow, ...at: Parameters<NonNullable<Parameters<typeof Row>[0]["onMenu"]>>) => void;
  onContact?: (letter: EngineMessage, anchor: HTMLElement) => void;
  /** The places a row sends its sender to, and whether this host routes at all; the same function for every row. */
  routes: ReturnType<typeof useHeldRowRoutes>;
  /** A row's letter opened in a window of its own; the same function for every row. */
  windowOf: (id: string) => (() => void) | undefined;
  words: ReturnType<typeof useText>;
}

/* Windowed rows remount as they enter the slice. Format a letter's date once for each time view. */
type Stamp = OhboxBeside["words"]["stamp"];
const stamps = new WeakMap<Stamp, WeakMap<EngineMessage, ReturnType<Stamp>>>();

function rowStamp(format: Stamp, message: EngineMessage): ReturnType<Stamp> {
  let byMessage = stamps.get(format);
  if (!byMessage) {
    byMessage = new WeakMap();
    stamps.set(format, byMessage);
  }
  const saved = byMessage.get(message);
  if (saved) return saved;
  const stamp = format(message);
  byMessage.set(message, stamp);
  return stamp;
}

function squaresOnRow(
  marks: readonly (keyof typeof SQUARE)[] | null | undefined,
  run: ReturnType<typeof useSquaresRun>,
  walked: { here?: number | null; jump?: (at: number) => void } | null | undefined,
  label: string | null,
) {
  if (!marks || run === null) return undefined;
  return (
    <ReadSquares
      squares={marks.map((mark) => SQUARE[mark])}
      here={walked?.here ?? undefined}
      onJump={walked?.jump}
      run={run}
      axis="row"
      label={label ?? ""}
    />
  );
}

/** The row says the order its squares stand in: newest first when the newest is on top, else oldest first. */
function marksWordsOf(
  marks: readonly (keyof typeof SQUARE)[] | null | undefined,
  newestFirst: boolean,
  t: OhboxRowItemProps["words"],
): string | null {
  if (!marks) return null;
  const unread = marks.filter((k) => k === "unread").length;
  return t(newestFirst ? "row.marksNewest" : "row.marks", { count: marks.length, unread });
}

/** A row's chip names two mailboxes; more are a count after them. */
const CHIP_MAILBOXES = 2;

function useDelivery(
  members: readonly EngineMessage[],
  locale: string,
  t: OhboxRowItemProps["words"],
  chip: boolean,
) {
  const mailboxWord = useMailboxWord();
  const ids = [...receivedMailboxIds(members)];
  const said = (form: "short" | "chip") =>
    ids.map((id) => mailboxWord(id, form)).filter((label): label is string => label !== null);
  const delivered = said("short");
  const delivery = delivered.length
    ? t("row.delivery", {
        mailboxes: rowList(locale, delivered),
      })
    : null;
  const chips = chip ? said("chip") : [];
  const more = chips.length - CHIP_MAILBOXES;
  const label = [...chips.slice(0, CHIP_MAILBOXES), ...(more > 0 ? [`+${more}`] : [])].join(" ");
  const mailbox = chips.length && delivery ? { label, title: delivery } : undefined;
  return { delivery, mailbox };
}

/** An answered conversation still holds the letter it answers: its sender and its turn stay the row's to press. */
const receives = (words: OhboxBeside["words"], row: OhboxRow): boolean => !words.sentTo(row.openTarget);

export const OhboxRowItem = memo(function OhboxRowItem({
  model,
  committedModel,
  newestFirst,
  look,
  beside,
  row,
  index,
  place,
  stop,
  pickPosition,
  onMenu,
  onContact,
  routes: { routesOf },
  windowOf,
  words: t,
}: OhboxRowItemProps) {
  const menu: NonNullable<Parameters<typeof Row>[0]["onMenu"]> = (at, anchor) => onMenu(row, at, anchor);
  const { picked, actions } = rowActions({ model, committedModel, row, beside, words: t, pickPosition });
  const hold = useRowMenuHold(menu, actions.selection);
  const screening = useText("screening");
  const w = beside.words;
  const locale = useLocale();
  const face = row.face;
  const senderCheck = useSenderCheckChip(face);
  const single = row.members.length === 1;
  const sent = single || row.unreadCount === 0 ? w.sentTo(face) : null;
  const { who, people, everybody, sentAddress } = rowPeople(
    model.groupVoices(row),
    model.groupPeople(row),
    row,
    w,
    sent,
    t("row.you"),
    locale,
  );
  const { delivery, mailbox } = useDelivery(row.members, locale, t, look.mailboxChip);
  const subject = model.subjectOf(row);
  const unread = model.rowUnread(row);
  const own = model.marksOf(row);
  const walked = useWalkedSquares(
    {
      walk: model.walk,
      conversationOf: model.conversationOf,
      stripOpen: (target) => committedModel.current.stripOpen(target),
    },
    row,
    own,
    newestFirst,
  );
  const marks = walked?.marks ?? (newestFirst && own ? [...own].reverse() : own);
  const run = useSquaresRun(marks?.length ?? 0, walked?.here ?? -1, newestFirst);
  const marksWords = marksWordsOf(marks, newestFirst, t);
  const file = row.members.some((m) => m.hasAttachments) ? t("row.file") : null;
  const stamp = rowStamp(w.stamp, face);
  const tag = w.tag(row.openTarget);
  const { open, takesTab } = useOpenRow(model, row, stop);
  const routes = routesOf(
    receives(w, row) && !model.picked.size ? row.openTarget : null,
    onContact ? (at) => onContact(row.openTarget, at) : undefined,
  );
  const swipe = useRowSwipe(row.openTarget.id, {
    ...ohboxRowSides(committedModel, row, t, unread, routes?.right),
    tray: routes?.tray,
  });
  return (
    <Row
      messageId={row.openTarget.id}
      who={who.who}
      address={sent === null ? who.address : sentAddress}
      senderCheck={senderCheck}
      mailbox={mailbox}
      people={people}
      peopleMore={everybody.more > 0 ? `+${everybody.more}` : undefined}
      peopleLabel={
        everybody.names === null
          ? undefined
          : t("row.people", { count: everybody.count, names: everybody.names })
      }
      subject={subject}
      preview={face.protected ? t("protectedPreview") : face.snippet}
      {...{ when: stamp.when, whenTitle: stamp.title, whenExpanded: stamp.expanded }}
      onWhen={beside.flipTime}
      file={file ?? undefined}
      squares={squaresOnRow(marks, run, walked, marksWords)}
      tag={tag ? <Tag hue={tag.hue}>{tag.name}</Tag> : undefined}
      unread={unread}
      open={open}
      located={beside.located != null && row.members.some((m) => m.id === beside.located)}
      picked={picked === true}
      {...actions}
      places={routes?.places}
      onDoubleOpen={windowOf(row.openTarget.id)}
      onMenu={menu}
      menuHint={onContact && receives(w, row) ? screening("rowMenuHint") : undefined}
      hold={hold}
      swipe={swipe}
      listing={{
        name: subject ? `${who.names}: ${subject}` : who.names,
        spoken: spokenOf({
          when: stamp.spoken,
          unread: unread ? t("row.unread") : t("row.read"),
          marks: marksWords,
          file,
          identity: [senderCheck?.title, delivery, tag?.name].filter(Boolean).join(" · "),
        }),
        selected: picked ?? open,
        place,
        stop: takesTab,
      }}
      mark={{
        id: row.openTarget.id,
        ids: row.members.length > 1 ? row.members.map((m) => m.id) : undefined,
        index,
        unseen: unread,
      }}
    />
  );
}, sameRow);

function rowActions({
  model,
  committedModel,
  row,
  beside,
  words: t,
  pickPosition,
}: Pick<OhboxRowItemProps, "model" | "committedModel" | "row" | "beside" | "words" | "pickPosition">) {
  const picked = model.pickState(row.members.every((m) => model.picked.has(m.id)));
  const actions: Pick<Parameters<typeof Row>[0], "turn" | "onOpen" | "onKeyboardOpen" | "selection"> = {
    turn: rowTurn(committedModel, row, model.doneOffered(row), receives(beside.words, row), t),
    onOpen: () => committedModel.current.pressRow(row),
    onKeyboardOpen: () => committedModel.current.pressRow(row, true),
    selection: {
      label: t("keyPick") + " · " + pickPosition,
      active: picked !== undefined,
      onPress: (extend) => {
        const { extendPickTo, togglePick } = committedModel.current;
        (extend ? extendPickTo : togglePick)(row.openTarget.id);
      },
    },
  };
  return { picked, actions };
}

/** Done while the row waits, Mark unread once it is read. One's own sent letter alone was never unread. */
function rowTurn(
  model: RefObject<OhboxListModel>,
  row: OhboxRow,
  done: boolean,
  received: boolean,
  t: OhboxRowItemProps["words"],
): Parameters<typeof Row>[0]["turn"] {
  if (done)
    return {
      label: t("actionDone"),
      tip: row.members.length > 1 ? t("turnDoneAll", { count: row.unreadCount }) : t("turnDone"),
      icon: "check",
      onPress: () => model.current.doneRow(row),
    };
  if (!received) return undefined;
  return {
    label: t("actionMarkUnread"),
    tip: t("turnUnread"),
    icon: "unread",
    onPress: () => model.current.markRowUnread(row),
  };
}

/** What a row draws of the model: the row is drawn again when one of these moves, and not otherwise. */
function drawsOf(model: OhboxListModel, row: OhboxRow): readonly unknown[] {
  return [
    model.rowOpen(row),
    model.rowUnread(row),
    model.doneOffered(row),
    model.subjectOf(row),
    model.pickState(row.members.every((m) => model.picked.has(m.id))),
    model.picked.size === 0,
    model.staged,
    model.walk,
    model.conversationOf,
    model.groupPeople,
    ...(model.marksOf(row) ?? []),
  ];
}

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

const locatedOn = ({ beside, row }: OhboxRowItemProps): boolean =>
  beside.located != null && row.members.some((m) => m.id === beside.located);

/** The row draws the same: its own props, the words and the time's press beside it, and what it draws of the model. */
function sameRow(a: OhboxRowItemProps, b: OhboxRowItemProps): boolean {
  return (
    a.row === b.row &&
    a.committedModel === b.committedModel &&
    a.index === b.index &&
    a.stop === b.stop &&
    a.pickPosition === b.pickPosition &&
    a.newestFirst === b.newestFirst &&
    a.look.mailboxChip === b.look.mailboxChip &&
    a.place?.at === b.place?.at &&
    a.place?.of === b.place?.of &&
    a.onMenu === b.onMenu &&
    a.onContact === b.onContact &&
    a.routes.routesOf === b.routes.routesOf &&
    a.routes.routable === b.routes.routable &&
    a.windowOf === b.windowOf &&
    a.words === b.words &&
    a.beside.words === b.beside.words &&
    a.beside.flipTime === b.beside.flipTime &&
    locatedOn(a) === locatedOn(b) &&
    (a.model === b.model || sameList(drawsOf(a.model, a.row), drawsOf(b.model, b.row)))
  );
}

/**
 * The row is the cursor's ahead of the selection (a press or a step its letter has not followed yet), or it is the
 * row the cursor left (the open one, or the list's `stop` where none is open); null for every other row, and for every
 * row while no cursor is staged. Only the rows whose answer turns are drawn again.
 */
function useStagedOpen(model: OhboxListModel, row: OhboxRow, stop: boolean): boolean | null {
  const staged = model.staged;
  const read = useCallback((): boolean | null => {
    const id = staged.read();
    if (id === null) return null;
    if (row.openTarget.id === id || row.members.some((m) => m.id === id)) return true;
    return model.rowOpen(row) || stop ? false : null;
  }, [staged, model, row, stop]);
  return useSyncExternalStore(staged.subscribe, read, read);
}

/** Whether the row is drawn as the open one, and whether it takes Tab: a row the cursor left gives up both. */
function useOpenRow(model: OhboxListModel, row: OhboxRow, stop: boolean) {
  const staged = useStagedOpen(model, row, stop);
  const open = staged ?? model.rowOpen(row);
  return { open, takesTab: staged ?? (open || stop) };
}

function useSenderCheckChip(face: EngineMessage) {
  const screener = useText("screener");
  const claim = claimFact(face);
  return claim?.reason === "impersonation"
    ? {
        label: screener("senderCheck.chip", { brand: claim.brand }),
        title: senderCheckSentence(screener, claim),
      }
    : undefined;
}
