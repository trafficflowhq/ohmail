import { noteRowEntered, rowClickProps, rowEvents, type RowHoldProps } from "./row-clicks.js";
import { useId, type CSSProperties, type ReactNode } from "react";
import { Avatar, Sign } from "../../base/index.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import "./row.css";
import { SelectionCircle, SelectionMark, type CircleSelection } from "./SelectionCircle.js";
import { OwnRoom, RowVerbs } from "./RowVerbs.js";
import { RowFirst } from "./row-first.js";
import { RowSecond, RowWarning } from "./row-second.js";
import { RowPlaceFace, type RowPlace } from "./row-place.js";
import { useKeysFollowStop } from "./row-stop.js";
import { rowSwipe, SwipeActions, type RowSwipe } from "./row-swipe.js";
import { RowTickMark, type RowTick } from "./row-tick.js";

export type { RowPlace } from "./row-place.js";
export type { RowSwipe, RowSwipeVerb } from "./row-swipe.js";
export type { RowTick } from "./row-tick.js";
export { Rows } from "./rows.js";

/** Somebody of a conversation, as the row's circles show them. */
export interface RowPerson {
  name: string;
  address: string;
}

/**
 * A message in a list: what a screen reader names it ("Petra Wyss: Your talk"), what it says
 * after the name ("unread"), whether it is selected, and its place in its group when the list draws only some.
 */
export interface RowListing {
  /** What a screen reader names the button: "Petra Wyss: Your talk is on the programme". */
  name: string;
  /** What it says after the name: "Saturday 09:12, unread". Empty or absent, it says nothing more. */
  spoken?: string;
  /** The current letter, or a picked letter while selecting. */
  selected: boolean;
  /** Its place in its group, "2 of 7", where the list draws only some of its rows. */
  place?: { at: number; of: number };
  /** Whether this row is the list's tab stop. Omit it to keep this row tabbable. */
  stop?: boolean;
}

/** What a list finds its rows by and measures them with: the letter, the letters a folded row holds, its index. */
export interface RowMark {
  /** The letter the row stands for: `data-id`. */
  id: string;
  /** Every letter a folded conversation holds: `data-ids`, none when empty. */
  ids?: readonly string[];
  /** Its index in the list's window: `data-index`, on the row or, where it can be swiped, on its slot. */
  index?: number;
  /** Not seen yet: `data-unseen`, which the seen-on-scroll observer watches for. */
  unseen?: boolean;
}

