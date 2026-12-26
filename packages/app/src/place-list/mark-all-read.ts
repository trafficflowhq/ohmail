/**
 * MARK ALL READ, FOR A LIST THAT SHOWS UNREAD MAIL: every unread letter the list shows turns read in one step, and the
 * report's Undo turns back exactly those, so mail read before the press stays read (the Ohbox's own Mark all read).
 * Null where no room is on to press through.
 */
import { useContext } from "react";
import { dispatchMarkAllRead, dispatchMarkAllUndo } from "@ohmail/app-logic/reading";
import { FrameContext } from "../frame/commands.js";
import { usePressWhereOn } from "../frame/room.js";
import { useText } from "../text/index.js";

const UNDO_MS = 6000;

export function useMarkAllRead(): ((ids: readonly string[]) => void) | null {
  const press = usePressWhereOn();
  const engine = useContext(FrameContext)?.api?.host.engine;
  const words = useText("markAll");
  if (press === null || engine === undefined) return null;
  return (ids) => {
    if (ids.length === 0) return;
    dispatchMarkAllRead((m) => engine.mutate(m), ids);
    press.undoToast(words("done", { count: ids.length }), {
      action: words("undo"),
      undo: true,
      onAction: () => void dispatchMarkAllUndo((m) => engine.mutate(m), ids, null),
      duration: UNDO_MS,
    });
  };
}

/** The letters of a list that are unread, by id: what its Mark all read turns read. */
export function unreadIdsOf(rows: readonly { readonly id: string; readonly unread: boolean }[]): string[] {
  // A letter under two tags shows twice in the flattened list; its id counts once, in first-seen order.
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.unread) ids.add(row.id);
  }
  return [...ids];
}
