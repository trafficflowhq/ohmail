/**
 * THE LETTERS BESIDE THE CURSOR ARE READ AHEAD, so an arrow lands on a letter whose text is already here: the next
 * {@link AHEAD} rows the cursor walks toward, and the one it came from. Asked once the browser is idle after the
 * cursor moved, never in the press's own work, and as background reads (`bodiesAhead`): a press on one still jumps
 * the queue, and a text already here asks nothing. Bounded by the rows named, never the list.
 */
import { useEffect, useRef } from "react";
import { useEngineOrNull } from "../engine/index.js";

/** How many rows ahead of the cursor, in the way it walks. */
export const AHEAD = 3;

/** The rows read ahead of the cursor at `at` walking `way`: the next {@link AHEAD}, then the one behind. */
export function rowsAhead(order: readonly string[], at: number, way: 1 | -1): string[] {
  if (at < 0) return [];
  const rows: string[] = [];
  for (let step = 1; step <= AHEAD; step++) {
    const id = order[at + way * step];
    if (id !== undefined) rows.push(id);
  }
  const behind = order[at - way];
  if (behind !== undefined) rows.push(behind);
  return rows;
}

type Idle = {
  requestIdleCallback?: (run: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/** Reads ahead the rows beside `cursor` in `order`, the list's own rows in the order it draws them. */
export function useBodiesAhead(order: readonly string[], cursor: string | null): void {
  const engine = useEngineOrNull();
  const way = useRef<{ cursor: string | null; at: number; dir: 1 | -1 }>({ cursor: null, at: -1, dir: 1 });
  useEffect(() => {
    const at = cursor === null ? -1 : order.indexOf(cursor);
    // A list refresh keeps the same cursor: it walks the way it walked, not the way the new array suggests.
    // A cursor that is missing or gone resets to the forward way, as before.
    const dir: 1 | -1 =
      at < 0
        ? 1
        : way.current.cursor === cursor
          ? way.current.dir
          : way.current.at >= 0 && at < way.current.at
            ? -1
            : 1;
    way.current = { cursor, at, dir };
    const rows = rowsAhead(order, at, dir);
    /* An engine that cannot read ahead (a test's hand-made one) is left to read on demand. */
    if (!engine || rows.length === 0 || typeof engine.bodiesAhead !== "function") return undefined;
    const host = globalThis as Idle;
    const run = () => void engine.bodiesAhead(rows);
    if (host.requestIdleCallback && host.cancelIdleCallback) {
      const handle = host.requestIdleCallback(run, { timeout: 1000 });
      return () => host.cancelIdleCallback?.(handle);
    }
    const handle = setTimeout(run, 200);
    return () => clearTimeout(handle);
  }, [engine, order, cursor]);
}
