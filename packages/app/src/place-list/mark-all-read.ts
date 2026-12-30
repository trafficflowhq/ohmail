/**
 * MARK ALL READ, FOR A LIST THAT SHOWS UNREAD MAIL: every unread letter the list shows turns read in one step, and the
 * report's Undo turns back exactly those, so mail read before the press stays read (the Ohbox's own Mark all read).
 * Null where no room is on to press through.
 */
import { usePressWhereOn } from "../frame/room.js";
import { useText } from "../text/index.js";

export function useMarkAllRead(): ((ids: readonly string[]) => void) | null {
  const press = usePressWhereOn();
  const words = useText("markAll");
  if (press === null) return null;
  return (ids) => {
    if (ids.length > 0) press.markAllRead(ids, words("done", { count: ids.length }));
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
