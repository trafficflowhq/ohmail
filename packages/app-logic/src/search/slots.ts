/**
 * THE ONE LIST'S SLOTS: the store's walked rows once it answered (a row the device also found keeps its highlighted
 * words), else the device's paint — its matches, then the closest words.
 */
import type { EngineMessage } from "@ohmail/wire";
import { useMemo } from "react";
import {
  searchConversationKeyOf,
  type LocalSearchResult,
  type SearchHit,
  type ServerSearchSort,
  type StoreSearchMeta,
  type StoreSearchWalker,
} from "@ohmail/client-engine";
import { matchesFacet, matchesFolder, type Pressed } from "./facets.js";
import { useDevicePaint, useLocalPass, type DevicePaint } from "./local-pass.js";
import { narrowingMatch, searchDateOf } from "./narrowing.js";
import type { Question, SearchNarrowing } from "./question.js";
import { useStorePass } from "./store-pass.js";
import type { SearchListInput, SearchSlot } from "./types.js";
import { verdictModel } from "./verdict.js";

export interface Slots {
  hitAt(i: number): SearchHit | "gone" | null;
  slotAt(i: number): SearchSlot;
}

function useSlots(
  result: LocalSearchResult | null,
  walker: StoreSearchWalker,
  storeReady: boolean,
  paint: DevicePaint,
  similarOn: boolean,
  present: (message: EngineMessage) => EngineMessage | null,
): Slots {
  /** The device's hits by id — read only once the archive walk answers, else the paint alone is drawn. */
  const deviceHits = useMemo(() => {
    const byId = new Map<string, SearchHit>();
    if (!storeReady) return byId;
    for (const hit of [...(result?.items ?? []), ...(result?.similar ?? [])]) byId.set(hit.message.id, hit);
    return byId;
  }, [result, storeReady]);
  const hitAt = (i: number): SearchHit | "gone" | null => {
    if (!storeReady) {
      const hit = paint.shown[i];
      if (!hit) return null;
      const m = present(hit.message);
      return m === null ? "gone" : m === hit.message ? hit : { ...hit, message: m };
    }
    const row = walker.rowAt(i);
    if (row === null || row === "gone") return row;
    const m = present(row);
    if (m === null) return "gone";
    return { message: m, score: 0, matches: deviceHits.get(m.id)?.matches ?? [] };
  };
  const slotAt = (i: number): SearchSlot => {
    const hit = hitAt(i);
    if (hit === "gone") return { kind: "gone" };
    if (hit === null) return { kind: "owed" };
    return { kind: "hit", hit, similar: storeReady ? similarOn : i >= paint.shownExact.length };
  };
  return { hitAt, slotAt };
}

/** Keep the selected result with the list if the Unread answer omitted it after opening marked it read. */
function keepOpenedUnread(
  message: EngineMessage | null,
  pressed: Pressed,
  narrowing: SearchNarrowing,
): message is EngineMessage {
  return (
    message !== null &&
    !message.unread &&
    pressed.every((facet) => matchesFacet(message, facet)) &&
    narrowingMatch(narrowing, message.id)(message)
  );
}

function prependHit(slots: Slots, hit: SearchHit, similar: boolean): Slots {
  const first: SearchSlot = { kind: "hit", hit, similar };
  return {
    hitAt: (i) => (i === 0 ? hit : slots.hitAt(i - 1)),
    slotAt: (i) => (i === 0 ? first : slots.slotAt(i - 1)),
  };
}

/** In a finished store walk the spoken places count the matches only; the gaps keep their slots, uncounted. */
function speakRanks(listed: Slots, ranks: readonly number[], offset: number, spoken: boolean): Slots {
  if (!spoken) return listed;
  return {
    ...listed,
    slotAt: (i: number): SearchSlot => {
      const slot = listed.slotAt(i);
      if (slot.kind !== "hit") return slot;
      const j = i - offset;
      return { ...slot, spokenRank: (ranks[j] ?? j + 1) + offset };
    },
  };
}

