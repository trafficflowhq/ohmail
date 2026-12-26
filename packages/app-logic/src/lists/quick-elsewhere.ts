/**
 * THE REST OF THE MAIL under a list's words, once Enter widened them: this device's matches at once, then the
 * mailbox's own (the store Search asks, newest first) as they land, the whole group newest first as every list is.
 * A letter the list itself holds is never repeated.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { storeInstantOf, StoreSearchWalker, type OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { useEngineOrNull } from "../engine/context.js";
import { useQuickStore, quickTerms, useQuickState, type QuickPlace } from "./quick-find.js";

/** How many of the rest the list shows: Search, a press away, has them all. */
export const ELSEWHERE_MAX = 40;
const NOTHING: readonly EngineMessage[] = [];
const idle = () => 0;

export function useQuickElsewhere(place: QuickPlace, enabled = true): readonly EngineMessage[] {
  const engine = useEngineOrNull();
  const { quickHeld } = useQuickStore();
  const { words, widened } = useQuickState(place);
  const asked = enabled && widened && quickTerms(words).length > 0 ? words.trim() : "";
  const walker = useMemo(() => (engine ? new StoreSearchWalker(engine) : null), [engine]);
  /* This device's index answers once it is built: a large mailbox builds it in slices after the first ask. Heard
     only while the rest of the mail is asked. */
  const asking = engine !== null && asked !== "" ? engine : null;
  const follow = useCallback((tell: () => void) => asking?.subscribe(tell) ?? (() => undefined), [asking]);
  const indexRev = useSyncExternalStore(follow, () => asking?.searchIndexRevision() ?? 0, idle);
  /* One read of the held set per render: both memos below take it as input, so a new set asks again. */
  const held = quickHeld(place);
  const local = useMemo(() => deviceRows(engine, asked, held, indexRev), [engine, asked, indexRev, held]);
  const stored = useStoreRows(walker, asked, place);
  return useMemo(() => {
    if (asked === "") return NOTHING;
    const seen = new Set<string>();
    const rest: EngineMessage[] = [];
    for (const m of [...local, ...stored]) {
      if (held.has(m.id) || seen.has(m.id)) continue;
      seen.add(m.id);
      rest.push(m);
    }
    return rest.sort(newestFirst).slice(0, ELSEWHERE_MAX);
  }, [asked, local, stored, held]);
}

/** Newest first, as the lists above it: the letter's arrival, then its id. */
function newestFirst(
  a: EngineMessage,
  b: EngineMessage,
  resolve: (m: EngineMessage) => number = storeInstantOf,
): number {
  const at = resolve(b) - resolve(a);
  return at !== 0 ? at : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * This device's matches at the index's revision `_indexRev`, asked without the list's own letters and newest first, so
 * the room under the list goes to the rest of the mail.
 */
function deviceRows(
  engine: OhmailEngine | null,
  asked: string,
  held: ReadonlySet<string>,
  _indexRev: number,
): readonly EngineMessage[] {
  if (!engine || asked === "") return NOTHING;
  try {
    const cache = new Map<EngineMessage, number>();
    const resolve = (m: EngineMessage): number => {
      const cached = cache.get(m);
      if (cached !== undefined) return cached;
      const stamp = storeInstantOf(m);
      cache.set(m, stamp);
      return stamp;
    };
    return engine
      .search(asked, {
        limit: ELSEWHERE_MAX,
        accept: (m) => !held.has(m.id),
        compare: (a, b) => newestFirst(a, b, resolve),
      })
      .items.map((hit) => hit.message);
  } catch {
    return NOTHING;
  }
}

/** Keep the outside rows as the walk advances, even after it evicts their pages. */
function useStoreRows(walker: StoreSearchWalker | null, asked: string, place: QuickPlace) {
  const { quickHeld } = useQuickStore();
  const [stored, setStored] = useState<{
    walker: StoreSearchWalker;
    asked: string;
    place: QuickPlace;
    rows: readonly EngineMessage[];
  } | null>(null);
  useEffect(() => {
    setStored(null);
    if (walker === null || asked.length < 2) return undefined;
    const outside = new Map<string, EngineMessage>();
    let next = 0;
    let active = true;
    let scheduled = false;
    const follow = () => {
      if (scheduled) return;
      scheduled = true;
      // Let the walker finish advancing its cursor before asking for the next page.
      queueMicrotask(() => {
        scheduled = false;
        if (!active) return;
        const held = quickHeld(place);
        const before = outside.size;
        const end = walker.length();
        while (next < end && outside.size < ELSEWHERE_MAX) {
          const row = walker.rowAt(next);
          if (row === null) break;
          if (row !== "gone" && !held.has(row.id)) outside.set(row.id, row);
          next += 1;
        }
        if (outside.size !== before) setStored({ walker, asked, place, rows: [...outside.values()] });
        if (outside.size >= ELSEWHERE_MAX) return;
        if (next < end) walker.want(next, next + 1);
        else if (walker.atBound()) walker.further();
        else if (!walker.atEnd()) walker.more();
      });
    };
    const unsubscribe = walker.subscribe(follow);
    walker.start({ query: asked, sort: "date_desc" }, () => []);
    return () => {
      active = false;
      unsubscribe();
      walker.clear();
    };
  }, [walker, asked, place, quickHeld]);
  return stored?.walker === walker && stored.asked === asked && stored.place === place
    ? stored.rows
    : NOTHING;
}
