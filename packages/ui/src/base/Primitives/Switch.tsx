import type { ReactNode, Ref } from "react";
import { useDescriptionWords } from "../DescriptionWords.js";
import { preventRepeatedEnter } from "../Overlays/composing-key.js";
import "./switch.css";

export interface SwitchProps {
  /** Its name. Shown beside it with `labelled`. */
  label: string;
  description?: string;
  /** The id of an element off the switch that says something about it: read as its description. */
  describedBy?: string;
  on: boolean;
  onChange?: (on: boolean) => void;
  /** Draw the name beside the switch. */
  labelled?: boolean;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/** On or off, at once. Never beside a Save button. */
export function Switch({
  label,
  description,
  describedBy,
  on,
  onChange,
  labelled,
  disabled,
  ref,
}: SwitchProps) {
  const said = useDescriptionWords(describedBy == null ? description : undefined);
  const button = (
    <button
      ref={ref}
      type="button"
      className="oh-control oh-switch"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-description={description}
      aria-describedby={describedBy ?? said.attrs["aria-describedby"]}
      data-tip={description}
      disabled={disabled}
      onClick={() => onChange?.(!on)}
      onKeyDown={preventRepeatedEnter}
    >
      <i className="oh-switch-knob" />
    </button>
  );
  const control: ReactNode = (
    <>
      {button}
      {said.words}
    </>
  );
  if (!labelled) return control;
  return (
    <span className="oh-switch-line">
      <span aria-hidden="true">{label}</span>
      {control}
    </span>
  );
}