/** The open letter kept with the list when the Unread answer left it out. */
function retainedHit(
  kept: EngineMessage | null,
  pressed: Pressed,
  narrowing: SearchNarrowing,
  result?: LocalSearchResult | null,
) {
  return keepOpenedUnread(kept, pressed, narrowing)
    ? {
        message: kept,
        score: 0,
        matches: result?.items.find((hit) => hit.message.id === kept.id)?.matches ?? [],
      }
    : null;
}

/** `openKey`: the open letter's conversation — a row stands for it whichever of its letters is open. */
function countSlots(
  slots: Slots,
  walked: number,
  openId: SearchListInput["openId"],
  openKey: string | null,
  finished: boolean,
) {
  let removed = 0;
  let confirmed = 0;
  // The row that stands for the open letter, so the cursor can start on it without a second scan.
  let openRowId: string | null = null;
  let openRowIndex = -1;
  let hasOwed = false;
  const ranks: number[] = [];
  for (let i = 0; i < walked; i++) {
    const hit = slots.hitAt(i);
    if (hit === "gone") removed++;
    else if (hit === null) hasOwed = true;
    else {
      confirmed++;
      // Past the first gap, a match keeps its own spoken place; the gaps are not counted.
      if (finished && removed > 0) ranks[i] = confirmed;
      if (
        hit.message.id === openId ||
        (openKey !== null && openRowId === null && searchConversationKeyOf(hit.message) === openKey)
      ) {
        openRowId = hit.message.id;
        openRowIndex = i;
      }
    }
  }
  return { removed, confirmed, openRowId, openRowIndex, hasOwed, ranks };
}

/**
 * The reading the verdict takes: the store's summary raised to the matches the walk still shows. A read letter
 * already out of an exact summary must not undo the hits the walk shows, so the summary stays exact only when the
 * raised floor adds nothing to it or the finished walk saw every row.
 */
function correctedMeta(
  ready: StoreSearchMeta,
  tagged: boolean,
  found: number,
  floor: number,
  exact: boolean,
  settled: boolean,
): StoreSearchMeta {
  if (tagged) return { ...ready, total: found, about: null, totalExact: ready.totalExact && settled };
  const stale = ready.about !== null && ready.about < floor;
  if (floor === ready.total && exact === ready.totalExact && !stale) return ready;
  return { ...ready, total: floor, totalExact: exact, ...(stale ? { about: null } : {}) };
}

type SlotInput = Pick<SearchListInput, "engine" | "holds" | "openId" | "openResult" | "localStore">;

