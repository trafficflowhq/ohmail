/**
 * THE DEVICE'S OWN PASS: the mirror's instant index, asked per keystroke, keyed on what it can answer from. It paints
 * first, and it is what ends the search mark.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  NOT_DERIVED_FROM,
  searchConversationKeyOf,
  type LocalSearchResult,
  type OhmailEngine,
  type SearchHit,
  type ServerSearchSort,
} from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { showSimilar } from "@trafficflow/core/search-rank";
import { endSearch } from "../session/ui-vitals.js";
import { applyFilter, type Pressed } from "./facets.js";
import { orderHits } from "./order.js";
import { applyNarrowing } from "./narrowing.js";
import type { SearchNarrowing } from "./question.js";
import type { SearchPerson } from "./types.js";

/**
 * WHAT THE INDEX ANSWERS FROM, subscribed on the engine handed in: the derived stamp (the mirror without the bodies:
 * the index reads none, and an open writes three) beside the index's own revision (the index lags the mirror on
 * purpose, so a build settling changes the answer with no record having moved). The formula is the shell's derived
 * stamp's (`useDerivedVersion`), over this engine rather than the provider's.
 *
 * `indexed`: whether the answer can come off the word index at all. The plain mirror list never consults it, so
 * a build settling there is not a change to that answer — and rebuilding it costs a whole second sort.
 */
function useIndexKey(engine: OhmailEngine, indexed: boolean): string {
  const subscribe = useCallback((cb: () => void) => engine.subscribe(cb), [engine]);
  const derived = useSyncExternalStore(
    subscribe,
    () => Math.max(engine.read().stampExcept(NOT_DERIVED_FROM), engine.placementStamp()),
    () => 0,
  );
  const indexRev = useSyncExternalStore(
    subscribe,
    () => (indexed ? engine.searchIndexRevision() : 0),
    () => 0,
  );
  return `${derived}:${indexRev}`;
}

/** The local answer, plus the already newest-first array of the wordless fallback so the paint can reuse it, plus
 * the mailbox addresses in order — built on demand, never kept. */
export type LocalResult = LocalSearchResult & {
  readonly newestFirstItems?: readonly SearchHit[];
  readonly mailboxRanks?: () => ReadonlyMap<string, number>;
};

/** Each mailbox's id at the rank of its lowercased address, equal addresses sharing a rank. No cache: the list is
 * small and read once per paint that asks. */
function mailboxRanksOf(engine: OhmailEngine): ReadonlyMap<string, number> {
  const rows = engine.read().list<{ id: string; address?: string }>("mailbox");
  const keys = new Set<string>();
  const pairs: { id: string; key: string }[] = [];
  for (const row of rows) {
    const key = row.address?.trim().toLowerCase();
    if (key === undefined || key === "") continue;
    keys.add(key);
    pairs.push({ id: row.id, key });
  }
  const order = new Map<string, number>();
  [...keys].sort().forEach((key, index) => order.set(key, index));
  const ranks = new Map<string, number>();
  for (const { id, key } of pairs) ranks.set(id, order.get(key) ?? 0);
  return ranks;
}

/** A person's letters on this device as the answer's matches, in the shape of the index's own answer. */
function filterResult(items: SearchHit[], indexing: boolean, newestFirst: boolean): LocalResult {
  const base: LocalSearchResult = {
    items,
    similar: [],
    tier: "exact",
    facets: { folder: {}, sender: [], hasAttachment: { true: 0, false: 0 }, unread: { true: 0, false: 0 } },
    coverage: { messages: items.length, full: 0 },
    indexing,
  };
  return newestFirst ? { ...base, newestFirstItems: items } : base;
}

export interface LocalPass {
  readonly result: LocalResult | null;
  /** This device's pass, in ms. */
  readonly tookMs: number;
  /** The stamps the answer is of: a new one asks the index again. */
  readonly of: string;
}

/**
 * `alone`: a person set with no words. The device paints every letter on this device with them on that side (the
 * index's own `messagesWith`, over the same index), as its answer's matches.
 */
export function useLocalPass(
  engine: OhmailEngine,
  trimmed: string,
  alone: SearchPerson | null,
  filtersOnly: boolean,
  tagId?: string,
): LocalPass {
  const key = useIndexKey(engine, trimmed !== "" || alone !== null);
  const asked = useMemo((): LocalPass => {
    if (!trimmed) return { result: null, tookMs: 0, of: key };
    const t0 = performance.now();
    const r = tagId
      ? engine.search(trimmed, { accept: (m) => m.labels?.includes(tagId) === true })
      : engine.search(trimmed);
    const withRanks: LocalResult = { ...r, mailboxRanks: () => mailboxRanksOf(engine) };
    return { result: withRanks, tookMs: Math.max(1, Math.round(performance.now() - t0)), of: key };
  }, [engine, trimmed, key, tagId]);
  const address = alone?.address ?? null;
  const dir = alone?.dir ?? "any";
  const theirs = useMemo((): LocalPass | null => {
    if (trimmed || (address === null && !filtersOnly)) return null;
    const t0 = performance.now();
    const theirs = address === null ? null : engine.messagesWith(address, dir);
    const items =
      theirs?.items ??
      engine
        .read()
        .list<EngineMessage>("message")
        .map((message) => ({
          message,
          score: 0,
          matches: [],
        }));
    const result = filterResult(
      theirs === null ? [...orderHits(items, "date_desc")] : items,
      theirs?.indexing ?? false,
      theirs === null,
    );
    return { result, tookMs: Math.max(1, Math.round(performance.now() - t0)), of: key };
  }, [engine, trimmed, address, dir, key, filtersOnly]);
  const pass = theirs ?? asked;

  /**
   * THE SEARCH MARK ENDS AT THE FIRST RESULTS — the budget's "first results < 500 ms", measured
   * from the keystroke the shell started it on. The LOCAL pass is what ends it: those rows are
   * what a person sees, and waiting for the archive would report a network round trip as the
   * search's latency on every query that has one. Silent when nothing was pending, so a render
   * for a query the mark already closed records nothing rather than a zero.
   */
  useEffect(() => {
    if (pass.result !== null) endSearch();
  }, [pass.result]);

  /**
   * FILL THE INDEX WHILE THE PERSON IS STILL TYPING THE FIRST WORD. The engine builds it in
   * slices off the keystroke path, so the cost of asking early is nothing and the answer is
   * there by the second character rather than after it. Idempotent — a build already in flight
   * is joined, a fresh index is left alone.
   */
  useEffect(() => {
    void engine.warmSearchIndex();
  }, [engine]);

  return pass;
}

