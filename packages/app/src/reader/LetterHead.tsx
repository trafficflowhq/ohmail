import type { EngineMessage } from "@ohmail/wire";
import { useContext, useId, useState, type ReactNode } from "react";
import { type Point } from "@ohmail/ui/base";
import { BlockedImages, type HeadPerson, type MessageHeadProps } from "@ohmail/ui/mail";
import {
  awayAnswerStamp,
  distinctDeliveryLabel,
  headStamp,
  isForwardedByUs,
  letterStampInstant,
  placeOfFolder,
  readerZone,
} from "@ohmail/app-logic/reader";
import { sharedFileService, senderCheckFact } from "@ohmail/app-logic/screener";
import { headSenderCheck } from "./head-sender-check.js";
import { firstNames, whole } from "./head-names.js";
import { protectionMark } from "./head-protection-mark.js";
import { forwardedToNames, recipientRows, type RecipientRows } from "@ohmail/app-logic/text/format";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { readerName as nameOf } from "./conversation-people.js";
import { useFrame } from "../frame/commands.js";
import { useMailboxName, useMailboxWord, useOwnAddresses } from "../frame/room.js";
import { DeliveryLabel } from "../place-list/DeliveryLabel.js";
import { usePlaceLabel } from "../place-list/own.js";
import { useLocale, useText, useTimeZone, type Text } from "../text/index.js";
import { LetterDay } from "./use-today.js";
import { LetterMenu } from "./actions/LetterMenu.js";
import type { ContactOf } from "./contact/Contact.js";
import type { LetterControl, LetterDetailsState, LetterNotice } from "./ports.js";

const CARD_RECIPIENT_CHIPS = 2;

/** The folded reader's spoken list says each shown name with its field: a blind copy keeps its label. */
const spokenFieldOf = (p: { fieldLabel?: string; spokenField?: string }) => p.spokenField ?? p.fieldLabel;
const spokenName = (field: string, p: HeadPerson): string =>
  spokenFieldOf(p) && spokenFieldOf(p) !== field ? `${spokenFieldOf(p)} ${p.name}` : p.name;
const spokenNames = (field: string, shown: readonly HeadPerson[]) =>
  shown.map((p) => spokenName(field, p)).join(", ");
/** Everybody who wrote it: a joint letter names several, and shows them all. */
const authorsOf = (message: EngineMessage) => message.authors ?? [message.from];

export interface LetterHeadProps {
  detailsState?: LetterDetailsState;
  message: EngineMessage;
  unread: boolean;
  notice: LetterNotice | null;
  pictures?: LetterControl;
  copy: string | null;
  codeAction?: ReactNode;
  narrow: boolean;
  onPerson: (person: ContactOf) => void;
  card: string | null;
  preview?: boolean;
  pending?: boolean;
  sendControls?: ReactNode;
  markUnread?: (id: string) => void;
  selection?: MessageHeadProps["selection"];
  streamCard?: "open";
}

/**
 * Who wrote it, to whom and when; every name opens the contact card; what the body kept out, as its chip; what the
 * shell says of its copy in Sent, as a note under the recipients.
 */
export function useLetterHeadPresentation(props: LetterHeadProps) {
  const { message, unread, notice, card, preview = false, streamCard } = props;
  const {
    t,
    tm,
    place,
    delivery,
    noticeOpen,
    setNoticeOpen,
    full,
    setFull,
    details,
    setDetails,
    menu,
    setMenu,
    senderCard,
    mine,
    person,
    forwardTo,
    groups,
    stamp,
    marks,
    screener,
    identity,
    detailName,
    recipientName,
    lines,
  } = useLetterHead(props);
  // A folded phone card is a list item. Its row owns the sender text and context menu.
  const listSender = preview && Boolean(props.selection);
  const hasMenu = !preview || props.markUnread !== undefined;
  const authors = authorsOf(message);
  const mineSender = props.pending || (authors.length === 1 && mine(message.from.address));
  const head: Omit<MessageHeadProps, "stamp"> = {
    preview: preview,
    state: props.sendControls,
    staticMetadata: props.pending || listSender ? true : undefined,
    selection: props.selection,
    sender: {
      name: authors.map(nameOf).join(", "),
      address: message.from.address,
      displayAddress: authors.map((author) => displayAddress(author.address)).join(", "),
      printed: mineSender ? t("head.youSender") : undefined,
      expanded: card === `${message.id} from`,
      controls: senderCard,
      onPress: props.pending || listSender ? undefined : person(message.from, `${message.id} from`),
    },
    audience: forwardTo === null ? undefined : tm("forwardedTo", { name: forwardTo }),
    unread: unread,
    senderCheck: headSenderCheck(screener, identity, sharedFileService(message)),
    amount: streamCard || (preview && (place !== "receipts" || message.subject)) ? undefined : message.amount,
    delivery: delivery ? (
      <DeliveryLabel title={tm("deliveredToTitle", { label: delivery })}>
        {tm("deliveredTo", { label: delivery })}
      </DeliveryLabel>
    ) : undefined,
    deliveryOpen: streamCard === "open",
    note: notice ? (
      <BlockedImages
        caption={notice.caption}
        sentence={notice.text}
        describe={preview}
        pictures={props.pictures}
        open={noticeOpen}
        onOpen={() => setNoticeOpen(true)}
        onClose={() => setNoticeOpen(false)}
      />
    ) : undefined,
    menu: hasMenu
      ? {
          label: t("head.menu"),
          disabled: props.pending,
          expanded: menu !== null,
          onPress: (anchor) => setMenu({ anchor }),
          onContext:
            props.pending || listSender
              ? undefined
              : (anchor, returnFocus) => setMenu({ anchor, returnFocus }),
        }
      : undefined,
    to: groups,
    details: {
      label: tm("details"),
      name: details ? tm("detailsHideAria") : detailName,
      allRecipientsName: recipientName,
      max: preview ? CARD_RECIPIENT_CHIPS : 3,
      more: (group, shown) => {
        const count = group.people.length - shown.length;
        return {
          text: tm("moreRecipients", { count }),
          name: tm("moreRecipientsAriaField", {
            field: group.word,
            names: spokenNames(group.word, shown),
            count,
            action: recipientName,
          }),
        };
      },
      open: details,
      onToggle: () => setDetails((d) => !d),
      lines,
    },
    marks: marks,
  };
  return {
    head,
    stamp,
    full,
    setFull,
    menu: hasMenu && menu !== null && (
      <LetterMenu
        message={message}
        anchor={menu.anchor}
        returnFocus={menu.returnFocus}
        onClose={() => setMenu(null)}
        markUnread={props.markUnread}
      />
    ),
  };
}

