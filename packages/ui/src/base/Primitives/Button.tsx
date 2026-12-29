import type { MouseEventHandler, Ref } from "react";
import { Icon, type IconName } from "../../icons/Icon.js";
import { preventRepeatedEnter } from "../Overlays/composing-key.js";
import "../Overlays/tip.js";
import "./button.css";
import { activeShortcut, KeyHint } from "./KeyHint.js";

interface ButtonLook {
  /** `ink`: the one capsule of a view. `two`: a second button. `quiet`: a word that acts. `inline`: an action in a status line. */
  kind?: "ink" | "two" | "quiet" | "inline";
  /** `s` small, `l` a decision. Left out: the button's own height. */
  size?: "s" | "l";
  /** The paper-colored secondary action for a page on the stage. */
  surface?: "sheet";
  /** A long word on a narrow column wraps, and the button grows to hold it. Left out: one line. */
  wrap?: boolean;
  /**
   * A mark after the word: the arrow of a control that opens a short menu, or the way off once what it opens
   * has been set. It is drawn, never said: the word and the control's state say what a press does.
   */
  mark?: IconName;
  /** The key that runs it, as it is printed. */
  keyHint?: string;
  /** Key printed in the tip and the hold hints where a sequence has no ARIA spelling. */
  shortcutHint?: string;
  /**
   * What there is to know beside its name (what it acts on, why it rests): its tip, and said to a screen reader as
   * its description unless `describedBy` names one. Never drawn as a `title`: the tip is ours.
   */
  title?: string;
  /**
   * The tip's own words where they only say the name in fewer words: drawn, and said to nobody. A button that
   * shows an icon alone has its name for a tip without being handed one.
   */
  tip?: string;
  describedBy?: string;
  /** Show the key whatever the face says. */
  keyShown?: boolean;
  /** The key that runs it, in `aria-keyshortcuts`' own spelling ("c", "Shift+A"): said to a screen reader, never drawn. */
  shortcut?: string;
}

/** A button that runs something. */
interface ButtonRuns {
  href?: never;
  /** A toggle that is held. Left out: no toggle. */
  pressed?: boolean;
  /** Off. While it works, the app hands in the working label and sets this. */
  disabled?: boolean;
  /**
   * Under way after its own press: it stays where it is, takes no second press and says that it is busy. It is
   * off to a screen reader and to the eye, yet keeps the keys: a button the browser itself turns off can drop
   * the keys of the person who pressed it. A form's submit button stays its submit button while busy and sends
   * nothing: Enter in a field of the form reaches it and is cancelled there.
   */
  busy?: boolean;
  /**
   * Off for now, yet a stop of the keys: its hint can say why, and the keys stay on a button that its own press
   * turned off. It takes no press. `disabled` wins over it.
   */
  resting?: boolean;
  /** What it opens, said to a screen reader, and whether that stands open. */
  opens?: "menu" | "dialog";
  /** Whether what it opens stands open. Without `opens`: what it shows and hides in place, shown or not. */
  expanded?: boolean;
  /** The id of what it shows and hides in place: said to a screen reader as what the control acts on. */
  controls?: string;
  type?: "button" | "submit";
  /**
   * Whether Tab stops on it. False for a button of a group that holds one stop of Tab and moves the keys between
   * its buttons by the arrows. Left out: it is a stop.
   */
  stop?: boolean;
  outside?: never;
  onFollow?: never;
  onPress?: MouseEventHandler<HTMLButtonElement>;
  ref?: Ref<HTMLButtonElement>;
  /** Its press sends what is being written; `refused` while it would send nothing and say why. */
  sends?: boolean | "refused";
}

/** A way to another place: a link to its address, drawn as the button, that works before any script runs. */
interface ButtonGoes {
  /** The address it goes to. */
  href: string;
  /**
   * The address is another site's: it opens beside the app, and that site is told nothing of where the person came
   * from and is handed no way back into the app's window. It draws the design's sign for a way that leaves after
   * its word by itself (`go`), unless it is handed another `mark`.
   */
  outside?: boolean;
  /** Record that the person followed the link without taking over its navigation. */
  onFollow?: MouseEventHandler<HTMLAnchorElement>;
  pressed?: never;
  disabled?: never;
  busy?: never;
  resting?: never;
  opens?: never;
  expanded?: never;
  type?: never;
  stop?: never;
  onPress?: never;
  sends?: never;
  ref?: Ref<HTMLAnchorElement>;
}

/** A button says a word, or it shows an icon alone and then carries its name. */
export type ButtonProps = ButtonLook &
  (ButtonRuns | ButtonGoes) &
  (
    | { children: string; icon?: IconName; label?: string }
    | { icon: IconName; label: string; children?: never }
  );

/** An ink capsule, a second button, or a word that acts; with an address, a link drawn the same. */
export function Button(props: ButtonProps) {
  const { kind = "ink", size, keyHint, keyShown, shortcut, icon, label, children } = props;
  const mark = props.mark ?? (props.href !== undefined && props.outside ? "go" : undefined);
  const look = {
    className: "oh-control oh-button",
    "data-kind": kind,
    "data-size": size,
    "data-surface": props.surface,
    "data-wrap": props.wrap ? "" : undefined,
    "data-bare": children === undefined ? "" : undefined,
    "data-mark": mark ? "" : undefined,
    "aria-label": label,
    "aria-describedby": props.describedBy,
    "aria-description":
      props.title && !props.describedBy && props.title !== (label ?? children) ? props.title : undefined,
    "data-tip": props.tip ?? props.title ?? label,
    "aria-keyshortcuts": activeShortcut(props),
    "data-shortcut-hint": props.disabled
      ? undefined
      : (props.shortcutHint ?? (shortcut ? keyHint : undefined)),
  };
  const inside = (
    <>
      {icon ? <Icon name={icon} size={20} /> : null}
      {children === undefined ? null : <span>{children}</span>}
      {mark ? <Icon name={mark} size={16} className="oh-button-mark" /> : null}
      {keyHint ? (
        <KeyHint shown={keyShown} unsaid>
          {keyHint}
        </KeyHint>
      ) : null}
    </>
  );
  if (props.href !== undefined) {
    return (
      <a
        ref={props.ref}
        href={props.href}
        onClick={props.onFollow}
        target={props.outside ? "_blank" : undefined}
        rel={props.outside ? "noopener noreferrer" : undefined}
        {...look}
      >
        {inside}
      </a>
    );
  }
  const { pressed, disabled, busy, opens, expanded, type = "button", stop, onPress, ref } = props;
  const held = busy || props.resting;
  return (
    <button
      ref={ref}
      type={type}
      {...look}
      data-sends={props.sends === true ? "" : props.sends || undefined}
      aria-pressed={pressed}
      aria-haspopup={opens}
      aria-expanded={opens ? (expanded ?? false) : expanded}
      aria-controls={props.controls}
      aria-busy={busy ? true : undefined}
      aria-disabled={held ? true : undefined}
      disabled={disabled}
      tabIndex={stop === false ? -1 : undefined}
      onKeyDown={type === "button" && expanded !== undefined && !opens ? preventRepeatedEnter : undefined}
      onClick={held ? (event) => event.preventDefault() : onPress}
    >
      {inside}
    </button>
  );
}
