import { useWritingIfMounted } from "../write/above.js";
import { useLandingRowKey } from "@ohmail/app-logic/writing/writing-of";
/**
 * ONE GROUP OF THE OHBOX: its heading and its rows, as options of one listbox. Each row is the kit's row; what it
 * says comes from the model (who waits, whether it is open, Done) and from the shell's words (names, times, tags).
 */
import { useMessageWindow } from "../frame/windows.js";
import { useContext, useState } from "react";
import { readThreadOrder } from "../reader/thread-order.js";
import { readMailboxChip } from "./mailbox-chip.js";
import { Contact } from "../reader/contact/Screening.js";
import type { EngineMessage } from "@ohmail/wire";
import type { OhboxRow, ThreadMark } from "@ohmail/client-engine";
import { useWalkedSquares, type OhboxListModel } from "@ohmail/app-logic/ohbox";
import { claimFact, senderCheckSentence } from "@ohmail/app-logic/screener";
import { Tag } from "@ohmail/ui/base";
import { GroupHeading, ReadSquares, Row, Rows, type SquareKind } from "@ohmail/ui/mail";
import { useMailboxWord } from "../frame/room.js";
import { FrameContext } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import type { ContactOf } from "../reader/contact/Contact.js";
import { useLocale, useText } from "../text/index.js";
import { useRowSwipe } from "../touch/index.js";
import type { OhboxBeside } from "./beside.js";
import { OhboxRowMenu } from "./OhboxRowMenu.js";
import { ohboxRowSides } from "./row-sides.js";
import { peopleOf, spokenOf } from "./row-words.js";
import { receivedMailboxIds, whoOf, type RowWho } from "@ohmail/app-logic/ohbox/people";
import { useSquaresRun } from "./squares-run.js";

export interface OhboxGroupProps {
  model: OhboxListModel;
  beside: OhboxBeside;
  displayOnly?: boolean;
  /** The group's name, said by its heading and its listbox. */
  name: string;
  counts?: boolean;
  /** Every row of the group, for its count and its dot. */
  rows: readonly OhboxRow[];
  /** The rows drawn now: the window's share, or all. */
  from: number;
  to: number;
  /** The window's index of the heading, and of the group's first row. Absent: the group is drawn whole. */
  headingIndex?: number;
  rowBase?: number;
  /** The heading is drawn (the window has reached it). */
  heading: boolean;
}

const SQUARE: Record<ThreadMark, SquareKind> = { read: "seen", unread: "unseen", mine: "own" };