/** Keep the store's slot positions and apply the latest scope to rows the reader may have changed. */
export function useResultSlots(
  { engine, holds, openId, openResult, localStore }: SlotInput,
  text: string,
  sort: ServerSearchSort,
  pressed: Pressed,
  { narrowing, storeFilters, isNarrowed }: Question,
) {
  const tag = pressed.find((facet) => facet.group === "tag");
  const single = text.length === 1;
  const { result, tookMs } = useLocalPass(
    engine,
    text,
    narrowing.person,
    isNarrowed && !engine.serverSearchAvailable(),
    tag && (single || !engine.serverSearchAvailable()) ? tag.raw : undefined,
  );
  const store = useStorePass(engine, text, sort, storeFilters, result, isNarrowed, localStore);
  const { walker, ready } = store;
  const storeLength = ready === null ? 0 : walker.length();
  const paint = useDevicePaint(result, sort, pressed, ready !== null, narrowing, openId);
  const similarOn = ready === null ? paint.similarOn : ready.tier === "similar" && storeLength > 0;
  // The store owns sender and attachment matches. Reader actions can change placement or read state.
  const place = pressed.find((facet) => facet.group === "folder");
  const before = narrowing.before === undefined ? null : Date.parse(narrowing.before);
  const present = (message: EngineMessage): EngineMessage | null => {
    if (holds?.held.has(message.id) || (message.id !== openId && narrowing.unread && !message.unread))
      return null;
    if (before !== null) {
      const date = searchDateOf(message);
      if (date === null || !(Date.parse(date) < before)) return null;
    }
    const folder = holds?.places.get(message.id);
    const shown = folder !== undefined && folder !== message.folder ? { ...message, folder } : message;
    if (tag && !matchesFacet(shown, tag)) return null;
    return place === undefined || matchesFolder(shown, place) ? shown : null;
  };
  const slots = useSlots(result, walker, ready !== null, paint, similarOn, present);
  const walked = ready === null ? paint.shown.length : storeLength;
  const conv = openResult && openResult.id === openId ? searchConversationKeyOf(openResult) : null;
  const finished = ready !== null && walker.atEnd();
  const counted = countSlots(slots, walked, openId, conv, finished);
  const { removed, confirmed, openRowId, openRowIndex, hasOwed, ranks } = counted;
  const liveOpen =
    ready !== null && narrowing.unread && openRowId === null && openResult && openResult.id === openId
      ? engine.storePageRow(openResult)
      : null;
  const retained = retainedHit(liveOpen === null ? null : present(liveOpen), pressed, narrowing, result);
  const asked = store.askedText.current;
  const currentAnswer = asked?.text === text && asked.filters === storeFilters;
  const deviceOnly =
    !store.available ||
    single ||
    (text === "" && !isNarrowed) ||
    (currentAnswer && (store.passState === "unanswered" || store.passState === "unavailable"));
  // A device miss or the first archive page alone cannot rule out a letter elsewhere in the archive.
  let openMatches: boolean | undefined;
  if (ready === null) {
    if (deviceOnly && !result?.indexing) openMatches = openRowId !== null;
  } else if (currentAnswer) {
    const retainedMatches =
      retained !== null && (text === "" || result?.items.some((hit) => hit.message.id === openId));
    if (openRowId !== null || retainedMatches) openMatches = true;
    else if (walker.atEnd() && !hasOwed && !result?.indexing) openMatches = false;
  }
  const offset = retained === null ? 0 : 1;
  const length = walked + offset;
  const count = ready === null ? 0 : Math.max(0, ready.total - removed) + offset;
  const visibleCount = (tag ? confirmed : walked - removed) + offset;
  const found = ready !== null && pressed.length === 0 ? Math.max(count, visibleCount) : visibleCount;
  const awaitingTagRows = tag !== undefined && hasOwed;
  const floor = ready !== null && !tag ? Math.max(count, confirmed + offset) : count;
  const exact = ready?.totalExact === true && (floor === count || (finished && !hasOwed));
  const verdictReady =
    ready === null
      ? null
      : correctedMeta(ready, tag !== undefined, found, floor, exact, finished && !hasOwed);
  const emptyTagPage = tag !== undefined && ready !== null && found === 0 && !walker.atEnd();
  const verdict = verdictModel(
    {
      text,
      passState: store.passState,
      ready: verdictReady,
      cause: store.cause,
      filtered: isNarrowed,
    },
    {
      answered: result !== null,
      tookMs,
      atEnd: walker.atEnd(),
      atBound: walker.atBound(),
      walked: storeLength,
    },
  );
  const spoken = finished && !hasOwed && removed > 0;
  return {
    result,
    tookMs,
    store,
    storeLength,
    paint,
    similarOn,
    present,
    length,
    found,
    awaitingTagRows,
    verdict: {
      ...verdict,
      ...(awaitingTagRows || emptyTagPage ? { nothingMatched: false, settledEmpty: false } : {}),
      bounded: awaitingTagRows && found === 0 ? null : emptyTagPage ? storeLength : verdict.bounded,
    },
    offset,
    openKey: conv,
    openRowId,
    openRowIndex,
    openMatches,
    /* The spoken places count the matches only, so the list's size is the matches plus any kept opening row. */
    spokenSize: spoken ? confirmed + offset : undefined,
    ...speakRanks(retained === null ? slots : prependHit(slots, retained, similarOn), ranks, offset, spoken),
  };
}