function useLetterHead(props: LetterHeadProps) {
  const { message, copy, onPerson, card } = props;
  const { preview = false, streamCard, pending, detailsState } = props;
  const t = useText("reader");
  const tm = useText("message");
  const placeLabel = usePlaceLabel();
  const locale = useLocale();
  const timeZone = useTimeZone();
  const own = useOwnAddresses();
  const mailboxWord = useMailboxWord();
  const mailbox = mailboxWord(message.mailboxId);
  const place = placeOfFolder(message.folder);
  const recipients = recipientRows(message, own);
  const delivery =
    (preview || streamCard) && (place === "reads" || place === "receipts")
      ? distinctDeliveryLabel(mailbox, recipients, own)
      : null;
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [full, setFull] = useState(false);
  const localDetails = useState(false);
  const [details, setDetails] = detailsState ?? localDetails;
  const [menu, setMenu] = useState<{ anchor: Element | Point; returnFocus?: HTMLElement } | null>(null);
  const mailboxName = useMailboxName();
  const senderCard = useId();
  const mine = (address: string): boolean => own.some((a) => a.toLowerCase() === address.toLowerCase());
  const name = (p: { name: string | null; address: string }) =>
    mine(p.address) ? mailboxName(p.address) : p.name?.trim() || null;
  const person = (p: { name: string | null; address: string }, slot: string) => (anchor: HTMLElement) => {
    const displayName = name(p);
    onPerson({
      name: displayName ?? displayAddress(p.address),
      displayName,
      address: p.address,
      anchor,
      slot,
      messageId: message.id,
      onSender: p.address.toLowerCase() === message.from.address.toLowerCase(),
      cardId: slot === `${message.id} from` ? senderCard : undefined,
    });
  };
  const forwardTo = isForwardedByUs(message) && message.to?.length ? forwardedToNames(message) : null;
  const compact = useFrame().plan.device !== "desktop" && !preview && !streamCard && !details;
  const groups = recipientGroups(message, recipients, { t, card, preview, pending, name, person, compact });
  /* The mounted panes' clock where one hangs below them: a head left open overnight moves with the day, never by its own. */
  const now = useContext(LetterDay) ?? new Date();
  const stamp = headStamp(letterStampInstant(message), now, readerZone(), locale, {
    yesterday: (time) => t("head.yesterday", { time }),
  });
  const answered = awayAnswerStamp(message, now, timeZone, locale);
  const marks: NonNullable<MessageHeadProps["marks"]>[number][] = [];
  const protection = protectionMark(message.sensitivity, t, props.codeAction);
  if (protection) marks.push(protection);
  if (copy !== null) marks.push({ text: copy });
  if (answered !== null) {
    const label = tm("awayAnswered");
    marks.push({
      text: label,
      ariaLabel: answered.full ? tm("awayAnsweredAria", { whenLong: answered.full }) : label,
      content: answered.when
        ? tm.rich("awayAnsweredAt", {
            label,
            when: answered.when,
            stamp: (chunks: ReactNode) => <span className="oh-messagehead-markwhen">{chunks}</span>,
          })
        : undefined,
    });
  }
  const screener = useText("screener");
  const identity = senderCheckFact(message);
  const hasDate = Boolean(stamp.full);
  const hasFolder = Boolean(message.physicalFolder);
  const detailName =
    hasDate && hasFolder
      ? tm("detailsAria")
      : hasDate
        ? tm("detailsAriaDate")
        : hasFolder
          ? tm("detailsAriaFolder")
          : undefined;
  const recipientName =
    hasDate && hasFolder
      ? tm("moreRecipientsAria")
      : hasDate
        ? tm("moreRecipientsAriaDate")
        : hasFolder
          ? tm("moreRecipientsAriaFolder")
          : tm("moreRecipientsAriaOnly");
  const location = placeLabel(message.physicalFolder ?? message.folder);
  const lines = details
    ? detailLines({ message, bcc: recipients.bcc, location, mailbox, t, date: stamp.full })
    : [];
  return {
    t,
    tm,
    place,
    delivery,
    noticeOpen,
    setNoticeOpen,
    full,
    setFull,
    details,
    setDetails,
    menu,
    setMenu,
    senderCard,
    mine,
    person,
    forwardTo,
    groups,
    stamp,
    marks,
    screener,
    identity,
    detailName,
    recipientName,
    lines,
  };
}

