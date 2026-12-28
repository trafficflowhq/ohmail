/**
 * Ordering the device's first paint under the chosen sort, so the top moves the moment the order
 * does; the store's page, which the store orders, then replaces it. `mailbox` is the one order this
 * client cannot compute — a message carries `mailboxId`, never the address — so over the device's
 * rows it degrades to date order, the store's answer being the one that orders by address.
 */
import { useDisplayChoice } from "../consent/consent-row.js";
import type { EngineMessage } from "@ohmail/wire";
import { useMemo } from "react";
import { SERVER_SEARCH_SORTS, type SearchHit, type ServerSearchSort } from "@ohmail/client-engine";
import type { StorageScope } from "../storage/scope.js";
import { searchSortKey, usePersistedChoice } from "../storage/persisted-ui.js";

type SortRank = ReadonlyMap<string, number>;
const NO_RANK: SortRank = new Map();

/** Millis for ordering; a message with no `Date:` header sorts last in both directions. */
function stampOf(m: EngineMessage): number | null {
  if (!m.date) return null;
  const t = Date.parse(m.date);
  return Number.isFinite(t) ? t : null;
}

/** Resolves `stampOf` once per message per ordering; `null` is cached too, not re-parsed. */
function stampsResolver(): (m: EngineMessage) => number | null {
  const cache = new Map<EngineMessage, number | null>();
  return (m: EngineMessage) => {
    if (!cache.has(m)) cache.set(m, stampOf(m));
    return cache.get(m) as number | null;
  };
}

/** `a` before `b` by date, `dir` 1 for ascending. Undated always last, never first. */
function byDate(
  a: EngineMessage,
  b: EngineMessage,
  dir: 1 | -1,
  resolve: (m: EngineMessage) => number | null,
): number {
  const ta = resolve(a);
  const tb = resolve(b);
  if (ta === null && tb === null) return 0;
  if (ta === null) return 1;
  if (tb === null) return -1;
  return (ta - tb) * dir;
}

/** The displayed order for one sort. `relevance` returns the device's own ranking UNTOUCHED. */
export function orderHits(
  items: readonly SearchHit[],
  sort: ServerSearchSort,
  mailboxRank: SortRank = NO_RANK,
): readonly SearchHit[] {
  if (sort === "relevance") return items;
  // Date sorts read each message once: stamp it up front, sort the decorated copies, map back.
  if (sort === "date_desc" || sort === "date_asc") {
    const dir = sort === "date_desc" ? -1 : 1;
    const decorated = items.map((hit) => {
      const message = hit.message;
      return {
        hit,
        id: message.id,
        at: stampOf(message) ?? (dir === -1 ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY),
      };
    });
    decorated.sort((x, y) => {
      const byTime = dir === -1 ? y.at - x.at : x.at - y.at;
      // Lazy: undated pairs subtract to NaN and still need the id tie break.
      return byTime || (dir === -1 ? y.id.localeCompare(x.id) : x.id.localeCompare(y.id));
    });
    return decorated.map((d) => d.hit);
  }
  if (sort === "sender") {
    // One date resolution per message per ordering: the sort compares the same letters repeatedly.
    const resolve = stampsResolver();
    const decorated = items.map((hit) => ({ hit, key: hit.message.from.address.toLowerCase() }));
    decorated.sort((x, y) => {
      const a = x.hit.message;
      const b = y.hit.message;
      // Newest-first WITHIN a sender: address-major with arbitrary dates inside a block is not
      // a list anybody reads. Matches the server arm's own tiebreak.
      // Plain code-point compare on the precomputed keys: locale collation would let punctuation
      // reorder senders, unlike the mailbox key ordering the archive answers with.
      return (
        (x.key < y.key ? -1 : x.key > y.key ? 1 : 0) || byDate(a, b, -1, resolve) || b.id.localeCompare(a.id)
      );
    });
    return decorated.map((d) => d.hit);
  }
  // mailbox — see the note above on why this is a rank and not a comparison of addresses.
  // Rank and time are read once per hit, not once per comparison; the map already makes the copy.
  const decorated = items.map((hit) => ({
    hit,
    rank: mailboxRank.get(hit.message.mailboxId) ?? Number.MAX_SAFE_INTEGER,
    at: stampOf(hit.message) ?? Number.NEGATIVE_INFINITY,
  }));
  // Undated pairs subtract to NaN and still fall to the id, newest id first, as before.
  decorated.sort(
    (x, y) => x.rank - y.rank || y.at - x.at || y.hit.message.id.localeCompare(x.hit.message.id),
  );
  return decorated.map((d) => d.hit);
}

/**
 * Share the choice without changing the fallback for a search with no words.
 */
export function useSearchSort(
  scope: StorageScope | false,
  /** No words are asked: the store answers best match and newest only. */
  wordless: boolean,
): [ServerSearchSort, (sort: ServerSearchSort) => void] {
  /* No scope names no key: the order is read and written nowhere (`local` is never spelled for want of one). */
  const key = useMemo(() => (scope === false ? null : searchSortKey(scope)), [scope]);
  const [local, store] = usePersistedChoice<ServerSearchSort>(key, SERVER_SEARCH_SORTS, "relevance");
  const [kept, setSort] = useDisplayChoice("searchSort", local, store);
  /* Any other kept order asks best match with no words, and stays kept. */
  return [wordless && kept !== "date_desc" ? "relevance" : kept, setSort];
}
