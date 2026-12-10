import { Fragment, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Avatar, Button, mailContextTrigger, type Point } from "../../base/index.js";
import { Icon } from "../../icons/Icon.js";
import { HeadStamp } from "./MessageHeadStamp.js";
import { MessageHeadPerson, type HeadPerson } from "./MessageHeadPerson.js";
import { AddressText } from "../AddressText.js";
import { SelectionCircle, SelectionMark, type CircleSelection } from "../Lists/SelectionCircle.js";
import "./message-head.css";

export type { HeadPerson } from "./MessageHeadPerson.js";

interface HeadGroup {
  word: string;
  people: readonly HeadPerson[];
}
interface HeadDetails {
  label: string;
  open: boolean;
  name?: string;
  allRecipientsName?: string;
  max?: number;
  more?: (group: HeadGroup, shown: readonly HeadPerson[]) => { text: string; name: string };
  onToggle?: () => void;
  lines: readonly HeadLine[];
}

/** One line of the details: "Sent", the full date; "From", the name with its address beside it. */
export interface HeadLine {
  term: string;
  value: string;
  note?: string;
}
export interface MessageHeadProps {
  /** Keep a folded preview’s recipient disclosure beside its single recipient field. */
  preview?: boolean;
  /** Show the sender and time as text when the reader has no action for them. */
  staticMetadata?: true;
  /** Who wrote it. `printed` is the name as the head prints it where that is not the person's own ("You"). */
  sender: {
    name: string;
    address: string;
    printed?: string;
    displayAddress?: string;
    /** Their card stands open. */
    expanded?: boolean;
    controls?: string;
    onPress?: (anchor: HTMLElement) => void;
  };
  /** The audience of a forwarded letter. Its recipients have their own contact controls. */
  audience?: string;
  /** A folded stream card can select the letter with its sender circle. */
  selection?: { control: CircleSelection; picked: boolean };
  /** Not read yet: the dot on the circle. */
  unread?: boolean;
  /** What was kept out of the letter, as its one chip. */
  note?: ReactNode;
  /** A message on its way: what its send says, in the stamp's place (it has no stamp yet), with its way back. */
  state?: ReactNode;
  /** The sender identity check sentence, when the mail carries one. */
  senderCheck?: string;
  amount?: string;
  /** The receiving mailbox for a stream letter, when there is a choice. */
  delivery?: ReactNode;
  deliveryOpen?: boolean;
  /** The message's own menu. */
  menu?: {
    label: string;
    expanded?: boolean;
    onPress?: (anchor: HTMLElement) => void;
    onContext?: (at: Point | Element, opener: HTMLElement) => void;
  };
  /**
   * When, as it is printed. A press turns short times into full dates and back; `title` says what a press does. `at`:
   * the instant, as a machine reads it (an ISO date), behind the printed words.
   */
  stamp: { when: string; full: boolean; title: string; at?: string; onPress?: () => void };
  /** The recipients, a group a word: "to", "cc". */
  to?: readonly HeadGroup[];
  /** The word that opens the full lines, and the lines. */
  details?: HeadDetails;
  /**
   * What stands under the recipients, a line each: what was kept out, in full, while the details are
   * open; that the away responder answered, and `when`; where it was forwarded to. With `lead` the line tells
   * of something that went wrong with this letter (its copy for the Sent folder was not saved): what it is,
   * as it is printed with its stop, heavy before the sentence, in the ink under the warning sign.
   * A localized mark can supply formatted content and an accessible label with the full instant.
   */
  marks?: readonly { text: string; when?: string; lead?: string; content?: ReactNode; ariaLabel?: string }[];
}

/**
 * The sender's circle, name and uncut address. A sender with no name is printed by the address, once: under a finger
 * the reader stands it on the address's line and draws its local part in the name's place (`data-local`).
 */