type Person = EngineMessage["from"];

function recipientGroups(
  message: EngineMessage,
  recipients: RecipientRows,
  options: {
    t: Text;
    card: string | null;
    preview: boolean;
    compact: boolean;
    pending?: boolean;
    name: (person: Person) => string | null;
    person: (person: Person, slot: string) => (anchor: HTMLElement) => void;
  },
) {
  const { t, card, preview, pending, name, person, compact } = options;
  // A folded preview can name its own mailbox without exposing an unrelated lone list address.
  const recipientCount = recipients.to.length + recipients.cc.length + recipients.bcc.length;
  const showRecipients =
    !preview ||
    recipientCount > 1 ||
    recipients.to.some((person) => person.me) ||
    recipients.cc.some((person) => person.me) ||
    recipients.bcc.length > 0;
  const short = firstNames([...recipients.to, ...recipients.cc, ...recipients.bcc].map(name));
  const groups = [
    { word: t("head.to"), people: recipients.to, slot: "to" },
    { word: t("head.cc"), people: recipients.cc, slot: "cc" },
    { word: t(compact ? "detail.bcc" : "head.bcc"), people: recipients.bcc, slot: "bcc" },
  ]
    .filter((g) => g.people.length > 0)
    .map((g) => ({
      word: g.word,
      people: g.people.map((p, i) => {
        const slot = `${message.id} ${g.slot} ${i}`;
        const address = displayAddress(p.address);
        const displayName = name(p);
        const label = p.me
          ? compact
            ? t("head.you")
            : t("head.youAt", { address })
          : ((compact ? short(displayName) : displayName) ?? address);
        const field = compact && g.slot === "bcc" ? { fieldLabel: g.word } : { spokenField: g.word };
        if (pending || (preview && recipientCount === 1 && p.me))
          return { name: label, own: p.me, textOnly: true, ...field };
        return {
          name: label,
          own: p.me,
          title: p.me && displayName ? `${displayName} <${p.address}>` : p.address,
          expanded: card === slot,
          onPress: person(p, slot),
          ...field,
        };
      }),
    }));
  // Keep the field order and contact actions. Details restores the separate delivery fields.
  if (compact && groups[0]) {
    const people = groups.flatMap((group) => group.people);
    const own = people.findIndex((person) => person.own);
    if (own >= 3) people.splice(2, 0, ...people.splice(own, 1));
    return [{ word: groups[0].word, people }];
  }
  return showRecipients ? groups : undefined;
}

/* When, who, to whom with every address whole, and where it is: its place, and its mailbox where there are several. */
function detailLines({
  message,
  bcc,
  location,
  mailbox,
  t,
  date,
}: {
  message: EngineMessage;
  bcc: RecipientRows["bcc"];
  location: string;
  mailbox: string | null;
  t: Text;
  date: string;
}) {
  const to = message.to ?? [];
  const cc = message.cc ?? [];
  const inFolder = mailbox ? t("detail.where", { place: location, mailbox }) : location;
  const [writer, own] = [nameOf(message.from), message.from.address];
  return [
    ...(date ? [{ term: t("sent"), value: date }] : []),
    message.authors
      ? { term: t("from"), value: message.authors.map(whole).join(", ") }
      : { term: t("from"), value: writer, note: writer === own ? undefined : own },
    ...(to.length > 0 ? [{ term: t("detail.to"), value: to.map(whole).join(", ") }] : []),
    ...(cc.length > 0 ? [{ term: t("detail.cc"), value: cc.map(whole).join(", ") }] : []),
    ...(bcc.length > 0 ? [{ term: t("detail.bcc"), value: bcc.map(whole).join(", ") }] : []),
    ...(message.physicalFolder ? [{ term: t("detail.in"), value: inFolder }] : []),
  ];
}
