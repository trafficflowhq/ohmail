import { useId, type MouseEventHandler, type ReactNode, type Ref } from "react";
import { Icon, type IconName } from "../../icons/Icon.js";
import { DescriptionWords } from "../DescriptionWords.js";
import { Dot } from "../Primitives/Dot.js";
import { KeyHint } from "../Primitives/KeyHint.js";
import { TagDot } from "../Primitives/TagDot.js";
import "./menu.css";

export interface MenuItemProps {
  /** The verb, or the choice. */
  children: string;
  label?: string;
  className?: string;
  description?: string;
  /** Said when the name alone cannot tell this choice from its neighbours. */
  spokenDescription?: string;
  icon?: IconName;
  /** A person or a coloured mark alongside the choice. */
  leading?: ReactNode;
  /** A note at the right: when, how many. */
  note?: string;
  /** Show the label and note on separate, truncated lines. */
  stacked?: boolean;
  /** The key that runs it, as it is printed. */
  keyHint?: string;
  shortcut?: string;
  opens?: "dialog" | "menu";
  shortcutHint?: string;
  /** One of a few choices: whether this is the taken one. Left out: a verb. */
  checked?: boolean;
  /** Use the kit check icon for the current choice. */
  checkmark?: boolean;
  /** With `checked`: one of several that may all be taken (a tag), not one of a few. */
  many?: boolean;
  /** Switches in place; the leading mark alone shows the state. */
  stay?: boolean;
  disabled?: boolean;
  /** A tag of the person's own under a place: indented, with the tag's dot in this hue. */
  hue?: number;
  /** Led by the dot: hot when it wants you. Its words may then take two lines. */
  dot?: "hot" | "ink";
  ref?: Ref<HTMLButtonElement>;
  onPress?: MouseEventHandler<HTMLButtonElement>;
}

/** One line of a menu. */
export function MenuItem({
  children,
  label,
  className,
  description,
  spokenDescription,
  icon,
  leading,
  note,
  stacked,
  keyHint,
  shortcut,
  opens,
  shortcutHint,
  checked,
  checkmark,
  many,
  stay,
  disabled,
  hue,
  dot,
  ref,
  onPress,
}: MenuItemProps) {
  const descriptionId = useId();
  // A note under a plainly named row has no other spoken place: let it be the description.
  const noteSpoken = Boolean(note) && !description && label === children;
  // A spoken description has no printed place, so it lives in hidden words beside the button.
  const spokenHidden = !description && !noteSpoken && Boolean(spokenDescription);
  const button = (
    <button
      ref={ref}
      type="button"
      className={className ? `oh-control oh-menu-item ${className}` : "oh-control oh-menu-item"}
      role={checked === undefined ? "menuitem" : many ? "menuitemcheckbox" : "menuitemradio"}
      aria-checked={checked}
      aria-haspopup={opens}
      aria-keyshortcuts={disabled ? undefined : shortcut}
      data-shortcut-hint={shortcut ? (shortcutHint ?? keyHint) : undefined}
      aria-label={label ?? (description ? children : undefined)}
      aria-describedby={description || noteSpoken || spokenDescription ? descriptionId : undefined}
      disabled={disabled}
      data-sub={hue === undefined ? undefined : ""}
      data-stacked={stacked ? "" : undefined}
      data-dot={dot ? "" : undefined}
      data-checkmark={checkmark ? "" : undefined}
      data-stay={stay ? "" : undefined}
      onClick={onPress}
    >
      {checkmark ? <Icon name="check" size={20} /> : null}
      {icon ? <Icon name={icon} size={20} /> : null}
      {dot ? <Dot kind={dot} /> : null}
      {hue === undefined ? null : <TagDot hue={hue} />}
      {leading}
      <span className="oh-menu-word">
        {children}
        {description ? (
          <small id={descriptionId} className="oh-menu-item-description">
            {description}
          </small>
        ) : null}
      </span>
      {note ? (
        <small id={noteSpoken ? descriptionId : undefined} className="oh-menu-item-note">
          {note}
        </small>
      ) : null}
      {keyHint ? <KeyHint unsaid>{keyHint}</KeyHint> : null}
    </button>
  );
  return spokenHidden ? (
    <>
      {button}
      <DescriptionWords id={descriptionId} text={spokenDescription ?? ""} />
    </>
  ) : (
    button
  );
}