export function OhboxGroup({
  model,
  beside,
  displayOnly = false,
  counts = true,
  name,
  rows,
  from,
  to,
  headingIndex,
  rowBase,
  heading,
}: OhboxGroupProps) {
  const t = useText("ohbox");
  const rowKey = useLandingRowKey(useWritingIfMounted()?.composeLanding);
  const frame = useContext(FrameContext)?.api;
  const host = frame?.host;
  const reader = host?.features.reader;
  const newestFirst = readThreadOrder(host?.session.scope ?? null) === "top";
  const mailboxChip = readMailboxChip(host?.session.scope ?? null);
  const ScreenContact = reader === NONE ? undefined : reader?.Screening;
  const [contact, setContact] = useState<{ person: ContactOf; openId: string | undefined } | null>(null);
  const openId = model.selected?.id;
  const showScreening = (letter: EngineMessage, anchor: HTMLElement) =>
    setContact({
      person: {
        messageId: letter.id,
        slot: `${letter.id} from`,
        name: beside.words.name(letter),
        displayName: letter.from.name,
        onSender: true,
        direct: true,
        address: letter.from.address,
        anchor,
      },
      openId,
    });
  const [menu, setMenu] = useState<{
    row: OhboxRow;
    at: { x: number; y: number };
    anchor: HTMLElement;
  } | null>(null);
  if (displayOnly && contact !== null) setContact(null);
  if (displayOnly && menu !== null) setMenu(null);
  const drawn = rows.slice(from, to);
  const hot = rows.some(model.rowUnread);
  return (
    <>
      {heading ? (
        <div className="ob-heading" data-index={headingIndex}>
          <GroupHeading count={counts ? String(rows.length) : undefined} hot={hot}>
            {name}
          </GroupHeading>
        </div>
      ) : null}
      {drawn.length > 0 ? (
        <Rows label={name} many>
          {drawn.map((row, k) => (
            <OhboxRowItem
              key={rowKey(row.key)}
              model={model}
              newestFirst={newestFirst}
              beside={beside}
              look={{ squaresBelow: frame?.plan.device === "fold", mailboxChip }}
              row={row}
              index={rowBase === undefined ? undefined : rowBase + from + k}
              place={counts ? { at: from + k + 1, of: rows.length } : undefined}
              onMenu={(at, anchor) => setMenu({ row, at, anchor })}
              onContact={ScreenContact && model.picked.size === 0 ? showScreening : undefined}
              words={t}
            />
          ))}
        </Rows>
      ) : null}
      {!displayOnly &&
      contact &&
      ScreenContact &&
      contact.openId === openId &&
      model.picked.size === 0 &&
      contact.person.anchor.isConnected ? (
        <Contact person={contact.person} onClose={() => setContact(null)} />
      ) : null}
      {!displayOnly && menu?.anchor.isConnected ? (
        <OhboxRowMenu
          model={model}
          row={menu.row}
          at={menu.at}
          anchor={menu.anchor.querySelector<HTMLElement>('[role="option"]') ?? menu.anchor}
          onClose={() => setMenu(null)}
          onScreen={
            ScreenContact && model.picked.size === 0 && !beside.words.sentTo(menu.row.openTarget)
              ? () => showScreening(menu.row.openTarget, menu.anchor)
              : undefined
          }
          onAsk={beside.askRow}
          canDelete={beside.canDelete?.(menu.row.openTarget.id) === true}
        />
      ) : null}
    </>
  );
}

/** One mailbox written two ways is one person: an address is compared without its case. */
const sameAddress = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

interface OhboxRowItemProps {
  newestFirst: boolean;
  /** How the list draws its rows: the squares beside the preview, and the receiving mailbox named. */
  look: { squaresBelow: boolean; mailboxChip: boolean };
  model: OhboxListModel;
  beside: OhboxBeside;
  row: OhboxRow;
  index: number | undefined;
  place?: { at: number; of: number };
  onMenu: NonNullable<Parameters<typeof Row>[0]["onMenu"]>;
  onContact?: (letter: EngineMessage, anchor: HTMLElement) => void;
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
        mailboxes: delivered.length === 1 ? delivered[0]! : new Intl.ListFormat(locale).format(delivered),
      })
    : null;
  const chips = chip ? said("chip") : [];
  const more = chips.length - CHIP_MAILBOXES;
  const label = [...chips.slice(0, CHIP_MAILBOXES), ...(more > 0 ? [`+${more}`] : [])].join(" ");
  const mailbox = chips.length && delivery ? { label, title: delivery } : undefined;
  return { delivery, mailbox };
}