export interface RowProps {
  hold?: RowHoldProps;
  /** Line one: who the row speaks for, as the app names them ("Giulia, Ben", "To Nadja Lehner"). */
  who: string;
  /** The address after the name. */
  address?: string;
  /** The sender identity chip between the name and address. */
  senderCheck?: { label: string; title: string };
  /** True lets the name yield before its domain. Explicit false lets the address ellipsize beside labels. */
  keepAddressDomain?: boolean;
  /** The circles: who the row leads with, then one other voice. Empty: the row is no person and shows its `sign`. */
  people: readonly RowPerson[];
  /** From three people on, the small circle counts the others: "+2". */
  peopleMore?: string;
  /** Everybody, said to a screen reader and the pointer: "3 people: Giulia, Ben and you". */
  peopleLabel?: string;
  /** The sign of a row that is no person. */
  sign?: IconName;
  /**
   * A section of Settings, not a letter: its name in the ink whether or not it wants the person, its value
   * set off from the detail. Unread: it wants the person, and its sign carries the dot. To a screen reader it
   * is named by `who` alone, its value and detail (line two) are its description, and while `open` it is the
   * current page.
   */
  entry?: boolean;
  /** Line two: what it is about. A node where the app marks what a search found. */
  subject: ReactNode;
  /** The first words of the letter. */
  preview?: string;
  /** Let a long preview wrap instead of using the list's one-line ellipsis. */
  previewWrap?: boolean;
  /** The printed date and the other form shown on hover. */
  when?: string;
  whenTitle?: string;
  whenExpanded?: boolean;
  /** A press on the time: the list turns every time to its other form. The row does not open. */
  onWhen?: () => void;
  /** An amount in place of the time. */
  amount?: string;
  amountSaid?: string;
  /** It carries a file: the paper-clip, by this name. */
  file?: string;
  /** How far the conversation is read: its squares. */
  squares?: ReactNode;
  /** One tag, whole or not there. */
  tag?: ReactNode;
  /** The place the letter is in, as a word. */
  where?: string;
  /** The place stands by the name, in the address's quiet words, and leaves line one's end to the time. */
  whereByName?: boolean;
  /** Whole sender labels before the time, such as "Needs you" or "2 held".
   * When the name needs room, labels drop from the end. */
  labels?: readonly string[];
  /** The subject says the labels already: beside a button of the row's own they give way to the name and the time. */
  labelsYield?: boolean;
  /** The receiving mailbox badge, a short word; `title` says it in full. The sender's name gives way before it. */
  mailbox?: string | { label: string; title: string };
  /**
   * A sender that is not who the name says: the warning sign, named by `label`, and its word, under the name and in
   * the preview's place, so that the address keeps its own. Never by colour alone.
   */
  flag?: { label: string; word: string; short?: string };
  /** A row that recedes (a sender taken for junk): its name and subject in the second ink, unless it is the open one. */
  receded?: boolean;
  /** Not read yet: bold, in the ink, the dot on the circle. */
  unread?: boolean;
  /** A row of a stream (News, Receipts): unread, it carries no dot: its newness is its place and its weight. */
  stream?: boolean;
  /** It is the one open in the reading column. */
  open?: boolean;
  /** The keys are on it. */
  cursor?: boolean;
  /** It is picked: the circle becomes the check. */
  picked?: boolean;
  /** The row a search or a link took you to: a wash that settles once, so you see which row it is. */
  located?: boolean;
  /** A decided row slides toward the rail or fades in place before it leaves the list. */
  leaving?: "rail" | "fade";
  /** The verb a row offers while the pointer or the keys are on it: Done. */
  quick?: { label: string; icon: IconName; onPress?: () => void };
  /** More verbs beside the quick one, in this order (Action's Not action). */
  quicks?: readonly { label: string; icon: IconName; onPress?: () => void }[];
  /** The quick verbs stand over line one, never over what line two says (Action's what to do). */
  quickAtHead?: boolean;
  /**
   * What the letter asks of the person, in the preview's place: one line in the meta size, the words ending in an
   * ellipsis, `due` ("by 13 Nov") whole at its end. Where the subject and the preview share a line, the subject
   * gives it room.
   */
  ask?: { what: string; due?: string };
  /** Where else the sender's mail could go: one pill of signs at the end of line two, one press each. */
  places?: readonly RowPlaceVerb[];
  /** What is done to the letter itself: one circle at the far end, always there, turning with the letter's state. */
  turn?: RowTurn;
  /** A button of its own that always stands: Discard, Cancel send. */
  own?: { label: string; icon?: IconName; onPress?: () => void };
  /** Where a waiting sender's mail would go, at the end of the last line: accepted by one press, or chosen. */
  place?: RowPlace;
  /** Under a finger: the verb at each side, and how far the list's layer says the row is pulled. */
  swipe?: RowSwipe;
  /** Keep focus on the primary control when opening from the text beside it. */
  focusOnOpen?: boolean;
  onOpen?: () => void;
  onKeyboardOpen?: () => void;
  onDoubleOpen?: () => void;
  /** Toggle the row's avatar, or extend the selection when Shift is pressed. */
  selection?: CircleSelection;
  /** Describes an action in this row's context menu. */
  menuHint?: string;
  /** The pointer or keyboard opens the row's context menu. */
  onMenu?: (at: { x: number; y: number }, row: HTMLDivElement) => void;
  /** The list names the primary button and supplies its selection and position. */
  listing?: RowListing;
  /** A row to tick: it is a checkbox, and no dot stands on its circle. */
  tick?: RowTick;
  /** The marks a list finds the row by; with `swipe` the index rides the slot, which is what is measured. */
  mark?: RowMark;
  /** An account message this row represents, independent of its list key. */
  messageId?: string;
}

/** A place a row's sender can be sent to from the row: its sign, its name ("News · s r"), its press. */
export interface RowPlaceVerb {
  readonly id: string;
  readonly label: string;
  /** Its keys as they are printed, where its name ends in them: the tip draws them as keys. */
  readonly keyHint?: string;
  readonly icon: IconName;
  /** What the press does and to whom, in one line, for its tip. */
  readonly tip?: string;
  /** Its press takes the sender out of sight: hot under the pointer. */
  readonly hot?: boolean;
  onPress(): void;
}

