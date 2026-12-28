/**
 * A LIST'S WORDS ASKED OF THE WHOLE LIST, for the lists the server pages (Trash, a folder): the field narrows what the
 * list holds at once (`quick-find.ts`); once the words settle the server is asked for every letter they find in the
 * whole list, a page at a time. A walk that comes back short of a page goes on by itself until it fills one, ends, or
 * has asked {@link WHOLE_FIND_READS} pages; then the person asks for more. "Nothing matches" is said only once the
 * server has said there is no more. An answer that does not say it kept
 * only what the words find (a server older than the field) is never shown: the list stays narrowed on what it holds.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { quickTerms, useQuickState } from "./quick-find.js";

/** One answer to the words, as the engine's list reads answer: a page, or why there is none. */
export type WholeFindAnswer<Row> =
  | {
      readonly state: "ready";
      readonly items: readonly Row[];
      readonly nextCursor: string | null;
      readonly found?: true;
    }
  | { readonly state: "unavailable" }
  | { readonly state: "failed" };

export interface WholeFind<Row> {
  /** Every letter the server's answers found so far, in their order, each once. */
  readonly rows: readonly Row[];
  /** The words are being asked: a page is on its way. */
  readonly loading: boolean;
  /** The server has said there is no more under these words. */
  readonly done: boolean;
  /** The server could not answer (or takes no words): the list says what it holds under them. */
  readonly local: boolean;
  /** Ask for the next page of matches; nothing while one is on its way or after the last. */
  readonly more: () => void;
}

/** Matches a walk gathers before it waits for the person to ask for more. */
export const WHOLE_FIND_PAGE = 50;
/**
 * Pages a walk asks by itself before it waits for the person: a Trash read walks at most 1,200 letters, so a word
 * that matches nothing in a large Trash is asked a few thousand letters at a time, never the whole of it at once.
 */
export const WHOLE_FIND_READS = 4;
/** Words stand this long before the server is asked: the field narrows what the list holds meanwhile. */
const SETTLE_MS = 250;

interface Walk<Row> {
  readonly asked: string;
  readonly rows: readonly Row[];
  readonly cursor: string | null;
  readonly loading: boolean;
  readonly done: boolean;
  readonly local: boolean;
}

const IDLE = { rows: [], cursor: null, loading: false, done: false, local: false } as const;

export function useWholeFind<Row extends { readonly id: string }>(
  place: string,
  /** The list the words are asked of (a folder's id): another list starts over. */
  list: string,
  ask: ((q: string, cursor: string | null) => Promise<WholeFindAnswer<Row>>) | null,
): WholeFind<Row> {
  const { words } = useQuickState(place);
  const typed = quickTerms(words).length > 0;
  const asked = ask !== null && typed ? words.trim() : "";
  const [walk, setWalk] = useState<Walk<Row>>({ asked: "", ...IDLE });
  const askRef = useRef(ask);
  askRef.current = ask;
  /* Each question counts up: an answer to an older one is dropped. */
  const question = useRef(0);

  const go = useCallback((n: number, q: string, from: string | null, held: readonly Row[]) => {
    const step = async (
      cursor: string | null,
      rows: readonly Row[],
      gathered: number,
      reads: number,
    ): Promise<void> => {
      const fn = askRef.current;
      if (fn === null || question.current !== n) return;
      let out: WholeFindAnswer<Row>;
      try {
        out = await fn(q, cursor);
      } catch {
        out = { state: "failed" };
      }
      if (question.current !== n) return;
      if (out.state === "failed" || out.state === "unavailable") {
        /* A lost later page keeps the walk where it stands; the person asks for more. Even an empty
           matching page can carry a continuation — a scan of many letters without a match yet still has one. */
        if (cursor !== null) {
          setWalk({ asked: q, rows, cursor, loading: false, done: false, local: false });
          return;
        }
      }
      if (out.state !== "ready" || out.found !== true) {
        setWalk({ asked: q, rows: [], cursor: null, loading: false, done: true, local: true });
        return;
      }
      /* A repeat within the page is no new match either: each accepted id joins seen as it is taken. */
      const seen = new Set(rows.map((r) => r.id));
      const fresh: Row[] = [];
      for (const r of out.items) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        fresh.push(r);
      }
      const next = [...rows, ...fresh];
      const total = gathered + fresh.length;
      const ended = out.nextCursor === null;
      const goOn = !ended && total < WHOLE_FIND_PAGE && reads + 1 < WHOLE_FIND_READS;
      setWalk({ asked: q, rows: next, cursor: out.nextCursor, loading: goOn, done: ended, local: false });
      if (goOn) await step(out.nextCursor, next, total, reads + 1);
    };
    setWalk((was) => ({ ...was, asked: q, loading: true }));
    void step(from, held, 0, 0);
  }, []);

  useEffect(() => {
    question.current += 1;
    const n = question.current;
    setWalk({ asked, ...IDLE });
    if (asked === "") return undefined;
    const timer = setTimeout(() => go(n, asked, null, []), SETTLE_MS);
    return () => {
      clearTimeout(timer);
      /* Leaving retires the request too: both checks in step then drop an answer already in flight. */
      question.current += 1;
    };
  }, [asked, list, go]);

  const more = useCallback(() => {
    if (walk.asked === "" || walk.loading || walk.done || walk.cursor === null) return;
    go(question.current, walk.asked, walk.cursor, walk.rows);
  }, [walk, go]);

  const current = walk.asked === asked;
  return {
    rows: current ? walk.rows : [],
    loading:
      asked !== "" && (!current || walk.loading || (!walk.done && walk.cursor === null && !walk.local)),
    done: current && walk.done,
    /* No server to ask (the list holds the whole of itself, or no transport answers): what it holds is the answer. */
    local: typed && (ask === null || (current && walk.local)),
    more,
  };
}
