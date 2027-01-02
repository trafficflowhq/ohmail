/**
 * THE QUESTION'S FILTERS ON THE WIRE. A person is `sender` (from them), `to` (to them, To or Cc) or `party` (either
 * side); unread is `unread`; the days are the first and the last millisecond of the days picked, in this window's
 * zone (the service reads both ends inclusive). Only a host whose server said it takes them (`searchBy` "people")
 * sends any of them: an older server ignores what it does not know and would answer every letter under a person's
 * name. An older-mail link carries its own absolute cutoff on every host.
 */
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { platformZone, type ServerSearchFilters } from "@ohmail/client-engine";
import { dayBounds } from "./dates.js";
import { watchClockRestore } from "../session/day-clock.js";
import { storeFiltersOf, type Pressed } from "./facets.js";
import { parseOperators, withoutOperator } from "./operators.js";
import type { SearchBy } from "./supplies.js";
import type { SearchDates, SearchListModel, SearchPerson } from "./types.js";

export { dayBounds } from "./dates.js";
export type { SearchBy } from "./supplies.js";

/** What the person set beside the words. */
export interface SearchNarrowing {
  readonly person: SearchPerson | null;
  readonly unread: boolean;
  readonly date: SearchDates | null;
  readonly before?: string;
}

export const NO_NARROWING: SearchNarrowing = { person: null, unread: false, date: null };

/** The API's upper date is inclusive, so the older-mail link ends just before the boundary. */
export function upperDate(n: SearchNarrowing): string | null {
  const last = n.date?.to ? (dayBounds(n.date.to)?.last ?? null) : null;
  if (n.before === undefined) return last;
  const earlier = new Date(Date.parse(n.before) - 1);
  if (!Number.isFinite(earlier.getTime())) return last;
  return last !== null && Date.parse(last) < earlier.getTime() ? last : earlier.toISOString();
}

export function filtersOf(n: SearchNarrowing, searchBy: SearchBy): ServerSearchFilters {
  const to = searchBy === "people" || n.before !== undefined ? upperDate(n) : null;
  const out: ServerSearchFilters = to === null ? {} : { dateTo: to };
  if (searchBy !== "people") return out;
  if (n.person !== null) {
    if (n.person.dir === "from") out.sender = n.person.address;
    else if (n.person.dir === "to") out.to = n.person.address;
    else out.party = n.person.address;
  }
  if (n.unread) out.unread = true;
  const from = n.date?.from ? dayBounds(n.date.from) : null;
  if (from !== null) out.dateFrom = from.first;
  return out;
}

/**
 * THE WORDS THE LIST ASKS: the field's text, trimmed; where the host's server takes a person, without a `from:` or
 * `to:` still being typed at its end (it names people, not words, until it is finished or a person is taken).
 */
export function wordsAsked(query: string, searchBy: SearchBy): string {
  if (searchBy !== "people") return query.trim();
  const { open } = parseOperators(query);
  return open !== null && (open.key === "from" || open.key === "to")
    ? withoutOperator(query, open).trim()
    : query.trim();
}

/** Whether anything beside the words narrows the question. */
export const narrowed = (n: SearchNarrowing): boolean =>
  n.person !== null || n.unread || n.date !== null || n.before !== undefined;

/** The question beside its words, as the list holds it: what is set, and what the store is asked with. */
export interface Question {
  readonly narrowing: SearchNarrowing;
  /** What is pressed, as it always went, and the question's own filters beside it; undefined where none is set. */
  readonly storeFilters: ServerSearchFilters | undefined;
  readonly isNarrowed: boolean;
  /** The model's own part of it, as the list hands it on. */
  readonly model: Pick<
    SearchListModel,
    "searchBy" | "person" | "unread" | "date" | "narrowed" | "setPerson" | "setUnread" | "setDate"
  >;
}

/**
 * A person, unread and the days, held only where the host's server takes them: elsewhere the question is the words
 * and the facet. Undefined where nothing is set, so a question with none is the request this build always sent.
 */
export function useQuestion(
  searchBy: SearchBy,
  pressed: Pressed,
  initial: () => SearchNarrowing = () => NO_NARROWING,
): Question {
  const [own, setNarrowing] = useState(initial);
  /* A device travelling abroad keeps its chosen civil days, but the day bounds must be read in the new zone:
     watch the wake (focus, unhide, thawed page) and move the zone only when it truly changed. */
  const [zone, setZone] = useState(platformZone);
  useEffect(() => {
    if (searchBy !== "people" || own.date === null) return undefined;
    const refresh = () => {
      const now = platformZone();
      setZone((prev) => (now === prev ? prev : now));
    };
    refresh();
    return watchClockRestore(refresh);
  }, [searchBy, own.date]);
  const narrowing = useMemo(() => {
    if (searchBy !== "people") {
      return own.before === undefined ? NO_NARROWING : { ...NO_NARROWING, before: own.before };
    }
    /* A wake in another zone: a fresh copy makes the lists and the wire filters read the day bounds again. */
    return own.date === null || zone === null ? own : { ...own };
  }, [searchBy, own, zone]);
  const storeFilters = useMemo((): ServerSearchFilters | undefined => {
    const both = { ...storeFiltersOf(pressed), ...filtersOf(narrowing, searchBy) };
    return Object.keys(both).length === 0 ? undefined : both;
  }, [pressed, narrowing, searchBy]);
  const isNarrowed = narrowed(narrowing) || (searchBy === "people" && pressed.length > 0);
  return {
    narrowing,
    storeFilters,
    isNarrowed,
    model: {
      searchBy,
      person: narrowing.person,
      unread: narrowing.unread,
      date: narrowing.date,
      narrowed: isNarrowed,
      setPerson: (person) => setNarrowing((n) => ({ ...n, person })),
      setUnread: (unread) => setNarrowing((n) => ({ ...n, unread })),
      setDate: (date) => setNarrowing((n) => ({ ...n, date, before: undefined })),
    },
  };
}

/** How long the keys rest before the question is drawn at once, in ms. */
const REST = 300;

/**
 * The field's words as they are asked. They follow the keys as soon as those leave room; a drawing a newer key overtook
 * is dropped. Every other change of the page starts such a drawing over too, and where mail keeps arriving it would
 * never end: once the keys have rested, or on Enter (`askNow`), the words are asked with the next drawing.
 */
export function useAsking(
  query: string,
  searchBy: SearchBy,
  linkedQuery?: string,
): {
  readonly asking: string;
  readonly trimmed: string;
  /** Ask the field's words with the next drawing; false where they are asked already. */
  askNow(): boolean;
} {
  const behind = useDeferredValue(query);
  const [due, setDue] = useState(query);
  const [seenLink, setSeenLink] = useState(linkedQuery);
  if (seenLink !== linkedQuery) {
    setSeenLink(linkedQuery);
    // Draw the linked words at once, with the facets from the same address.
    if (linkedQuery === query) setDue(query);
  }
  const waits = behind !== query && due !== query;
  useEffect(() => {
    if (!waits) return undefined;
    const timer = setTimeout(() => setDue(query), REST);
    return () => clearTimeout(timer);
  }, [waits, query]);
  const asking = due === query ? query : behind;
  const trimmed = wordsAsked(asking, searchBy);
  const askNow = () => {
    if (wordsAsked(query, searchBy) === trimmed) return false;
    setDue(query);
    return true;
  };
  return { asking, trimmed, askNow };
}