/** Done or Mark unread: the one the letter has not, in one place, so that a second press takes the first back. */
export interface RowTurn {
  readonly label: string;
  readonly tip?: string;
  readonly icon: "check" | "unread";
  onPress(): void;
}

/** Whether a row offers verbs of its own under the pointer or the keys. */
const offersVerbs = (p: RowProps): boolean =>
  Boolean(p.quick || p.quicks?.length || p.places?.length || p.turn);

/** One conversation: who, what about, how far read. */
export function Row(props: RowProps) {
  const { subject, preview, unread, open, picked, entry, own, leaving, onOpen } = props;
  const swipe = rowSwipe(props.swipe);
  const { listing, mark, place, selection, tick, hold } = props;
  const el = useKeysFollowStop(listing?.stop);
  const circle = props.people[0] ? selection : undefined;
  const slotted = Boolean(props.swipe || offersVerbs(props) || own || place || circle);
  /* WebKitGTK does not expose aria-description; a description a hidden node carries, it does. */
  const saidId = useId();
  const description = [listing?.spoken, props.menuHint].filter(Boolean).join(" · ");
  const said = description ? saidId : undefined;
  /* A row whose ticks were taken takes no press. */
  const press = props.swipe?.tray?.open ? props.swipe.tray.close : tick?.settled ? undefined : onOpen;
  /* A section of Settings is named by its section alone; its time and what line two say are its description. */
  const section = entry && !listing;
  const hasSecond = !section || subject !== "" || Boolean(preview) || Boolean(place) || Boolean(props.ask);
  const secondId = useId();
  const timeId = section && props.when && !props.amount ? secondId + "-time" : undefined;
  const { menu, key, openKeyMenu, captureSelection } = rowEvents(props, press);
  const pressed = selection?.active ? (listing?.selected ?? picked) : !listing && picked ? true : undefined;
  const current = selection?.active ? undefined : listing?.selected;
  const click =
    props.focusOnOpen && press
      ? () => {
          el.current?.focus({ preventScroll: true });
          press();
        }
      : press;
  /* A tick row whose name is only its address must not say it twice: name the handle once, with the count. */
  const handle =
    tick && !listing && !entry && subject === "" && props.who !== "" && props.who === props.preview
      ? [props.who, props.amountSaid || props.amount].filter(Boolean).join(" ")
      : undefined;
  const primary = {
    ref: el,
    role: tick ? "checkbox" : "button",
    tabIndex: listing?.stop === false ? -1 : 0,
    "aria-label": handle ?? (section ? props.who : listing?.name),
    "aria-description": description || undefined,
    "aria-checked": tick ? tick.on : undefined,
    "aria-pressed": tick ? undefined : pressed,
    "aria-disabled": tick?.settled ? true : undefined,
    "aria-describedby": section
      ? [timeId, hasSecond ? secondId : undefined].filter(Boolean).join(" ") || undefined
      : said,
    "aria-current": section && open ? ("page" as const) : current,
    onKeyDown: key,
  };
  const item = listing
    ? {
        role: "listitem",
        "aria-posinset": listing.place?.at,
        "aria-setsize": listing.place?.of,
      }
    : undefined;
  const row = (
    <div
      className="oh-row"
      {...(listing ? undefined : primary)}
      {...(slotted ? undefined : item)}
      data-listing={listing ? "" : undefined}
      data-id={mark?.id}
      data-message-id={props.messageId}
      data-ids={mark?.ids && mark.ids.length > 0 ? mark.ids.join(" ") : undefined}
      data-index={props.swipe ? undefined : mark?.index}
      data-unseen={mark?.unseen ? "1" : undefined}
      data-entry={entry ? "" : undefined}
      data-unread={unread ? "" : undefined}
      data-open={open ? "" : undefined}
      data-cursor={props.cursor ? "" : undefined}
      data-picked={picked ? "" : undefined}
      data-located={props.located ? "" : undefined}
      data-leaving={slotted ? undefined : leaving}
      data-receded={props.receded ? "" : undefined}
      data-own={own ? "" : undefined}
      data-touch-menu={hold ? "" : undefined}
      data-preview-wrap={props.previewWrap ? "" : undefined}
      data-tick={tick ? "" : undefined}
      data-swiping={swipe.moving ? "" : undefined}
      inert={!slotted && leaving !== undefined}
      style={swipe.style}
      {...rowClickProps(selection, click, props.onDoubleOpen)}
      {...hold}
      onMouseDownCapture={slotted ? undefined : captureSelection}
      onContextMenu={slotted ? undefined : menu}
    >
      {listing ? <div className="oh-row-open" {...primary} /> : null}
      <RowFace {...props} />
      <RowFirst {...props} timeId={timeId} />
      {hasSecond ? <RowSecond {...props} id={section ? secondId : undefined} /> : null}
      {own ? <OwnRoom own={own} /> : null}
      {tick ? <RowTickMark tick={tick} /> : null}
      {said ? <span id={said} hidden aria-label={description} /> : null}
    </div>
  );
  /* A row with verbs, or one that can be swiped, lies in a slot of its own. The verbs stand beside it,
     the verb a swipe lands on stands on the ground behind it. A right click on a verb is the row's menu. */
  if (!slotted) return row;
  return (
    <div
      className="oh-row-slot"
      {...item}
      {...slotMarks(props)}
      inert={leaving !== undefined}
      onPointerEnter={noteRowEntered}
      onMouseDownCapture={captureSelection}
      onContextMenu={menu}
      onKeyDown={openKeyMenu}
    >
      {props.swipe?.tray && <SwipeActions swipe={props.swipe} places={Boolean(place?.choices)} />}
      {swipe.back}
      {row}
      {circle ? <SelectionCircle {...{ picked, hold }} selection={circle} style={swipe.style} /> : null}
      <RowVerbs {...props} travel={swipe.style} />
      {place ? <RowBeside {...props} place={place} travel={swipe.style} /> : null}
    </div>
  );
}

