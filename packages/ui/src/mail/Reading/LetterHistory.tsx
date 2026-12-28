import type { ReactNode, Ref } from "react";
import { preventRepeatedEnter } from "../../base/Overlays/composing-key.js";
import { Icon } from "../../icons/Icon.js";
import "./letter-history.css";

export interface LetterHistoryProps {
  /** The handle's word: "Show history", "Hide history", "Show more (33% shown)". */
  label: string;
  /** Folded or shown. Left out where the handle brings the next page of a long letter: it folds nothing. */
  open?: boolean;
  onPress?: () => void;
  /** The quoted part, drawn while it is shown. */
  children?: ReactNode;
  /** Handed to the handle's button, where a caller keeps its place when this folds. */
  buttonRef?: Ref<HTMLButtonElement>;
}

interface LetterHistoryHandleProps extends Omit<LetterHistoryProps, "children"> {
  controls?: string;
}

export function LetterHistoryHandle({ label, open, onPress, controls, buttonRef }: LetterHistoryHandleProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="oh-control oh-history-handle"
      aria-expanded={open}
      aria-controls={controls}
      onKeyDown={preventRepeatedEnter}
      onClick={onPress}
    >
      <Icon name="more" size={16} />
      <span>{label}</span>
    </button>
  );
}

/**
 * Quoted history behind one quiet word, where the quoted part begins; the same handle brings the
 * next page of a very long letter. A button: Enter and Space, no key of its own.
 */
export function LetterHistory({ label, open, onPress, children, buttonRef }: LetterHistoryProps) {
  return (
    <>
      <p className="oh-text oh-history">
        <LetterHistoryHandle label={label} open={open} onPress={onPress} buttonRef={buttonRef} />
      </p>
      {open && children ? <div className="oh-history-quoted">{children}</div> : null}
    </>
  );
}
