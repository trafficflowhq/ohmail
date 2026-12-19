import { useLayoutEffect, useRef, useState } from "react";
import { useEngineOrNull, useSyncStatus } from "@ohmail/app-logic/engine/context";
import type { useOhboxModel } from "@ohmail/app-logic/ohbox";
import { type OhboxStartup, type SavedOhbox, useSaveViewport } from "./SavedOhbox.js";

type ListModel = ReturnType<typeof useOhboxModel>;
export const positionOf = (model: ListModel, id: string) =>
  model.navRows.findIndex(({ members }) => members.some((message) => message.id === id));

/** Match the old position by message even if the conversation is now folded under another row. */
function handoffAnchor(model: ListModel, saved: SavedOhbox) {
  const { anchor } = saved;
  const at = positionOf(model, anchor.id);
  if (at >= 0) return { at, offset: anchor.offset };
  const rows = saved.groups.flatMap((group) => group.rows);
  const original = rows.findIndex((row) => row.id === anchor.id);
  const shift = anchor.offset - (rows[original]?.offset ?? anchor.offset);
  for (let distance = 1; distance < rows.length; distance++) {
    for (const index of [original + distance, original - distance]) {
      const row = rows[index];
      if (!row) continue;
      const at = positionOf(model, row.id);
      if (at >= 0) return { at, offset: row.offset === undefined ? anchor.offset : row.offset + shift };
    }
  }
  return null;
}

// The opening pane and its replacement can be different React instances. Keep
// the press with the launch until the last pane actually leaves.
const panes = new WeakMap<OhboxStartup["launch"], number>();

export function useHandoff(startup: OhboxStartup, model: ListModel, replacing: boolean) {
  const saved = startup.launch.saved;
  const restored = useRef(saved !== null);
  const sync = useSyncStatus();
  const engine = useEngineOrNull();
  const local = Boolean(startup.mirror && engine?.localCopyRead());
  const printed = !replacing && (model.surface === "content" || model.surface === "empty");
  const pressed = startup.launch.pressed;
  const position = saved ? positionOf(model, saved.anchor.id) : -1;
  const settled = model.listInput.settled;
  // A mirror can resolve a press from the local read alone. The desktop waits for its
  // existing settled signal when a conversation's current target is still unknown.
  const ready =
    !replacing &&
    (startup.mirror
      ? local
      : printed && (!saved || settled || sync.failures > 0 || (position >= 0 && pressed === null)));
  useLayoutEffect(() => {
    if (!startup.mirror || !startup.launch.saved) return;
    const launch = startup.launch;
    panes.set(launch, (panes.get(launch) ?? 0) + 1);
    return () => {
      const remaining = (panes.get(launch) ?? 1) - 1;
      if (remaining) panes.set(launch, remaining);
      else {
        panes.delete(launch);
        queueMicrotask(() => {
          if (!panes.has(launch) && launch.saved) startup.released?.();
        });
      }
    };
  }, [startup]);
  const [revealed, setRevealed] = useState(false);
  const seeking = useRef(false);
  const toTop = useRef(false);

  useLayoutEffect(() => {
    if (!ready) return;
    const el = model.listScrollerRef.current;
    if (el && saved) {
      const target = saved.atTop || toTop.current ? null : handoffAnchor(model, saved);
      if (toTop.current) el.scrollTop = 0;
      const row = target && model.navRows[target.at];
      const node =
        row &&
        Array.from(el.querySelectorAll<HTMLElement>(".oh-row[data-id]")).find(
          (node) => node.dataset.id === row.openTarget.id,
        );
      if (node && target) {
        const preview = el.parentElement?.querySelector(".ob-held .ob-scroll");
        const top = (preview ?? el).getBoundingClientRect().top;
        el.scrollTop += node.getBoundingClientRect().top - top - target.offset;
      } else if (target && !seeking.current) {
        const index = target.at - model.groupedResurfaced.length;
        if (index >= 0) {
          seeking.current = true;
          model.win.scrollTo(
            index < model.newCount ? model.newBase + index : model.prevBase + index - model.newCount,
          );
          return;
        }
      }
      if (startup.mirror && startup.launch.pressed !== null && local) {
        const at = positionOf(model, startup.launch.pressed);
        const row = model.navRows[at];
        startup.launch.pressed = null;
        // Replay directly. A staged cursor can disappear with the opening pane.
        if (row) model.pressRow(row, true);
      }
      startup.launch.saved = null;
      startup.released?.();
      setRevealed(true);
    }
    if (settled && startup.launch.pressed !== null) {
      const at = positionOf(model, startup.launch.pressed);
      startup.launch.pressed = null;
      const row = model.navRows[at];
      if (row) model.pressRow(row);
    }
  }, [model, ready, saved, settled, startup, local]);

  const held = revealed ? null : saved;

  useSaveViewport(startup, model, ready && !held);

  const jumpWhileHeld =
    startup.mirror && held?.jumpBack
      ? () => {
          startup.launch.pressed = null;
          toTop.current = true;
        }
      : undefined;
  return { held, ready, restored: restored.current, jumpWhileHeld };
}
