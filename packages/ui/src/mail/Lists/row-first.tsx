import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { Tag, Where } from "../../base/index.js";
import { useMeasuredMark } from "../../base/measured-mark.js";
import { cssRect } from "../../base/ui-zoom.js";
import { Icon } from "../../icons/Icon.js";
import { AddressText } from "../AddressText.js";
import { RowPlaceFace } from "./row-place.js";
import type { RowProps } from "./Row.js";
import { RowAmount } from "./row-tick.js";

/** The address yields before a personal tag that would be clipped. */
function fitFirstLine(line: HTMLElement) {
  delete line.dataset.foldAddress;
  delete line.dataset.foldTag;
  const address = line.querySelector<HTMLElement>(
    ":scope > .oh-row-address > .oh-row-address-words, :scope > .oh-row-identity > .oh-row-address > .oh-row-address-words",
  );
  const room = address?.clientWidth ?? 0;
  const words = address?.scrollWidth ?? 0;
  const name = line.querySelector<HTMLElement>(":scope > .oh-tag[data-own] > .oh-tag-name");
  if (!name || !name.getClientRects().length) return;

  const text = name.ownerDocument.createRange();
  text.selectNodeContents(name);
  const clipped = () => cssRect(text).width > cssRect(name).width;
  if (!clipped()) return;

  if (words > room) line.dataset.foldAddress = "";
  if (clipped()) {
    line.dataset.foldTag = "";
    // Once the tag has left, its room belongs to the address again.
    delete line.dataset.foldAddress;
  }
}

function useFirstLineFit(enabled: boolean) {
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (enabled && line.current) fitFirstLine(line.current);
  });
  useLayoutEffect(() => {
    const el = line.current;
    if (!el || !enabled) return;
    const fit = () => fitFirstLine(el);
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    watch?.observe(el);
    document.fonts?.addEventListener("loadingdone", fit);
    return () => {
      watch?.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
      delete el.dataset.foldAddress;
      delete el.dataset.foldTag;
    };
  }, [enabled]);
  return line;
}

/** Line one: who, the address, and at its end the marks and the time. */
export function RowFirst(props: RowProps & { twin?: boolean }) {
  const { who, address, onWhen, keepAddressDomain } = props;
  const name = keepAddressDomain && !address ? <AddressText address={who} /> : who;
  const line = useFirstLineFit(!keepAddressDomain && Boolean(props.tag));
  useMeasuredMark(line, line, "foldVerb", Boolean(props.own && props.labels?.length && !props.twin));
  const flip = onWhen
    ? (event: MouseEvent<HTMLElement>) => {
        event.stopPropagation();
        onWhen();
      }
    : undefined;
  const groupSender = keepAddressDomain && address && !props.flag && !props.senderCheck;
  const sender = (
    <b className="oh-row-who" data-domain={keepAddressDomain && !address ? "" : undefined}>
      {groupSender ? <span className="oh-row-who-words">{name}</span> : name}
    </b>
  );
  const addressLine =
    address && !props.flag ? (
      <span
        className="oh-row-address"
        data-whole={
          (props.labels?.length || props.mailbox) && keepAddressDomain === undefined ? "" : undefined
        }
        data-domain={keepAddressDomain ? "" : undefined}
      >
        <span className="oh-row-address-words">
          {keepAddressDomain ? <AddressText address={address} /> : address}
        </span>
      </span>
    ) : null;
  /* Where a row has no address, its place can stand there: quiet, by the name, the time keeping line one's end. */
  const placeByName =
    props.whereByName && props.where && !address ? (
      <span className="oh-row-address" data-where="">
        <span className="oh-row-address-words">{props.where}</span>
      </span>
    ) : null;
  const expanded = props.whenExpanded && !props.amount;
  const time = props.when ? (
    <time className="oh-row-when" title={props.whenTitle} data-press={onWhen ? "" : undefined} onClick={flip}>
      {props.when}
    </time>
  ) : null;
  const identity =
    groupSender && !props.senderLayout ? (
      <span className="oh-row-sender">
        {sender}
        {addressLine}
      </span>
    ) : (
      <>
        {sender}
        {props.senderCheck ? <Tag title={props.senderCheck.title}>{props.senderCheck.label}</Tag> : null}
        {props.flag ? (
          <span className="oh-row-flag">
            <span className="oh-row-flag-sign" role="img" aria-label={props.flag.label}>
              <Icon name="warn" size={18} />
            </span>
            <Tag>{props.flag.word}</Tag>
          </span>
        ) : props.senderLayout ? null : (
          (addressLine ?? placeByName)
        )}
      </>
    );
  /* The Screener's choices stand over the end of line one: there the name and address keep a box that ends where
     they begin, on one line. Elsewhere the line is 2.1.27's: the address runs to the time and gives way first. */
  const reserve = !props.senderLayout && Boolean(props.place?.choices);
  const contents = (
    <>
      {reserve ? <span className="oh-row-identity">{identity}</span> : identity}
      <FirstLineMarks {...props} />
      {props.amount ? <RowAmount figure={props.amount} said={props.amountSaid} /> : expanded ? null : time}
      {props.senderLayout && props.place?.byName ? (
        <RowPlaceFace place={props.place} room={!props.twin} />
      ) : null}
    </>
  );
  return (
    <>
      {expanded ? time : null}
      <span
        ref={line}
        className="oh-row-first"
        aria-hidden={props.twin && !props.senderLayout ? true : undefined}
      >
        {props.senderLayout ? (
          <>
            <span className="oh-row-sender-line">{contents}</span>
            <span className="oh-row-sender-address">{addressLine}</span>
          </>
        ) : (
          contents
        )}
      </span>
    </>
  );
}

function FirstLineMarks(props: RowProps) {
  const mailbox =
    typeof props.mailbox === "string" ? { label: props.mailbox, title: props.mailbox } : props.mailbox;
  return (
    <>
      <span className="oh-row-room" />
      {props.labels && props.labels.length > 0 ? (
        <span className="oh-row-labels">
          {props.labels.map((label) => (
            <Tag key={label}>{label}</Tag>
          ))}
        </span>
      ) : null}
      {mailbox ? (
        <span className="oh-row-mailbox" aria-hidden="true">
          <Tag title={mailbox.title}>{mailbox.label}</Tag>
        </span>
      ) : null}
      {props.squaresBelow ? null : props.squares}
      {props.where && !(props.whereByName && !props.address) ? <Where>{props.where}</Where> : null}
      {props.tag}
      {props.file ? (
        <span className="oh-row-file" role="img" aria-label={props.file}>
          <Icon name="clip" size={16} />
        </span>
      ) : null}
    </>
  );
}
