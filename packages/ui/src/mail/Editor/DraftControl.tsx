import { useId, useRef } from "react";
import { useMeasuredMark } from "../../base/measured-mark.js";
import { Icon } from "../../icons/Icon.js";
import "./draft-control.css";

export interface DraftControlProps {
  /** What a press does now, whole: "Draft reply", "Draft from your text", "Drafting", "Draft again". */
  label: string;
  /** Visible wording when the control is shown with its established accessible name. */
  word?: string;
  /**
   * The same in fewer words: "Draft from text". They are drawn where the foot is narrow, so that it keeps one
   * line, and wherever the whole would still be cut, whatever the foot's width, the language and the text size:
   * the control measures its own word. Its name stays the whole.
   */
  short?: string;
  /** What a press does, with its price, as the pointer's hint: "Draft reply · 15 credits". */
  title: string;
  shortcut?: string;
  /**
   * Its price, where credits are spent: "15 credits". Never standing: it is said beside the control while the pointer
   * or the keys are on it and while it drafts, and under a finger only while it drafts.
   */
  cost?: string;
  /** Nothing to draft from yet: it stands quiet, takes a press all the same, and the app says why. */
  idle?: boolean;
  /** It is drafting: the control rests and takes no press, and keeps the keys of the person who pressed it. */
  busy?: boolean;
  disabled?: boolean;
  /**
   * A press opens a menu of the ways to draft (the draft itself first) instead of drafting: the control says it
   * opens one, and whether it stands open. The app draws the menu out of the control the press hands.
   */
  menu?: { expanded: boolean };
  onPress?: (at: HTMLButtonElement) => void;
}

/** One press writes a draft into the editor. The word says what a press would do with what stands there. */
export function DraftControl({
  label,
  word = label,
  short,
  title,
  shortcut,
  cost,
  idle,
  busy,
  disabled,
  menu,
  onPress,
}: DraftControlProps) {
  const priced = useId();
  const control = useRef<HTMLButtonElement>(null);
  const whole = useRef<HTMLSpanElement>(null);
  /* Where the whole word would still be cut, whatever the foot's width, the control marks itself (`data-cut`). */
  useMeasuredMark(control, whole, "cut", Boolean(short));
  return (
    <span className="oh-draft" data-idle={idle ? "" : undefined} data-busy={busy ? "" : undefined}>
      {cost && !idle ? (
        <span id={priced} className="oh-draft-cost">
          {cost}
        </span>
      ) : null}
      <button
        ref={control}
        type="button"
        className="oh-control oh-draft-control"
        aria-label={label}
        aria-keyshortcuts={shortcut}
        aria-describedby={cost && !idle ? priced : undefined}
        aria-description={title === label ? undefined : title}
        data-tip={title}
        aria-busy={busy || undefined}
        aria-disabled={idle || busy || undefined}
        aria-haspopup={menu ? "menu" : undefined}
        aria-expanded={menu ? menu.expanded : undefined}
        disabled={disabled}
        onClick={busy ? undefined : (event) => onPress?.(event.currentTarget)}
      >
        <Icon name="spark" size={18} />
        <span ref={whole} className="oh-draft-word" data-short={short ? "" : undefined}>
          {word}
        </span>
        {short ? <span className="oh-draft-short">{short}</span> : null}
      </button>
    </span>
  );
}
