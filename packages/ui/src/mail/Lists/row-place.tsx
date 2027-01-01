import { useId, type MouseEvent } from "react";
import { rowButtonKey } from "./row-clicks.js";
import { Icon, type IconName } from "../../icons/Icon.js";
import { cssRect } from "../../base/ui-zoom.js";
import { Tag } from "../../base/index.js";
import "./row-place.css";

/**
 * Where a waiting sender's mail would go, at the end of the row's last line. A suggestion is the place's word
 * with its dot: one press accepts it, and the arrow beside it offers all the choices.
 * Where nobody has a suggestion a small arrow chooses, and the room is the letter's. With neither press it is a
 * plain label.
 */
export interface RowPlace {
  /** The place as its word ("News"). Empty where nobody has a suggestion: the arrow alone opens the choices. */
  word: string;
  /** Shared with the swipe tray. The suggested choice already has its own button. */
  choices?: readonly {
    word: string;
    shortcut?: string;
    icon: IconName;
    label: string;
    suggested: boolean;
    tip?: string;
    onPress(): void;
  }[];
  accept?: { label: string; shortcut?: string; onPress?: () => void };
  /** The way to another place, named ("Choose a place"). It hands the pressed control: the menu opens there. */
  choose?: { label: string; expanded?: boolean; onPress?: (at: HTMLElement) => void };
}

const quiet = (event: { stopPropagation(): void }) => event.stopPropagation();

/** What fits on one row, read first and written later. */
interface Fit {
  read(): () => void;
}

/*
 * A list draws its rows together, and each used to read its widths after the one before it had written: every row
 * made the browser work out the whole list's styles again. One observer hears them all, reads them all, then writes.
 */
let watch: ResizeObserver | null = null;
const fits = new Map<Element, Set<Fit>>();

function watchFit(fit: Fit, elements: readonly Element[]): () => void {
  watch ??= new ResizeObserver((entries) => {
    const due = new Set<Fit>();
    for (const { target } of entries) for (const each of fits.get(target) ?? []) due.add(each);
    const writes = [...due].map((each) => each.read());
    for (const write of writes) write();
  });
  for (const element of elements) {
    const held = fits.get(element);
    if (held) held.add(fit);
    else {
      fits.set(element, new Set([fit]));
      watch.observe(element);
    }
  }
  return () => {
    for (const element of elements) {
      const held = fits.get(element);
      held?.delete(fit);
      if (held?.size) continue;
      fits.delete(element);
      watch?.unobserve(element);
    }
  };
}

/** Fit whole translated words before hover, and say how much room they take. The menu still offers every place. */
function fitChoices(options: HTMLSpanElement | null) {
  const place = options?.parentElement;
  const line = place?.parentElement;
  const slot = place?.closest<HTMLElement>(".oh-row-slot");
  if (!options || !place || !line || typeof ResizeObserver !== "function") return;
  // Measure all translated words even while the buttons show only their signs.
  const words = Array.from(options.querySelectorAll(".oh-row-place-label"));
  const fit: Fit = {
    read() {
      const style = getComputedStyle(options);
      const gap = parseFloat(style.columnGap);
      const pad = parseFloat(getComputedStyle(options.firstElementChild ?? options).paddingLeft);
      const names = words.reduce((sum, word) => sum + cssRect(word).width, 0);
      // The name stays whole and the end of the address stands beside it: the words give way before either does.
      const reserve = parseFloat(style.fontSize) * 18;
      const signs = names + words.length * (gap + 2 * pad) + reserve > cssRect(line).width;
      return () => {
        options.toggleAttribute("data-signs", signs);
      };
    },
  };
  /* The content box excludes the fade and the inset at the end of the row. */
  const actions = options;
  let said = "";
  const room: Fit = {
    read() {
      const style = getComputedStyle(actions);
      const inner =
        actions.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      const now = `${Math.ceil(inner)}px`;
      return () => {
        if (now !== said) slot?.style.setProperty("--oh-row-actions", now);
        said = now;
      };
    },
  };
  const forgetFit = watchFit(fit, [line, ...words]);
  const forgetRoom = watchFit(room, [actions]);
  return () => {
    forgetFit();
    forgetRoom();
    slot?.style.removeProperty("--oh-row-actions");
  };
}

/** The suggested place as its sign and word, or the word alone. */
const placeSuggestion = (icon: IconName | undefined, word: string) =>
  icon ? (
    <>
      <Icon name={icon} size={18} />
      <span className="oh-row-place-said">{word}</span>
    </>
  ) : (
    word
  );

/**
 * The place's controls, or with `room` their box alone: the row keeps that room at the end of its last line,
 * and the controls stand over it beside the row (a button inside an option is no button to a screen reader).
 */
export function RowPlaceFace({ place, room, tab }: { place: RowPlace; room?: boolean; tab?: number }) {
  const { word, accept, choose } = place;
  /* Where the status is not the button's own name, the name hears it as its description. */
  const descriptionId = useId();
  const statusId = word && word !== choose?.label ? descriptionId : undefined;
  if (!accept && !choose) {
    return (
      <span className="oh-row-place" data-room={room ? "" : undefined} aria-hidden={room ? true : undefined}>
        <Tag>{word}</Tag>
      </span>
    );
  }
  const icon = place.choices?.find((choice) => choice.suggested)?.icon;
  const suggestion = placeSuggestion(icon, word);
  if (room) {
    return (
      <span
        className="oh-row-place"
        data-room=""
        data-two={accept && choose ? "" : undefined}
        aria-hidden="true"
      >
        <span className="oh-row-place-word" data-kind={accept ? "fill" : word ? "none" : "sign"}>
          {accept ? suggestion : word ? <span className="oh-row-place-status">{word}</span> : null}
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
          tabIndex={tab}
          aria-keyshortcuts={accept.shortcut}
          aria-label={accept.label}
          data-tip={accept.label}
          onClick={(event) => (quiet(event), accept.onPress?.())}
          onKeyDown={rowButtonKey}
        >
          {suggestion}
        </button>
      ) : (
        <button
          type="button"
          className="oh-control oh-row-place-word"
          data-kind={word ? "none" : "sign"}
          tabIndex={tab}
          aria-label={choose?.label}
          aria-describedby={statusId}
          data-tip={choose?.label}
          {...menu}
          onClick={open}
          onKeyDown={rowButtonKey}
        >
          {word ? (
            <span className="oh-row-place-status" id={statusId}>
              {word}
            </span>
          ) : null}
          <i className="oh-row-place-arrow" aria-hidden="true" />
        </button>
      )}
      {accept && choose ? (
        <button
          type="button"
          className="oh-control oh-row-place-more"
          tabIndex={tab}
          aria-label={choose.label}
          data-tip={choose.label}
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
          {place.choices.map((choice) => (
            <button
              key={choice.word}
              type="button"
              className="oh-control oh-row-place-option"
              tabIndex={tab}
              data-tip={choice.tip ?? choice.label}
              aria-label={choice.tip ?? choice.label}
              aria-keyshortcuts={choice.shortcut}
              onClick={(event) => (quiet(event), choice.onPress())}
              onKeyDown={rowButtonKey}
            >
              <Icon name={choice.icon} size={18} />
              <span className="oh-row-place-label">{choice.word}</span>
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}
