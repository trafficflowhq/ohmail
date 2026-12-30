/**
 * THE STREAM'S KEYS while its pane has the keyboard: `j` or ↓ opens the next item and `k` or ↑ the previous one, from
 * the open item, the reading line, or the list cursor before the reading line is measured. A key drives the step, and only
 * the rest reads what it comes to. Never in a field, never with a modifier.
 *
 * THE CURSOR FIRST (`staged`, as the Ohbox's list): the row a step comes to is shown as the cursor's at once, and the
 * stream opens it once that frame is painted. A step before then walks on from the row shown; only the last opens.
 */
import { useEffect, useLayoutEffect, useRef } from "react";
import { modalIsOpen, pageModal } from "@ohmail/app-logic/session/modal-gate";
import type { StagedCursor } from "@ohmail/app-logic/ohbox";
import { streamWritingTarget, type StreamModel } from "@ohmail/app-logic/streams";
import { walkKey } from "../ohbox/staging.js";
import { buttonRow } from "../place-list/ListColumn.js";

/**
 * The item a step goes to: the next or the previous one of the stream, from the row shown ahead of the stream (`ahead`),
 * the open one or the current one.
 */
export function stepOf(model: StreamModel, by: 1 | -1, ahead: string | null = null): string | null {
  for (const id of [ahead, model.openId, model.current, model.standingId]) {
    if (id === null) continue;
    const at = model.items.findIndex((m) => m.id === id);
    if (at >= 0) return model.items[at + by]?.id ?? null;
  }
  return by === 1 ? (model.items[0]?.id ?? null) : null;
}

export function useStreamKeys(
  on: boolean,
  root: Element | null,
  model: StreamModel,
  staged?: StagedCursor,
): void {
  const latest = useRef(model);
  // Only a committed render reaches here: a suspended one never steps what is on screen.
  useLayoutEffect(() => {
    latest.current = model;
  }, [model]);
  useEffect(() => {
    const win = root?.ownerDocument.defaultView;
    if (!on || !win) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || streamWritingTarget(e.target)) return;
      // A dialog over the stream owns the key: read the gate at every step, not at render.
      if (modalIsOpen() || pageModal(win.document)) return;
      // One shared reading: composing keys and modified ones are not steps, so nothing of the stream acts.
      const step = walkKey(e);
      if (step !== 1 && step !== -1) return;
      /* On a row, or on one of its small buttons: the step starts at that row. */
      const at = e.target instanceof HTMLElement && e.target.closest(".fr-list") ? e.target : null;
      const row = at && (at.closest<HTMLElement>(".oh-row[data-id]") ?? buttonRow(at));
      const to = stepOf(latest.current, step, staged?.read() ?? row?.dataset.id ?? null);
      if (to === null) return;
      e.preventDefault();
      if (staged) staged.stage(to, () => latest.current.stepTo(to), step);
      else latest.current.stepTo(to);
    };
    win.addEventListener("keydown", onKey);
    return () => win.removeEventListener("keydown", onKey);
  }, [on, root, staged]);
}
