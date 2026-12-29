import type { ReactNode, Ref } from "react";
import { Button, Field } from "../../base/index.js";
import { isComposingKey } from "../../base/Overlays/composing-key.js";
import "./add-panel.css";

export interface AddPanelProps {
  /** Names the field: "New tag". */
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  /** The word that adds what is written; Enter in the field does the same. */
  add: { label: string; disabled?: boolean; onPress: () => void };
  onEscape?: () => void;
  /** Why it cannot be added, under the field. */
  refusal?: string;
  /** What leads the field: a tag's dot. */
  lead?: ReactNode;
  name?: string;
  maxLength?: number;
  /** The field itself, for the app to put the keys in it. */
  ref?: Ref<HTMLInputElement | HTMLTextAreaElement>;
}

/** What a page's list takes next, written and added at the page's foot, in the panel its other pages have their verbs in. */
export function AddPanel({ label, add, onEscape, lead, ...field }: AddPanelProps) {
  return (
    <div
      className="oh-addpanel"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isComposingKey(event.nativeEvent) || !onEscape || !field.value) return;
        event.stopPropagation();
        onEscape();
      }}
    >
      {lead}
      <Field {...field} label={label} bare refusalAlert onEnter={add.onPress} />
      <Button disabled={add.disabled} onPress={add.onPress}>
        {add.label}
      </Button>
    </div>
  );
}