/** Mirror the row's state on its slot so a cursor move can style the slot directly. */
function slotMarks(props: RowProps) {
  const { open, cursor, picked, located, swipe, mark, leaving, stream, places, turn, own } = props;
  const on = (flag: unknown) => (flag ? "" : undefined);
  const beside = !own && Boolean(places?.length || turn);
  const style = beside ? ({ "--oh-row-places": places?.length ?? 0 } as CSSProperties) : undefined;
  return {
    "data-stream": on(stream),
    "data-verbs": on(beside),
    "data-turn": on(beside && turn),
    style,
    "data-open": on(open),
    "data-cursor": on(cursor),
    "data-picked": on(picked),
    "data-located": on(located),
    "data-swipe-slot": on(swipe?.tray),
    "data-swipe-right": on(swipe?.right),
    "data-index": swipe ? mark?.index : undefined,
    "data-leaving": leaving,
  };
}

/** The circle or circles, the sign of a section, and the check a pick turns it into. */
function RowFace({ people, peopleMore, peopleLabel, sign, entry, unread, tick, stream, picked }: RowProps) {
  const [lead, second] = people;
  const face = (
    <>
      {lead ? (
        <Avatar name={lead.name} address={lead.address} unread={unread && !tick && !stream} />
      ) : sign ? (
        <Sign icon={sign} unread={entry && unread} />
      ) : null}
      {peopleMore ? (
        <span className="oh-row-more" aria-hidden="true">
          {peopleMore}
        </span>
      ) : second ? (
        <Avatar name={second.name} address={second.address} size="xs" />
      ) : null}
    </>
  );
  const pair = second || peopleMore ? "" : undefined;
  const art = (
    <span
      className="oh-row-face-art"
      data-pair={pair}
      role={peopleLabel ? "img" : undefined}
      aria-label={peopleLabel}
      title={peopleLabel}
    >
      {face}
    </span>
  );
  return <span className="oh-row-face">{picked ? <SelectionMark /> : art}</span>;
}

/**
 * The place beside the row. The row's two lines stand here once more, unseen and unsaid, so the place's controls
 * lie exactly over the room the row keeps for them, whatever the lines hold and however the row folds.
 */
function RowBeside(props: RowProps & { place: RowPlace; travel?: CSSProperties }) {
  return (
    <span className="oh-row-beside" style={props.travel}>
      <RowFirst {...props} onWhen={undefined} twin />
      <span className="oh-row-second" data-place="">
        {props.flag ? <RowWarning flag={props.flag} twin /> : null}
        <span className="oh-row-subject" aria-hidden="true">
          {props.subject}
        </span>
        {props.preview && !props.flag ? (
          <span className="oh-row-preview" aria-hidden="true">
            {props.preview}
          </span>
        ) : null}
        <RowPlaceFace place={props.place} />
      </span>
    </span>
  );
}
