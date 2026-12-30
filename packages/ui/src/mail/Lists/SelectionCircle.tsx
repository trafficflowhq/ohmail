import type { CSSProperties, ReactNode } from "react";
import { rowButtonKey, type RowHoldProps } from "./row-clicks.js";
import { Icon } from "../../icons/Icon.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import "./selection-circle.css";

export interface CircleSelection {
  label: string;
  /** What the circle picks, spoken after its name so same-sender letters stay told apart. */
  description?: string;
  active: boolean;
  onPress: (extend: boolean) => void;
}

export function SelectionCircle({
  selection,
  picked = false,
  hold,
  style,
  tab,
  children,
}: {
  selection: CircleSelection;
  picked?: boolean;
  /** Under a finger: a hold on the picture is the row's hold. */
  hold?: RowHoldProps;
  style?: CSSProperties;
  /** The row's tabIndex for its buttons: a row outside the Tab order keeps its circle out too. */
  tab?: number;
  children?: ReactNode;
}) {
  const said = useDescriptionWords(selection.description);
  return (
    <button
      type="button"
      className="oh-control oh-selection-circle"
      style={style}
      tabIndex={tab}
      aria-label={selection.label}
      {...said.attrs}
      data-tip=""
      aria-pressed={picked}
      data-selection-active={selection.active ? "" : undefined}
      {...hold}
      onClick={(event) => {
        event.stopPropagation();
        selection.onPress(event.shiftKey);
      }}
      onKeyDown={rowButtonKey}
    >
      {children}
      {said.words}
    </button>
  );
}

export function SelectionMark() {
  return (
    <span className="oh-selection-circle-mark" aria-hidden="true">
      <Icon name="check" size={18} />
    </span>
  );
}
