import type { MouseEvent } from "react";
import { reserveActions } from "./row-room.js";
import { rowButtonKey } from "./row-clicks.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import { cssRect } from "../../base/ui-zoom.js";
import { Tag } from "../../base/index.js";
import "./row-place.css";

/**
 * Where a waiting sender's mail would go, at the end of the row's last line. A suggestion is the place's word
 * with its dot: one press accepts it, and the arrow beside it offers all the choices.
 * Where nobody has a suggestion the word itself chooses. With neither press it is a plain label.
 */
export interface RowPlace {
  /** The place as its word ("News"); where nobody has a suggestion, what a press does ("Choose"). */
  word: string;
  /** Shared with the swipe tray. The suggested choice already has its own button. */
  choices?: readonly {
    word: string;
    shortcut: string;
    icon: IconName;
    label: string;
    suggested: boolean;
    onPress(): void;
  }[];
  accept?: { label: string; shortcut?: string; onPress?: () => void };
  /** The way to another place, named ("Choose a place"). It hands the pressed control: the menu opens there. */
  choose?: { label: string; expanded?: boolean; onPress?: (at: HTMLElement) => void };
}

const quiet = (event: { stopPropagation(): void }) => event.stopPropagation();

/** Measure the text itself. A clipped address changes width as choices appear. */
function senderWidth(name: HTMLElement) {
  const parts = name.querySelectorAll(".oh-address-local, .oh-address-domain");
  const range = name.ownerDocument.createRange();
  let width = 0;
  for (const part of parts.length ? parts : [name]) {
    range.selectNodeContents(part);
    width += cssRect(range).width;
  }
  return width;
}

/** Fit whole translated words before hover. The menu still offers every destination. */
function fitChoices(options: HTMLSpanElement | null) {
  const place = options?.parentElement;
  const line = place?.parentElement;
  if (!options || !place || !line || typeof ResizeObserver !== "function") return;
  const split = place.hasAttribute("data-two");
  const name = split ? null : place.closest(".oh-row-slot")?.querySelector<HTMLElement>(".oh-row-who");
  const release = reserveActions(split ? place : options);
  const pills = Array.from(options.children);
  const fixed = split ? Array.from(place.children).filter((child) => child !== options) : [];
  const observer = new ResizeObserver(() => {
    const style = getComputedStyle(options);
    const gap = parseFloat(style.columnGap);
    const width = (el: Element) => cssRect(el).width;
    // Keep the start of the subject readable beside a suggestion. A standalone status stays below.
    const text = name ? senderWidth(name) : parseFloat(style.fontSize) * 15;
    let room = width(line) - text - gap;
    for (const part of fixed) room -= width(part);
    const sizes = pills.map(width);
    for (const [index, pill] of pills.entries()) {
      const cost = sizes[index]! + (split || index > 0 ? gap : 0);
      room -= cost;
      if (room < 0 && pill === document.activeElement) {
        place.querySelector<HTMLButtonElement>("[aria-haspopup]")?.focus();
      }
      pill.toggleAttribute("data-overflow", room < 0);
    }
  });
  observer.observe(line);
  if (name) observer.observe(name);
  for (const button of [...pills, ...fixed]) observer.observe(button);
  return () => {
    observer.disconnect();
    release?.();
  };
}

/**
 * The place's controls, or with `room` their box alone: the row keeps that room at the end of its last line,
 * and the controls stand over it beside the row (a button inside an option is no button to a screen reader).
 */
export function RowPlaceFace({ place, room }: { place: RowPlace; room?: boolean }) {
  const { word, accept, choose } = place;
  if (!accept && !choose) {
    return (
      <span className="oh-row-place" data-room={room ? "" : undefined} aria-hidden={room ? true : undefined}>
        <Tag>{word}</Tag>
      </span>
    );
  }
  const icon = place.choices?.find((choice) => choice.suggested)?.icon;
  const suggestion = icon ? (
    <>
      <Icon name={icon} size={18} />
      <span>{word}</span>
    </>
  ) : (
    word
  );
  if (room) {
    return (
      <span
        className="oh-row-place"
        data-room=""
        data-two={accept && choose ? "" : undefined}
        aria-hidden="true"
      >
        <span className="oh-row-place-word" data-kind={accept ? "fill" : "none"}>
          {accept ? suggestion : word}
          {accept ? null : <i className="oh-row-place-arrow" />}
        </span>
        {accept && choose ? (
          <span className="oh-row-place-more">
            <i className="oh-row-place-arrow" />
          </span>
        ) : null}
      </span>
    );
  }
  const open = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    choose?.onPress?.(event.currentTarget);
  };
  const menu = { "aria-haspopup": "menu", "aria-expanded": choose?.expanded ?? false } as const;
  return (
    <span className="oh-row-place" data-two={accept && choose ? "" : undefined}>
      {accept ? (
        <button
          type="button"
          className="oh-control oh-row-place-word"
          data-kind="fill"
          aria-keyshortcuts={accept.shortcut}
          aria-label={accept.label}
          title={accept.label}
          onClick={(event) => (quiet(event), accept.onPress?.())}
          onKeyDown={rowButtonKey}
        >
          {suggestion}
        </button>
      ) : (
        <button
          type="button"
          className="oh-control oh-row-place-word"
          data-kind="none"
          aria-label={choose?.label}
          title={choose?.label}
          {...menu}
          onClick={open}
          onKeyDown={rowButtonKey}
        >
          <span className="oh-row-place-status">{word}</span>
          <i className="oh-row-place-arrow" aria-hidden="true" />
        </button>
      )}
      {accept && choose ? (
        <button
          type="button"
          className="oh-control oh-row-place-more"
          aria-label={choose.label}
          title={choose.label}
          {...menu}
          onClick={open}
          onKeyDown={rowButtonKey}
        >
          {/* Its name as words too: what reads the control's own text finds what it does. */}
          <span className="oh-vh">{choose.label}</span>
          <i className="oh-row-place-arrow" aria-hidden="true" />
        </button>
      ) : null}
      {place.choices ? (
        <span key={accept?.shortcut ?? word} ref={fitChoices} className="oh-row-place-options">
          {/* Start folded so unmeasured alternatives cannot push the suggestion past the row. */}
          {place.choices
            .filter((choice) => !choice.suggested)
            .map((choice) => (
              <button
                key={choice.shortcut}
                type="button"
                className="oh-control oh-row-place-option"
                data-overflow={accept ? "" : undefined}
                aria-label={choice.label}
                aria-keyshortcuts={choice.shortcut}
                onClick={(event) => (quiet(event), choice.onPress())}
                onKeyDown={rowButtonKey}
              >
                {choice.word}
              </button>
            ))}
        </span>
      ) : null}
    </span>
  );
}
