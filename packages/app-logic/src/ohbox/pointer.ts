/** The list's pointer: modifier clicks that pick. Each row owns its touch menu. */
import { useCallback, type MouseEvent as ReactMouseEvent } from "react";
import type { PickSet } from "./picks.js";
import type { OhboxListInput, OhboxPointer } from "./types.js";

export function useOhboxPointer(input: OhboxListInput, { togglePick, extendPickTo }: PickSet): OhboxPointer {
  const onRangeClickCapture = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => {
      /* A modifier click picks a row or extends the range without moving the cursor. */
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

  return { onClickCapture: onRangeClickCapture };
}
