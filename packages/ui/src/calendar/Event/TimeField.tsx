import type { KeyboardEventHandler, MouseEventHandler, Ref } from "react";
import "./time-field.css";

export interface TimeFieldProps {
  label: string;
  /** The time as it is typed: the app reads it, and what cannot be read stays to be put right. */
  value: string;
  onChange?: (value: string) => void;
  /** Opens the list of times; left out, there is none. */
  onPress?: MouseEventHandler<HTMLInputElement>;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  onLeave?: () => void;
  /** Whether the list of times stands open. */
  expanded?: boolean;
  /** What is typed is no time that can be taken. */
  refused?: boolean;
  /** The id of the line that says why, or what will happen. */
  describedBy?: string;
  ref?: Ref<HTMLInputElement>;
}

/** A time, typed or picked from a list: an event's, and a letter's. */
export function TimeField({
  label,
  value,
  onChange,
  onPress,
  onKeyDown,
  onLeave,
  expanded,
  refused,
  describedBy,
  ref,
}: TimeFieldProps) {
  return (
    <div className="oh-timefield" data-open={expanded ? "" : undefined}>
      <input
        ref={ref}
        className="oh-control oh-timefield-input"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={value}
        aria-label={label}
        aria-invalid={refused ? true : undefined}
        aria-describedby={describedBy}
        aria-haspopup={onPress ? "dialog" : undefined}
        aria-expanded={onPress ? expanded : undefined}
        onChange={(e) => onChange?.(e.target.value)}
        onClick={onPress}
        onKeyDown={onKeyDown}
        onBlur={onLeave}
      />
    </div>
  );
}