function Sender({
  sender,
  unread,
  staticMetadata,
  selection,
}: Pick<MessageHeadProps, "sender" | "unread" | "staticMetadata" | "selection">) {
  const address = sender.displayAddress ?? sender.address;
  const printed = sender.printed ?? sender.name;
  const addressOnly = printed === sender.address;
  const at = addressOnly ? address.lastIndexOf("@") : -1;
  const avatar = <Avatar name={sender.name} address={sender.address} unread={unread} />;
  const who = (
    <span className="oh-messagehead-who">
      {at > 0 ? (
        <span className="oh-messagehead-local" data-local={address.slice(0, at)} aria-hidden="true" />
      ) : null}
      <b className="oh-messagehead-name" data-stacked={at > 0 ? "" : undefined}>
        {addressOnly ? <AddressText address={address} /> : printed}
      </b>
      {!addressOnly ? (
        <span className="oh-messagehead-address">
          <AddressText address={address} />
        </span>
      ) : null}
    </span>
  );
  const words = selection ? (
    who
  ) : (
    <span className="oh-messagehead-line">
      {avatar}
      {who}
    </span>
  );
  const interactive = !staticMetadata || sender.onPress;
  const content = interactive ? (
    <button
      type="button"
      className={selection ? "oh-control oh-messagehead-contact" : "oh-control oh-messagehead-sender"}
      data-sender-line={selection ? undefined : ""}
      aria-label={addressOnly ? address : `${printed} ${address}`}
      aria-haspopup="dialog"
      aria-expanded={sender.expanded ?? false}
      aria-controls={sender.expanded ? sender.controls : undefined}
      onClick={(event) => sender.onPress?.(event.currentTarget)}
    >
      {words}
    </button>
  ) : (
    words
  );
  if (!selection && interactive) return content;
  return (
    <div className="oh-messagehead-sender" data-sender-line="">
      {selection ? (
        <span className="oh-messagehead-line">
          <SelectionCircle selection={selection.control} picked={selection.picked}>
            {selection.picked ? <SelectionMark /> : avatar}
          </SelectionCircle>
          {content}
        </span>
      ) : (
        content
      )}
    </div>
  );
}

