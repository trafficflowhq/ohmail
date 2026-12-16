/** The list's pointer: the long press that starts a selection on a phone, and the modifier clicks that pick. */
import { useCallback, type MouseEvent as ReactMouseEvent } from "react";
import { useRowHold } from "../lists/row-hold.js";
import type { PickSet } from "./picks.js";
import type { OhboxListInput, OhboxPointer } from "./types.js";

export function useOhboxPointer(input: OhboxListInput, { togglePick, extendPickTo }: PickSet): OhboxPointer {
  const hold = useRowHold((e) => {
    const target = e.target as HTMLElement;
    const id = target.closest<HTMLElement>(input.rowSelector)?.dataset.id;
    if (!id || (input.avatarSelector !== null && target.closest(input.avatarSelector))) return;
    return () => togglePick(id);
  });

  const onRangeClickCapture = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      /* ⌘/Ctrl TOGGLES ONE ROW AND NEVER MOVES THE CURSOR — the standard single-pick every list
       on both platforms has, and until now the only modifier-less way to pick was the keyboard
       (`x` at the cursor), so a mouse user could build a RANGE and could not build a scattered
       set. ⇧ still extends. Both are additive; neither opens the message. */
      const pick = e.shiftKey ? extendPickTo : e.metaKey || e.ctrlKey ? togglePick : null;
      if (!pick) return;
      const id = (e.target as HTMLElement).closest<HTMLElement>(input.rowSelector)?.dataset.id;
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      pick(id);
    },
    [extendPickTo, togglePick, input.rowSelector],
  );

  return {
    ...hold,
    onClickCapture: (e) => {
      hold.onClickCapture(e);
      if (!e.defaultPrevented) onRangeClickCapture(e);
    },
  };
}
