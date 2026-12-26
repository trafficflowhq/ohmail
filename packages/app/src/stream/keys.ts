/**
 * THE STREAM'S KEYS while its pane has the keyboard: `j` or ↓ opens the next item and `k` or ↑ the previous one, from
 * the open item, the reading line, or the list cursor before the reading line is measured. A key drives the step, and only
 * the rest reads what it comes to. Never in a field, never with a modifier.
 *
 * THE CURSOR FIRST (`staged`, as the Ohbox's list): the row a step comes to is shown as the cursor's at once, and the
 * stream opens it once that frame is painted. A step before then walks on from the row shown; only the last opens.
 */
import { useEffect, useRef } from "react";
import { isTypingTarget } from "@ohmail/app-logic/keys";
import { modalIsOpen, pageModal } from "@ohmail/app-logic/session/modal-gate";
import type { StagedCursor } from "@ohmail/app-logic/ohbox";
import type { StreamModel } from "@ohmail/app-logic/streams";

/** The keys that step the stream, and which way. */
const STEPS: ReadonlyMap<string, 1 | -1> = new Map([
  ["j", 1],
  ["ArrowDown", 1],
  ["k", -1],
  ["ArrowUp", -1],
]);

/**
 * The item a step goes to: the next or the previous one of the stream, from the row shown ahead of the stream (`ahead`),
 * the open one or the current one.
 */
export function stepOf(model: StreamModel, by: 1 | -1, ahead: string | null = null): string | null {
  const from = ahead ?? model.openId ?? model.current ?? model.standingId;
  const at = from === null ? -1 : model.items.findIndex((m) => m.id === from);
  if (at < 0) return by === 1 ? (model.items[0]?.id ?? null) : null;
  return model.items[at + by]?.id ?? null;
}

export function useStreamKeys(
  on: boolean,
  root: Element | null,
  model: StreamModel,
  staged?: StagedCursor,
): void {
  const latest = useRef(model);
  latest.current = model;
  useEffect(() => {
    const win = root?.ownerDocument.defaultView;
    if (!on || !win) return;
    const onKey = (e: KeyboardEvent): void => {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey ||
        isTypingTarget(e.target)
      ) {
        return;
      }
      // Caps Lock or Shift-less capitals: a character key is read in lowercase, named keys as they are.
      const by = STEPS.get(e.key.length === 1 ? e.key.toLowerCase() : e.key);
      if (by === undefined) return;
      // A dialog over the stream owns the key: read the gate at every step, not at render.
      if (modalIsOpen() || pageModal(win.document)) return;
      const row =
        e.target instanceof HTMLElement ? e.target.closest<HTMLElement>(".fr-list .oh-row[data-id]") : null;
      const to = stepOf(latest.current, by, staged?.read() ?? row?.dataset.id ?? null);
      if (to === null) return;
      e.preventDefault();
      if (staged) staged.stage(to, () => latest.current.stepTo(to), by);
      else latest.current.stepTo(to);
    };
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [on, root, staged]);
}
