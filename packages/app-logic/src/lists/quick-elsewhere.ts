/**
 * THE REST OF THE MAIL under a list's words, once Enter widened them: this device's matches at once, then the
 * mailbox's own (the store Search asks) appended as they land. A letter the list itself holds is never repeated.
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { StoreSearchWalker } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { useEngineOrNull } from "../engine/context.js";
import { quickHeld, quickTerms, useQuickState, type QuickPlace } from "./quick-find.js";

/** How many of the rest the list shows: Search, a press away, has them all. */
export const ELSEWHERE_MAX = 40;
const NOTHING: readonly EngineMessage[] = [];
const idle = () => 0;
const still = () => () => undefined;

export function useQuickElsewhere(place: QuickPlace): readonly EngineMessage[] {
  const engine = useEngineOrNull();
  const { words, widened } = useQuickState(place);
  const asked = widened && quickTerms(words).length > 0 ? words.trim() : "";
  const walker = useMemo(() => (engine ? new StoreSearchWalker(engine) : null), [engine]);
  const rev = useSyncExternalStore(
    walker?.subscribe ?? still,
    walker?.revision ?? idle,
    walker?.revision ?? idle,
  );
  const local = useMemo(() => {
    if (!engine || asked === "") return NOTHING;
    try {
      return engine.search(asked).items.map((hit) => hit.message);
    } catch {
      return NOTHING;
    }
  }, [engine, asked]);
  useEffect(() => {
    if (!walker || asked.length < 2) return undefined;
    walker.start({ query: asked, sort: "relevance" }, (tier) =>
      tier === "exact" ? local.map((m) => m.id) : [],
    );
    return () => walker.clear();
  }, [walker, asked, local]);
  const stored = useMemo(() => storeRows(walker, rev), [walker, rev]);
  return useMemo(() => {
    if (asked === "") return NOTHING;
    const held = quickHeld(place);
    const seen = new Set<string>();
    const rest: EngineMessage[] = [];
    for (const m of [...local, ...stored]) {
      if (held.has(m.id) || seen.has(m.id) || rest.length >= ELSEWHERE_MAX) continue;
      seen.add(m.id);
      rest.push(m);
    }
    return rest;
  }, [asked, local, stored, place]);
}

/** The mailbox's own answer so far, at the walker's revision `_rev`. */
function storeRows(walker: StoreSearchWalker | null, _rev: number): readonly EngineMessage[] {
  if (walker === null || walker.state() !== "ready") return NOTHING;
  const length = Math.min(walker.length(), ELSEWHERE_MAX * 2);
  walker.want(0, length);
  const rows: EngineMessage[] = [];
  for (let i = 0; i < length; i++) {
    const m = walker.rowAt(i);
    if (m !== null && m !== "gone") rows.push(m);
  }
  return rows;
}