function OhboxRowItem({
  model,
  newestFirst,
  look,
  beside,
  row,
  index,
  place,
  onMenu,
  onContact,
  words: t,
}: OhboxRowItemProps) {
  const w = beside.words;
  const locale = useLocale();
  const screening = useText("screening");
  const face = row.face;
  const senderCheck = useSenderCheckChip(face);
  const single = row.members.length === 1;
  const sent = single || row.unreadCount === 0 ? w.sentTo(face) : null;
  const voices = model.groupVoices(row);
  const who = whoOf(voices, w.name, w.address, sent);
  const all = model.groupPeople(row);
  const to = sent !== null ? face.to[0] : undefined;
  const lead =
    to === undefined ? -1 : all.findIndex((p) => !p.you && sameAddress(p.letter.from.address, to.address));
  const ordered = lead > 0 ? [all[lead]!, ...all.slice(0, lead), ...all.slice(lead + 1)] : all;
  const everybody = peopleOf(ordered, w.name, t("row.you"), locale);
  const alone = to !== undefined && everybody.count === 1 ? to : undefined;
  const people =
    alone === undefined ? everybody.people : [{ name: alone.name ?? alone.address, address: alone.address }];
  /* "Me → name" stands for the one it went to: where they wrote in the conversation, their name and address open
     their screening as a sender's do, from the newest letter they wrote. */
  const answered = lead >= 0 ? all[lead]!.letter : undefined;
  const contactWho =
    answered === undefined
      ? who
      : { ...who, byline: [{ letter: answered, name: w.name(answered), text: who.who }] };
  /* "Me → name" says the one it went to by address too, as a sender's row does; not for several. */
  const sentAddress = to?.name && face.to.length === 1 ? w.mailbox(to.address) : undefined;
  const { delivery, mailbox } = useDelivery(row.members, locale, t, look.mailboxChip);
  const subject = model.subjectOf(row);
  const unread = model.rowUnread(row);
  const own = model.marksOf(row);
  const walked = useWalkedSquares(model, row, own, newestFirst);
  const marks = walked?.marks ?? (newestFirst && own ? [...own].reverse() : own);
  const run = useSquaresRun(marks?.length ?? 0, walked?.here ?? -1);
  const unreadMarks = marks ? marks.filter((k) => k === "unread").length : 0;
  const marksWords = marks ? t("row.marks", { count: marks.length, unread: unreadMarks }) : null;
  const file = row.members.some((m) => m.hasAttachments) ? t("row.file") : null;
  const stamp = rowStamp(w.stamp, face);
  const tag = w.tag(row.openTarget);
  const picked = model.pickState(row.members.every((m) => model.picked.has(m.id)));
  const open = model.rowOpen(row);
  const windows = useMessageWindow(row.openTarget.id);
  const swipe = useRowSwipe(row.openTarget.id, ohboxRowSides(model, row, t));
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
      squaresBelow={look.squaresBelow}
      squares={squaresOnRow(marks, run, walked, marksWords)}
      tag={tag ? <Tag hue={tag.hue}>{tag.name}</Tag> : undefined}
      unread={unread}
      open={open}
      located={beside.located != null && row.members.some((m) => m.id === beside.located)}
      picked={picked === true}
      quick={
        model.doneOffered(row)
          ? { label: t("actionDone"), icon: "check", onPress: () => model.doneRow(row) }
          : undefined
      }
      onOpen={() => model.pressRow(row)}
      onDoubleOpen={windows?.onPress}
      onKeyboardOpen={() => model.pressRow(row, true)}
      selection={{
        label: t("keyPick"),
        active: picked !== undefined,
        onPress: (extend) => (extend ? model.pickRangeTo : model.togglePick)(row.openTarget.id),
      }}
      onMenu={onMenu}
      {...rowContact(contactWho, onContact, (sender) => screening("openFor", { sender }))}
      swipe={swipe}
      listing={{
        name: `${who.names}: ${subject}`,
        spoken: spokenOf({
          when: stamp.spoken,
          unread: unread ? t("row.unread") : t("row.read"),
          marks: marksWords,
          file,
          identity: [senderCheck?.title, delivery].filter(Boolean).join(" · "),
        }),
        selected: picked ?? open,
        place,
        stop: open,
      }}
      mark={{
        id: row.openTarget.id,
        ids: row.members.length > 1 ? row.members.map((m) => m.id) : undefined,
        index,
        unseen: unread,
      }}
    />
  );
}

function rowContact(who: RowWho, open: OhboxRowItemProps["onContact"], label: (name: string) => string) {
  if (!open) return {};
  const addressSource = who.byline.length === 1 ? who.byline[0]?.letter : undefined;
  return {
    nameActions: who.byline.map(({ letter, name, text }) => ({
      id: letter.id,
      text,
      label: label(name),
      onPress: (anchor: HTMLElement) => open(letter, anchor),
    })),
    addressAction: addressSource ? (anchor: HTMLElement) => open(addressSource, anchor) : undefined,
  };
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