/** Who wrote it, to whom, and when. */
export function MessageHead({
  sender,
  audience,
  unread,
  note,
  state,
  senderCheck,
  amount,
  delivery,
  deliveryOpen,
  menu,
  stamp,
  to,
  details,
  marks,
  staticMetadata,
  preview,
  selection,
}: MessageHeadProps) {
  return (
    <header
      className="oh-messagehead"
      {...mailContextTrigger(menu?.onContext)}
      data-noted={note ? "" : undefined}
      data-preview={preview ? "" : undefined}
    >
      <Sender sender={sender} unread={unread} staticMetadata={staticMetadata} selection={selection} />
      {delivery ? (
        <span className="oh-messagehead-delivery" data-open={deliveryOpen ? "" : undefined}>
          {delivery}
        </span>
      ) : null}
      <span className="oh-messagehead-tools">
        {amount ? <span className="oh-text oh-messagehead-when">{amount}</span> : null}
        {note ? <span className="oh-messagehead-noted">{note}</span> : null}
        {state ? <span className="oh-messagehead-state">{state}</span> : null}
        {menu ? (
          <Button
            kind="quiet"
            size="s"
            icon="more"
            label={menu.label}
            opens="menu"
            expanded={menu.expanded}
            onPress={(event) => menu.onPress?.(event.currentTarget)}
          />
        ) : null}
        {/* A letter with no date draws no stamp: no nameless control that toggles nothing. */}
        {stamp.when && <HeadStamp stamp={stamp} staticMetadata={staticMetadata} />}
      </span>
      {audience ? <p className="oh-text oh-messagehead-mark oh-messagehead-audience">{audience}</p> : null}
      {to?.length ? <Recipients groups={to} details={details} /> : null}
      {details?.open ? (
        <dl className="oh-messagehead-lines">
          {details.lines.map((line) => (
            <Fragment key={line.term}>
              <dt className="oh-messagehead-term">{line.term}</dt>
              <dd className="oh-messagehead-value">
                {line.value}
                {line.note ? <span className="oh-messagehead-note"> {line.note}</span> : null}
              </dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      {marks?.map((mark) => (
        <p
          key={mark.text}
          className="oh-text oh-messagehead-mark"
          role="note"
          aria-label={mark.ariaLabel}
          data-warn={mark.lead ? "" : undefined}
        >
          {mark.lead ? (
            <>
              <Icon name="warn" size={16} />
              <span className="oh-messagehead-warns">
                <b className="oh-messagehead-lead">{mark.lead}</b> {mark.text}
              </span>
            </>
          ) : (
            (mark.content ?? mark.text)
          )}
          {mark.when ? <span className="oh-messagehead-markwhen"> · {mark.when}</span> : null}
        </p>
      ))}
      {senderCheck ? (
        <p className="oh-messagehead-check">
          <Icon name="shield" size={18} />
          <span>{senderCheck}</span>
        </p>
      ) : null}
    </header>
  );
}
function Recipients({ groups, details }: { groups: readonly HeadGroup[]; details?: HeadDetails }) {
  const line = useRef<HTMLParagraphElement>(null);
  const returnTo = useRef<string | null>(null);
  const pressed = useRef<HTMLButtonElement | null>(null);
  const [fits, setFits] = useState<Readonly<Record<string, number>>>({});
  const [singleDisclosure, setSingleDisclosure] = useState(false);
  const open = details?.open ?? false;
  const capped = !open && details?.max !== undefined;
  const combined = capped && singleDisclosure;
  const shown = groups.map((group) =>
    capped
      ? group.people.slice(0, Math.max(1, Math.min(details.max!, fits[group.word] ?? Infinity)))
      : group.people,
  );
  const hasMore = groups.some((group, i) => group.people.length > shown[i]!.length);

  useLayoutEffect(() => {
    const row = line.current;
    if (!capped || combined || !row) return;
    const less = recipientFit(row, groups, shown);
    if (Object.keys(less).length) setFits({ ...fits, ...less });
    else if (details?.onToggle && recipientDisclosuresOverflow(row)) setSingleDisclosure(true);
  }, [capped, combined, details?.onToggle, fits, groups, shown]);
  useLayoutEffect(() => {
    const el = line.current;
    if (!capped || !el || typeof ResizeObserver !== "function") return;
    let width = el.clientWidth;
    const resize = new ResizeObserver(() => {
      if (width !== el.clientWidth) {
        width = el.clientWidth;
        setFits({});
        setSingleDisclosure(false);
      }
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, [capped]);
  useLayoutEffect(() => {
    const was = pressed.current;
    pressed.current = null;
    if (!was || was.isConnected || !line.current) return;
    const candidates = [...line.current.querySelectorAll<HTMLButtonElement>("button[data-details]")];
    (candidates.find((candidate) => candidate.dataset.details === returnTo.current) ?? candidates[0])?.focus({
      preventScroll: true,
    });
  }, [open]);

  function disclosure(event: MouseEvent<HTMLButtonElement>) {
    pressed.current = event.currentTarget;
    if (!open) returnTo.current = event.currentTarget.dataset.details ?? null;
    details?.onToggle?.();
  }

  return (
    <p
      ref={line}
      className="oh-text oh-messagehead-to"
      data-folded={capped ? "" : undefined}
      data-single-disclosure={combined ? "" : undefined}
    >
      {groups.map((group, index) => {
        const people = shown[index]!;
        const more =
          !combined && group.people.length > people.length ? details?.more?.(group, people) : undefined;
        return (
          <Fragment key={group.word}>
            {index > 0 ? " · " : null}
            <span className="oh-messagehead-field" data-recipient-field={group.word}>
              <span>{group.word} </span>
              {people.map((person, at) => (
                <Fragment key={at}>
                  {at ? <span className="oh-messagehead-sep">, </span> : null}
                  <MessageHeadPerson person={person} />
                </Fragment>
              ))}
              {more ? (
                <button
                  type="button"
                  className="oh-control oh-messagehead-person"
                  data-details={group.word}
                  aria-label={more.name}
                  aria-expanded={false}
                  onClick={disclosure}
                >
                  {more.text}
                </button>
              ) : null}
            </span>
          </Fragment>
        );
      })}
      {details &&
      (combined || (!hasMore && (open || details.name !== undefined || details.max === undefined))) ? (
        <>
          {" "}
          <button
            type="button"
            className="oh-control oh-messagehead-person"
            data-details=""
            aria-label={combined ? details.allRecipientsName : details.name}
            aria-expanded={open}
            onClick={disclosure}
          >
            {details.label}
          </button>
        </>
      ) : null}
    </p>
  );
}

function recipientDisclosuresOverflow(row: HTMLElement): boolean {
  if (row.closest("[data-preview], [data-stream-window]")) return false;
  const edge = row.getBoundingClientRect().right;
  return [...row.querySelectorAll<HTMLButtonElement>("button[data-details]")].some(
    (button) => button.getBoundingClientRect().right > edge + 1,
  );
}

function recipientFit(
  line: HTMLElement,
  groups: readonly HeadGroup[],
  shown: ReadonlyArray<readonly unknown[]>,
): Record<string, number> {
  const clipped = [...line.querySelectorAll<HTMLElement>("[data-recipient-field]")].filter((field) =>
    [...field.querySelectorAll<HTMLElement>("button:not([data-details])")].some(
      (name) => name.clientWidth > 0 && name.scrollWidth > name.clientWidth + 1,
    ),
  );
  const less: Record<string, number> = {};
  for (const field of clipped) {
    const name = field.dataset.recipientField!;
    const at = groups.findIndex((group) => group.word === name);
    const count = shown[at]?.length ?? 0;
    if (count > 1) less[name] = count - 1;
  }
  return less;
}
