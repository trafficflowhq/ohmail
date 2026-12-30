/**
 * SEARCH'S LIST, AS BEHAVIOUR — ONE list. The mirror's instant index paints first (the local pass, per keystroke);
 * the store's first page then REPLACES it in place — rows on screen that the store also returned keep their places —
 * and the rest is History's own list mechanism (`StoreSearchWalker`): pages by the store's cursor, at most
 * `HISTORY_PAGE_CACHE_ROWS` held, re-asked on the way back. Facets, the count and the indexing progress are the
 * store's, over the whole match set. Every pass ends in one of three verdicts. Guesses keep their own tier
 * (`search-rank`). No markup: a screen draws the model this hands back.
 */
import { startTransition, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { EngineMessage } from "@ohmail/wire";
import type { SearchHit, StoreSearchWalker } from "@ohmail/client-engine";
import { substringOpen } from "@trafficflow/core/search-rank";
import { revealInScroller, type ListWindow } from "../lists/list-window.js";
import { atStamp } from "../engine/context.js";
import { useSearchAfterAction } from "./after-action.js";
import { ADDRESS_QUERY } from "./constants.js";
import { useSearchCursor } from "./cursor.js";
import { filterOf, NONE_PRESSED, pressOf, useFacets, type Pressed } from "./facets.js";
import { filtersFromLink, narrowingFromLink, searchLink, useSearchFilterLink } from "./link.js";
import { useSearchKeys } from "./keys.js";
import type { DevicePaint } from "./local-pass.js";
import { useSearchSort } from "./order.js";
import { restingPeople } from "./people.js";
import { useQuestion, wordsAsked } from "./question.js";
import { useStoreWindow } from "./store-pass.js";
import { useResultSlots, type Slots } from "./slots.js";
import type { SearchListInput, SearchListModel } from "./types.js";

export function useSearchList(input: SearchListInput): SearchListModel {
  const { engine, scope, query, onQuery, onOpen, boxRef, scrollerRef, t, searchBy, linkWords } = input;
  const { saved, tag, pressed, storePressed, setPressed } = useSearchFilters(input);
  /* Where the host's server takes a person, the place and the files are two parts of the question. */
  const apart = searchBy === "people";
  const q = useQuestion(searchBy, storePressed, linkWords && (() => narrowingFromLink(linkWords)));
  const { narrowing, isNarrowed } = q;
  const keepQuestion = useSearchFilterLink(input, saved, narrowing);
  /* The question follows the field's keys as soon as they leave room; a drawing a newer key overtook is dropped. */
  const asking = useDeferredValue(query);
  const trimmed = wordsAsked(asking, searchBy);
  const resting = asking.trim() === "" && !isNarrowed;
  const mailboxTotal = useMailboxTotal(scope, input.readMailboxTotal, resting);
  const overviewPeople = usePeopleOverview(engine, input.people, trimmed, apart && !narrowing.person);
  const [sort, setSort] = useSearchSort(scope, trimmed === "" && isNarrowed);
  const rows = useResultSlots(input, trimmed, sort, pressed, q);
  const trackPreviewEdit = usePreviewEdit(input, trimmed, rows.openMatches);
  const { store, length, hitAt, similarOn, storeLength } = rows;
  const { walker, rev, ready, passState } = store;
  const storeReady = ready !== null;
  const facets = useFacets({
    scope,
    store,
    engine,
    trimmed,
    resting,
    storeFilters: q.storeFilters,
    pressed: storePressed,
    apart,
    answered: rows.result !== null,
    similarOn,
    paint: rows.paint,
    walked: storeLength,
    tags: input.tags,
    selectedTag: tag?.raw,
    t,
  });
  const asked = JSON.stringify([trimmed, sort, pressed, narrowing]);
  const idAt = (i: number) => idOf(hitAt, i);
  const openRow = rows.openRowId ?? input.openId;
  const cursor = useSearchCursor(asked, length, idAt, openRow, input.resumeId, rows.openRowIndex);
  const settled = pastHidden(cursor, hitAt, length);
  const walked = length - rows.offset;
  const { win, want } = useStoreWindow(walker, storeReady, walked, rev, scrollerRef, rows.offset);
  useSearchMembership(input.openId, rows.openMatches, storeReady, walker, rev);
  const moves = useSearchInteraction(input, {
    open: (hit, entered) => onOpen(hit, searchLink(query, saved, narrowing), entered),
    length,
    cursor: settled,
    hitAt,
    question: asked,
    win,
    want,
    present: rows.present,
    unread: narrowing.unread,
    walker: storeReady ? walker : null,
    waitingForStore: store.available && (passState === "idle" || passState === "searching"),
  });
  return {
    ...rows.verdict,
    query,
    text: trimmed,
    boxRef,
    scrollerRef,
    sort,
    setSort,
    indexing: rows.result?.indexing ?? false,
    tookMs: rows.tookMs,
    length,
    openKey: rows.openKey,
    slotAt: rows.slotAt,
    /* The size a screen reader hears: spoken matches, walked slots, the head's exact count, or -1. */
    setSize:
      rows.spokenSize ??
      (walker.atEnd()
        ? storeLength + rows.offset
        : pressed.length === 0 && ready?.totalExact === true
          ? Math.max(rows.found, length)
          : -1),
    found: rows.found,
    awaitingTagRows: rows.awaitingTagRows,
    similar: similarOn,
    /* WHERE A PART INSIDE A WORD IS LOOKED FOR, said on the store's empty and closest-words answers only. Not while
       the store is still indexing: its older rows are read by subject and sender alone. */
    partsSaid: storeReady && !ready.indexed && substringOpen(trimmed),
    cursor: settled.at,
    cursorId: idAt(settled.at),
    facets,
    resting,
    restingPeople: overviewPeople.people,
    mailboxTotal,
    filtered: pressed.length > 0,
    pick: (p) => {
      if (p.group === "tag" && !input.tags?.some(({ id }) => id === p.raw)) return;
      const next = filterOf(p, t);
      setPressed((was) => pressOf(was, next, apart));
    },
    retry: store.retry,
    nearEnd: () => {
      if (walker.atBound()) walker.further();
      else walker.more();
    },
    window: { start: win.start, end: win.end, padTop: win.padTop, padBottom: win.padBottom },
    addressOnly: overviewPeople.addressOnly,
    listing: storeReady ? "store" : "device",
    similarFrom: similarStart(storeReady, similarOn, rows.paint),
    ...q.model,
    ...moves,
    type: (typed) => {
      if (!apart && saved.length > (tag ? 1 : 0)) setPressed(tag ? [tag] : NONE_PRESSED);
      trackPreviewEdit(typed);
      onQuery(typed);
    },
    submit: () => {
      // After this press: Enter opens the hit that stands, and asking again takes it off the list first.
      keepQuestion();
      if ((trimmed || isNarrowed) && store.available) startTransition(store.retry);
    },
  };
}

/** The message id a rendered slot stands for, null when the slot holds no hit. */
function idOf(hitAt: Slots["hitAt"], i: number): string | null {
  const x = hitAt(i);
  return x === null || x === "gone" ? null : x.message.id;
}

/** Keep linked tag filters available to restore while they are suspended. */
function useSearchFilters({ linkWords, t, tags }: Pick<SearchListInput, "linkWords" | "t" | "tags">) {
  const [saved, setPressed] = useState<Pressed>(() =>
    linkWords ? filtersFromLink(linkWords, t) : NONE_PRESSED,
  );
  const tag = saved.find((filter) => filter.group === "tag");
  const linkedTag = linkWords?.tag || undefined;
  const [seenTag, setSeenTag] = useState(linkedTag);
  if (seenTag !== linkedTag) {
    setSeenTag(linkedTag);
    if (tag?.raw !== linkedTag) {
      const other = saved.filter((filter) => filter.group !== "tag");
      setPressed(linkedTag ? [...other, ...filtersFromLink({ tag: linkedTag }, t)] : other);
    }
  }
  const pressed = useMemo(
    () => (!tag || tags?.some(({ id }) => id === tag.raw) ? saved : saved.filter((filter) => filter !== tag)),
    [saved, tags, tag],
  );
  const storePressed = useMemo(() => saved.filter((filter) => filter.group !== "tag"), [saved]);
  return { saved, tag, pressed, storePressed, setPressed };
}

function useSearchMembership(
  openId: string | null | undefined,
  openMatches: boolean | undefined,
  storeReady: boolean,
  walker: StoreSearchWalker,
  revision: number,
): void {
  useEffect(() => {
    if (openId && storeReady && openMatches === undefined && !walker.atEnd() && !walker.atBound())
      walker.more();
  }, [openId, openMatches, storeReady, walker, revision]);
}

/** Only an edit made with this reader open can dismiss it on the new question's answer. */
function usePreviewEdit(
  { openId, searchBy, dismissPreview }: SearchListInput,
  text: string,
  matches: boolean | undefined,
) {
  const pending = useRef<{ id: string; text: string } | null>(null);
  useEffect(() => {
    const edit = pending.current;
    if (edit === null) return;
    if (openId !== edit.id) pending.current = null;
    else if (text === edit.text && matches !== undefined) {
      pending.current = null;
      if (!matches) dismissPreview?.();
    }
  }, [openId, text, matches, dismissPreview]);
  return (typed: string) => {
    const next = wordsAsked(typed, searchBy);
    if (openId && next !== text) pending.current = { id: openId, text: next };
    /* A key that rewrites nothing else ends the wait; a real edit keeps waiting for its own answer. */
    else if (pending.current?.id !== openId || pending.current?.text !== next) pending.current = null;
  };
}

/** Read the total when Search can display it, and hold the settled answer while a query is open. */
function useMailboxTotal(
  scope: SearchListInput["scope"],
  read: SearchListInput["readMailboxTotal"],
  resting: boolean,
): number | null {
  const [answer, setAnswer] = useState<{
    scope: SearchListInput["scope"];
    read: typeof read;
    total: number | null;
  }>();
  const held = answer?.scope === scope && answer?.read === read ? answer : undefined;
  useEffect(() => {
    if (!resting || !read || scope === false || held) return;
    let current = true;
    void read().then(
      // A missing answer is not held: the next rest asks again. Zero stays held.
      (total) => {
        if (current && total !== null) setAnswer({ scope, read, total });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [read, scope, resting, held]);
  return held?.total ?? null;
}

/** A whole address is already the search: no ranking of the book, only the flag the screen reads. */
function usePeopleOverview(
  engine: SearchListInput["engine"],
  readPeople: SearchListInput["people"],
  trimmed: string,
  ranking: boolean,
) {
  const addressOnly = ADDRESS_QUERY.test(trimmed);
  const read = ranking && !addressOnly && readPeople !== undefined;
  const peopleStamp = read ? engine.read().stampOf("message") : 0;
  const people = useMemo(
    () =>
      read
        ? atStamp(
            peopleStamp,
            restingPeople(readPeople(), engine.read().list<SearchHit["message"]>("message")),
          )
        : [],
    [read, readPeople, engine, peopleStamp],
  );
  return { people, addressOnly };
}

interface SearchInteraction {
  readonly open: (hit: SearchHit, entered?: boolean) => void;
  readonly length: number;
  readonly cursor: ReturnType<typeof useSearchCursor>;
  readonly hitAt: Slots["hitAt"];
  readonly question: string;
  readonly win: ListWindow;
  readonly want: (start: number, end: number) => void;
  readonly walker: StoreSearchWalker | null;
  readonly waitingForStore: boolean;
  readonly present: (message: EngineMessage) => EngineMessage | null;
  readonly unread: boolean;
}

/** The first slot at or after `start` in `direction` that no filter hid; -1 when there is none. A pending slot stays. */
function firstShown(hitAt: Slots["hitAt"], length: number, start: number, direction: number): number {
  for (let i = start; i >= 0 && i < length; i += direction) {
    if (hitAt(i) !== "gone") return i;
  }
  return -1;
}

/** A hidden row cannot hold the cursor: it stands on the nearest shown slot, forward first, else backward. */
function pastHidden(cursor: ReturnType<typeof useSearchCursor>, hitAt: Slots["hitAt"], length: number) {
  if (cursor.at < 0 || hitAt(cursor.at) !== "gone") return cursor;
  const forward = firstShown(hitAt, length, cursor.at, 1);
  return { at: forward < 0 ? firstShown(hitAt, length, cursor.at - 1, -1) : forward, stepTo: cursor.stepTo };
}

/** A step owed on a slot the list does not hold yet, in either walking mode; a null open id means no preview. */
type Pending = { index: number; direction: number; question: string; openId: string | null };

function useSearchInteraction(input: SearchListInput, list: SearchInteraction) {
  const { open, length, cursor, hitAt, question, win, want, walker, present } = list;
  const { boxRef, onQuery, onExit, query, t } = input;
  const openAt = (i: number): void => {
    const target = hitAt(i);
    if (target !== null && target !== "gone") open(target);
  };
  const { openId, walkPreview, closePreview } = input;
  const afterAction = useSearchAfterAction({
    openId,
    question,
    index: cursor.at,
    length,
    hitAt,
    stillMatches: (message) => {
      const row = input.engine.storePageRow(message);
      return row !== null && present(row) !== null && !(list.unread && !row.unread);
    },
    nextPage:
      walker === null
        ? () => list.waitingForStore
        : (i) => {
            if (i < length) want(i, i + 1);
            else if (!walker.atEnd() && !walker.atBound()) walker.more();
            else return false;
            return true;
          },
    open,
    close: closePreview,
  });
  const reveal = (i: number): void => {
    const el = input.scrollerRef.current;
    if (!el) return;
    const row = el.querySelector<HTMLElement>(`[data-index="${i}"]`);
    if (row) revealInScroller(el, row);
    else win.scrollTo(i);
    want(i, i + 1);
  };
  const pending = useRef<Pending | null>(null);
  /* An owed row stays the walk's start until the question, the open id or the list changes under it. */
  const owed = (next: Pending): boolean =>
    next.question === question && next.openId === (openId ?? null) && next.index >= 0 && next.index < length;
  const step = (direction: number, start?: number): void => {
    const wait = pending.current;
    const from = start ?? (wait !== null && owed(wait) ? wait.index : cursor.at) + direction;
    const i = firstShown(hitAt, length, from, direction);
    if (i < 0) return;
    const target = hitAt(i);
    cursor.stepTo(i);
    reveal(i);
    if (target === null || target === "gone") {
      pending.current = { index: i, direction, question, openId: openId ?? null };
    } else {
      /* A resolved step ends the owed one; with a preview the open one is not opened a second time. */
      pending.current = null;
      if (openId && walkPreview && target.message.id !== openId) open(target, false);
    }
  };
  useEffect(() => {
    const next = pending.current;
    if (next === null) return;
    if (!owed(next)) {
      pending.current = null;
      return;
    }
    if (hitAt(next.index) !== null) {
      pending.current = null;
      step(next.direction, next.index);
    }
  });
  useSearchKeys({
    t,
    searchBy: input.searchBy,
    /* Escape sees the field as it stands, spaces and operators too: spaces alone are cleared, not exited. */
    text: query,
    onQuery,
    onExit,
    straightBack: input.straightBack === true,
    boxRef,
    count: length,
    cursor: cursor.at,
    step,
    previewOpen: openId !== undefined && openId !== null,
    walkPreview: walkPreview === true,
    closePreview: input.dismissPreview ?? closePreview,
    openAt,
  });
  const stand = (id: string): void => {
    for (let i = 0; i < length; i++) {
      const target = hitAt(i);
      if (target !== null && target !== "gone" && target.message.id === id) return step(1, i);
    }
  };
  return { open, afterAction, stand };
}

function similarStart(storeReady: boolean, similarOn: boolean, paint: DevicePaint): number | null {
  if (storeReady) return similarOn ? 0 : null;
  return paint.shown.length > paint.shownExact.length ? paint.shownExact.length : null;
}
