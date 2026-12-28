import { useId, type MouseEventHandler, type Ref } from "react";
import { useDescriptionWords } from "../DescriptionWords.js";
import "./slot.css";

export interface SlotProps {
  /** The word. Where nobody has chosen, it says what is missing. */
  children: string;
  /** `fill`: a proposal, until it is decided. `done`: decided. `none`: nobody has chosen. Left out: a word that opens a menu. */
  kind?: "fill" | "done" | "none";
  /** Names it where the word alone does not. */
  label?: string;
  /** Include the current choice before the field name. */
  nameValue?: boolean;
  /** What a press opens. null: no popup, the press acts at once or shows and hides what stands under the word. */
  popup?: "menu" | "dialog" | null;
  /** Whether its popup, or what it shows in place, stands open. */
  expanded?: boolean;
  /** It stands on a row of a list. */
  listed?: boolean;
  /** The id of the sentence that says more of it (a state beside it): said after its name. */
  describedBy?: string;
  /** Read after the name when it says more than the visible word (the current choice). */
  description?: string;
  /** It cannot be pressed now (what it would change is held): said so, drawn as an off line's control. */
  disabled?: boolean;
  onPress?: MouseEventHandler<HTMLButtonElement>;
  ref?: Ref<HTMLButtonElement>;
}

/** A word you can press: a place in a sentence, a window in the setup, a date. It opens a menu. */
export function Slot({
  children,
  kind,
  label,
  nameValue,
  popup = "menu",
  expanded,
  listed,
  describedBy,
  description,
  disabled,
  onPress,
  ref,
}: SlotProps) {
  // The visible word is often the very description (the current choice): it describes the button itself, once.
  const word = useId();
  const own = !describedBy && description !== undefined && description === children;
  const said = useDescriptionWords(describedBy || own ? undefined : description);
  const button = (
    <button
      ref={ref}
      type="button"
      className="oh-control oh-slot"
      data-kind={kind}
      data-listed={listed ? "" : undefined}
      aria-label={nameValue && label && label !== children ? `${children} · ${label}` : label}
      data-tip={label}
      aria-haspopup={popup ?? undefined}
      aria-expanded={popup === null ? expanded : (expanded ?? false)}
      aria-describedby={describedBy ?? (own ? word : said.attrs["aria-describedby"])}
      aria-description={description}
      disabled={disabled}
      onClick={onPress}
    >
      {own ? <span id={word}>{children}</span> : children}
      {kind === "done" ? null : <i className="oh-slot-arrow" aria-hidden="true" />}
    </button>
  );
  return said.words ? (
    <>
      {button}
      {said.words}
    </>
  ) : (
    button
  );
}