/** The device's first paint, ordered and narrowed: its matches, then the closest words when they are listed. */
export interface DevicePaint {
  /** The matches in the chosen order, before a facet narrows them (what the facets count). */
  readonly merged: readonly SearchHit[];
  /** The closest words in the chosen order, listed only under the floor of matches. */
  readonly mergedSimilar: readonly SearchHit[];
  /** The matches drawn: one per conversation, after the facets and the narrowing. */
  readonly shownExact: readonly SearchHit[];
  /** The rows as one sequence: matches, then the closest words. */
  readonly shown: readonly SearchHit[];
  /** IS THERE A SIMILAR SECTION AT ALL — decided on the UNFILTERED exact count, so a facet can never make one appear. */
  readonly similarOn: boolean;
}

const NO_HITS: readonly SearchHit[] = [];

/**
 * ONE HIT PER CONVERSATION, as the store answers: the first in the order given stands for it (the best match under
 * relevance, the first in a date order), after the filters chose which members count. `taken` holds conversations
 * already drawn above, and grows.
 */
export function foldHits(hits: readonly SearchHit[], taken: Set<string> = new Set()): SearchHit[] {
  const out: SearchHit[] = [];
  for (const hit of hits) {
    const key = searchConversationKeyOf(hit.message);
    if (taken.has(key)) continue;
    taken.add(key);
    out.push(hit);
  }
  return out;
}

/** THE DEVICE'S FIRST PAINT — its two tiers, ordered by the chosen sort. Once the store's page lands the list IS the store's. */
export function useDevicePaint(
  result: LocalResult | null,
  sort: ServerSearchSort,
  pressed: Pressed,
  storeReady: boolean,
  narrowing: SearchNarrowing,
  openId: string | null | undefined,
): DevicePaint {
  const exactRaw = result?.items ?? NO_HITS;
  const similarRaw = result?.similar ?? NO_HITS;
  const similarOn = showSimilar(exactRaw.length) && similarRaw.length > 0;
  const reuse = sort === "date_desc" && result?.newestFirstItems === exactRaw;
  // Only the mailbox order needs the ranks; a date order reads no mailbox list at all. With the archive's page the
  // rows are not drawn here, so no sort — and no read behind one — happens.
  const ranks = useMemo(
    () => (storeReady || sort !== "mailbox" ? undefined : result?.mailboxRanks?.()),
    [result, sort, storeReady],
  );
  const merged = useMemo(
    () => (storeReady ? NO_HITS : reuse ? exactRaw : orderHits(exactRaw, sort, ranks)),
    [exactRaw, sort, reuse, storeReady, ranks],
  );
  const mergedSimilar = useMemo(
    () => (!similarOn || storeReady ? NO_HITS : orderHits(similarRaw, sort, ranks)),
    [similarRaw, similarOn, sort, storeReady, ranks],
  );
  // The open letter exempts rows only where the question asks for unread; otherwise a fixed id, so stepping through
  // previews does not redo the narrowing and the fold.
  const exemptId = narrowing.unread ? openId : null;
  const shownExact = useMemo(
    () =>
      storeReady ? NO_HITS : foldHits(applyNarrowing(applyFilter(merged, pressed), narrowing, exemptId)),
    [merged, pressed, storeReady, narrowing, exemptId],
  );
  // The closest words never draw a conversation the matches already drew.
  const shownSimilar = useMemo(
    () =>
      storeReady || mergedSimilar.length === 0
        ? NO_HITS
        : foldHits(
            applyNarrowing(applyFilter(mergedSimilar, pressed), narrowing, exemptId),
            new Set(shownExact.map((hit) => searchConversationKeyOf(hit.message))),
          ),
    [mergedSimilar, pressed, storeReady, narrowing, exemptId, shownExact],
  );
  // With no second tier the matches ARE the rows: the same array, no fresh copy.
  const shown = useMemo(
    () => (shownSimilar.length === 0 ? shownExact : [...shownExact, ...shownSimilar]),
    [shownExact, shownSimilar],
  );
  return { merged, mergedSimilar, shownExact, shown, similarOn };
}
