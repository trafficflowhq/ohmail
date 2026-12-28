/**
 * THE WHOLE-MAILBOX PASS: the store's pages, on the one list walker. Keyed by the question it answers (query, sort,
 * pressed facet). A new question drops the old one's pages; an answer for a question since edited is never read.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
  type RefObject,
} from "react";
import {
  STORE_CUT_SHORT,
  STORE_SEARCH_FOLLOWUP_HOLD_MS,
  StoreSearchWalker,
  searchConversationKeyOf,
  type LocalSearchResult,
  type OhmailEngine,
  type ServerSearchFilters,
  type ServerSearchSort,
  type StoreSearchMeta,
  type StoreSearchState,
} from "@ohmail/client-engine";
import { useListWindow, type ListWindow } from "../lists/list-window.js";
import { useSessionReask } from "../session/session-reask.js";
import { ARCHIVE_DEBOUNCE_MS } from "./constants.js";

/**
 * EVERY WAY THE PASS ENDS IS ONE OF THREE VERDICTS — matched, nothing matched, or the server did
 * not answer. A refusal renders the third, not the server's text: the text can carry what the
 * person typed, so the log line takes the CLASS the walker kept and the screen says what is on it.
 */
function logUnanswered(cause: string): void {
  console.warn("[search] the whole-mailbox pass did not answer:", cause);
}

interface AskedSearch {
  question: number;
  text: string;
  filters: ServerSearchFilters | undefined;
}

export interface StorePass {
  readonly walker: StoreSearchWalker;
  /** The walker's revision: moves with every page, so a read of it re-derives. */
  readonly rev: number;
  /** The store can be asked on this host. */
  readonly available: boolean;
  /** The failure's class, never its text. */
  readonly cause: string | null;
  /** The walker's state, read as "searching" while a refused read waits on its renewal. */
  readonly passState: StoreSearchState;
  /** The question this render's walker answers. */
  readonly question: number;
  /** The store's reading of the match set, once its first page answered. */
  readonly ready: StoreSearchMeta | null;
  /** The words and filters the walker is answering. */
  readonly askedText: MutableRefObject<AskedSearch | null>;
  /** Ask again, at once. */
  retry(): void;
}

export function useStorePass(
  engine: OhmailEngine,
  trimmed: string,
  sort: ServerSearchSort,
  storeFilters: ServerSearchFilters | undefined,
  result: LocalSearchResult | null,
  /** The question is narrowed beside its words: with none it is still asked. */
  blankAsks: boolean,
  localStore = false,
): StorePass {
  /* The device's rows at this render, which the walker reads when the store's first page lands.
     Only the tier it asks for is keyed — a wordless local filter asks for neither. */
  const deviceRows = useRef(result);
  deviceRows.current = result;
  const walker = useMemo(() => new StoreSearchWalker(engine), [engine]);
  const rev = useSyncExternalStore(walker.subscribe, walker.revision, walker.revision);
  const [retryTick, setRetryTick] = useState(0);
  const available = engine.serverSearchAvailable();

  /* Only typed text waits for a remote store. Hold its count and facets on either store for
     STORE_SEARCH_FOLLOWUP_HOLD_MS, so a prefix costs the store one page. Enter, the two "search
     again" controls, a pressed facet and a sort change settle the question: they ask at once. */
  const askedTick = useRef(retryTick);
  // Starts as the empty field, so a question opened with a pressed filter is settled at once, not as typed text.
  const lastText = useRef<string>("");
  const askedText = useRef<AskedSearch | null>(null);
  useEffect(() => {
    const asked = askedTick.current !== retryTick;
    askedTick.current = retryTick;
    const typed = lastText.current !== trimmed;
    lastText.current = trimmed;
    // A single character is not a question: the local arm ignores it, and so does the store. No words with the
    // question narrowed (a person, unread, the days) is every letter the narrowing keeps.
    if (trimmed.length === 1 || (trimmed === "" && !blankAsks)) {
      walker.clear();
      askedText.current = null;
      return undefined;
    }
    const settled = asked || !typed;
    walker.start(
      { query: trimmed, sort, ...(storeFilters ? { filters: storeFilters } : {}) },
      (tier) =>
        ((tier === "similar" ? deviceRows.current?.similar : deviceRows.current?.items) ?? []).map((h) =>
          searchConversationKeyOf(h.message),
        ),
      localStore ? "local" : settled ? 0 : ARCHIVE_DEBOUNCE_MS,
      settled ? 0 : STORE_SEARCH_FOLLOWUP_HOLD_MS,
    );
    askedText.current = { question: walker.question(), text: trimmed, filters: storeFilters };
    return () => walker.stop();
    // `sort` and the pressed facet are NEW QUESTIONS for the store, not re-presentations.
  }, [walker, trimmed, available, retryTick, sort, storeFilters, deviceRows, blankAsks, localStore]);
  useEffect(() => () => walker.clear(), [walker]);

  const cause = walker.failureCause();
  /* A 401 is the session's answer: still searching while the renewal is out, asked again once it lands.
     A read the wire failed is asked again on each drain that completes — the server answering again. */
  const read = useMemo(
    () => ({
      subscribe: walker.subscribe,
      cause: () => walker.failureCause(),
      answered: () => walker.info() !== null,
      reask: () => setRetryTick((n) => n + 1),
      drains: {
        completed: () => engine.drainsCompleted(),
        subscribe: (cb: () => void) => engine.subscribe(cb),
      },
    }),
    [walker, engine],
  );
  const renewing = useSessionReask(read);
  const passState: StoreSearchState = renewing ? "searching" : walker.state();
  const question = walker.question();
  useEffect(() => {
    // A walk the store cut short is not finished, not unanswered: its cause is said on screen, not logged as a failure.
    if (cause !== null && cause !== STORE_CUT_SHORT) logUnanswered(cause);
  }, [question, cause]);

  const ready = walker.info();
  /* The verdict below is committed: the walker hands this question's timings to the engine, which
     carries them to a desktop's engine log (`search-phases.ts`) and nowhere on the web. */
  useEffect(() => {
    if (ready !== null || cause !== null) walker.painted();
  }, [walker, ready, cause]);

  return {
    walker,
    rev,
    available,
    cause,
    passState,
    question,
    ready,
    askedText,
    retry: () => setRetryTick((n) => n + 1),
  };
}

/**
 * THE STORE'S LIST IS A WINDOW over the walker's slots. Ask for the pages on screen.
 */
export function useStoreWindow(
  walker: StoreSearchWalker,
  storeReady: boolean,
  storeLength: number,
  rev: number,
  scrollerRef: RefObject<HTMLElement | null>,
  offset: number,
): { win: ListWindow; want: (start: number, end: number) => void } {
  /* The question the walker answers — its words, sort and pressed facet: a new question is another
     list, and nothing of the last one is held into it. Pages of the same question keep holding. */
  const win = useListWindow({
    scrollerRef,
    count: storeLength + offset,
    listKey: String(walker.question()),
  });
  const want = useCallback(
    (start: number, end: number) => {
      if (storeReady && end > offset) walker.want(Math.max(0, start - offset), end - offset);
    },
    [walker, storeReady, offset],
  );
  useEffect(() => {
    want(win.visibleStart, win.visibleEnd);
  }, [want, win.visibleStart, win.visibleEnd, rev]);
  return { win, want };
}
