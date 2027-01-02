import { useEffect, useMemo, useRef, useState } from "react";
import { displayAddress } from "../text/idn.js";
import { filterOf, NONE_PRESSED, pressOf, type Pressed } from "./facets.js";
import { folderKeyOf } from "./place-inventory.js";
import { dayBounds, narrowed, type SearchNarrowing } from "./question.js";
import type { Translator } from "../text/translator.js";
import type { SearchFacetPick, SearchListInput } from "./types.js";

export const SEARCH_LINK_FIELDS = [
  "q",
  "folder",
  "folderLeaf",
  "sender",
  "files",
  "tag",
  "who",
  "dir",
  "unread",
  "since",
  "until",
  "before",
] as const;
type LinkWords = Readonly<Record<string, string>>;

// A shared link can carry spaces around an address; they are not part of the address, so both sides go.
function addressOf(word: string | undefined): string {
  return word?.trim() ?? "";
}

export function filtersFromLink(words: LinkWords, t: Translator): Pressed {
  const { folder, folderLeaf, files, tag } = words;
  const sender = addressOf(words.sender);
  if (!folder && !folderLeaf && !sender && files !== "1" && !tag) return NONE_PRESSED;
  return [
    // An explicit path always wins; a leaf word restores as the device's own filter, never a server path.
    ...(folder
      ? [filterOf({ group: "folder", key: folderKeyOf(folder), raw: folder, exactPath: true }, t)]
      : folderLeaf
        ? [filterOf({ group: "folder", key: folderLeaf, raw: null }, t)]
        : []),
    // The chip reads with its readable domain; the store and the link keep the trimmed address as it was.
    ...(sender ? [filterOf({ group: "from", key: displayAddress(sender), raw: sender }, t)] : []),
    ...(files === "1" ? [filterOf({ group: "refine" }, t)] : []),
    ...(tag ? [filterOf({ group: "tag", key: tag, raw: tag }, t)] : []),
  ];
}

function linkedDay(day: string | undefined): string | null {
  return day !== undefined && dayBounds(day) !== null ? day : null;
}

// A link cutoff must be one whole moment: a real day, a time of day and a zone. Anything looser is dropped,
// because a lenient parse would roll (a short year to 2000, February 30 to March) and silently cut the archive.
const BEFORE_SHAPE =
  /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?[0-5]\d)$/i;

/** The cutoff as an instant string, or null: only a whole ISO day, time and zone counts. */
function linkedBefore(word: string | undefined): string | null {
  if (word === undefined || !BEFORE_SHAPE.test(word)) return null;
  const instant = new Date(word);
  if (!Number.isFinite(instant.getTime())) return null;
  // The written day must be real: checked on its own UTC midnight, since the offset above could hide a roll.
  const day = word.slice(0, word.toUpperCase().indexOf("T"));
  // A day alone reads as its own UTC midnight.
  const midnight = new Date(day);
  if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(`${day}T`)) {
    return null;
  }
  return instant.toISOString();
}

/** The picker's ordering: two nulls give null; ends written in reverse are put back in order. */
export function orderedSearchDates(from: string | null, to: string | null) {
  if (from === null && to === null) return null;
  return from && to && from > to ? { from: to, to: from } : { from, to };
}

export function narrowingFromLink(words: LinkWords): SearchNarrowing {
  const from = linkedDay(words.since);
  const to = linkedDay(words.until);
  const before = linkedBefore(words.before);
  const who = addressOf(words.who);
  return {
    person: who
      ? {
          address: who,
          name: null,
          dir: words.dir === "from" || words.dir === "to" ? words.dir : "any",
        }
      : null,
    unread: words.unread === "1",
    date: orderedSearchDates(from, to),
    ...(before === null ? {} : { before }),
  };
}

function facetWords(pressed: Pressed): LinkWords {
  const tag = pressed.find((facet) => facet.group === "tag")?.raw;
  const place = pressed.find((facet) => facet.group === "folder");
  return {
    folder: place?.raw ?? "",
    ...(place && place.raw === undefined && !place.exactPath ? { folderLeaf: place.label } : {}),
    sender: pressed.find((facet) => facet.group === "from")?.raw ?? "",
    files: pressed.some((facet) => facet.group === "refine") ? "1" : "",
    ...(tag ? { tag } : {}),
  };
}

export function searchLink(query: string, pressed: Pressed, narrowing: SearchNarrowing): LinkWords {
  const { person, unread, date } = narrowing;
  return {
    q: query,
    ...facetWords(pressed),
    who: person?.address ?? "",
    dir: person?.dir ?? "",
    unread: unread ? "1" : "",
    since: date?.from ?? "",
    until: date?.to ?? "",
    before: narrowing.before ?? "",
  };
}

/** How long the field must be quiet for the question to count as settled: a burst of letters is one pause. */
const SETTLE_MS = 1000;

/** Whether the address already holds these words: every link field compared, a missing one read as empty. */
export function heldByLink(words: LinkWords, link: LinkWords | undefined): boolean {
  return SEARCH_LINK_FIELDS.every((field) => (words[field] ?? "") === (link?.[field] ?? ""));
}

/** The address's facet words as one string: a new object with the same words is the same facets, not a change. */
export function linkFacetKey(words: LinkWords | undefined): string {
  const { folder = "", folderLeaf = "", files = "", tag = "" } = words ?? {};
  return JSON.stringify([folder, folderLeaf, addressOf(words?.sender), files === "1", tag]);
}

/** Follow linked facets and keep a hand-picked filter when Back closes its reader. */
export function useSearchFilters({
  linkWords,
  openId,
  t,
  tags,
  searchBy,
}: Pick<SearchListInput, "linkWords" | "openId" | "t" | "tags" | "searchBy">) {
  const facetKey = linkFacetKey(linkWords);
  const [saved, setPressed] = useState<Pressed>(() =>
    linkWords ? filtersFromLink(linkWords, t) : NONE_PRESSED,
  );
  const [seen, setSeen] = useState({ facetKey, openId, words: linkWords });
  const [opener, setOpener] = useState<{ id: string; words: LinkWords }>();
  const [pickedInPreview, setPickedInPreview] = useState(false);
  if (seen.facetKey !== facetKey || seen.openId !== openId || !heldByLink(seen.words ?? {}, linkWords)) {
    setSeen({ facetKey, openId, words: linkWords });
    if (!seen.openId && openId && (openId !== opener?.id || !heldByLink(opener.words, seen.words))) {
      setOpener({ id: openId, words: seen.words ?? {} });
      setPickedInPreview(false);
    }
    const backToOpener =
      !!seen.openId && !openId && opener !== undefined && heldByLink(opener.words, linkWords);
    if (seen.facetKey !== facetKey) {
      const echo = linkFacetKey(facetWords(saved)) === facetKey;
      if (!echo && !(backToOpener && pickedInPreview)) {
        setPressed(linkWords ? filtersFromLink(linkWords, t) : NONE_PRESSED);
        setPickedInPreview(false);
      }
    }
    if (!openId && !backToOpener) setPickedInPreview(false);
  }
  const tag = saved.find((filter) => filter.group === "tag");
  const pressed = useMemo(
    () => (!tag || tags?.some(({ id }) => id === tag.raw) ? saved : saved.filter((filter) => filter !== tag)),
    [saved, tags, tag],
  );
  const storePressed = useMemo(() => saved.filter((filter) => filter.group !== "tag"), [saved]);
  const pick = (facet: SearchFacetPick) => {
    if (facet.group === "tag" && !tags?.some(({ id }) => id === facet.raw)) return;
    setPickedInPreview(!!openId);
    setPressed((was) => pressOf(was, filterOf(facet, t), searchBy === "people"));
  };
  const clearForTyping = () => {
    if (searchBy === "people" || saved.length <= (tag ? 1 : 0)) return;
    setPickedInPreview(false);
    setPressed(tag ? [tag] : NONE_PRESSED);
  };
  return { saved, tag, pressed, storePressed, pick, clearForTyping };
}

function writeSettled(
  query: string,
  pressed: Pressed,
  narrowing: SearchNarrowing,
  linkWords: LinkWords | undefined,
  onRefine: SearchListInput["onRefine"],
): void {
  if (onRefine === undefined) return;
  const words = searchLink(query, pressed, narrowing);
  if (!heldByLink(words, linkWords)) onRefine(words);
}

/** The question reaches the address without adding an entry to Back: filters at once, the words once they settle. */
export function useSearchFilterLink(
  {
    query,
    openId,
    linkWords,
    onRefine,
    typedSince,
  }: Pick<SearchListInput, "query" | "openId" | "linkWords" | "onRefine" | "typedSince">,
  pressed: Pressed,
  narrowing: SearchNarrowing,
): () => void {
  const facetKey = linkFacetKey(linkWords);
  const previous = useRef({ pressed, narrowing, facetKey });
  useEffect(() => {
    const prior = previous.current;
    previous.current = { pressed, narrowing, facetKey };
    // A new address brings its own facet words, and the list restores them; that is no click to write back.
    if (prior.facetKey !== facetKey || (prior.pressed === pressed && prior.narrowing === narrowing)) return;
    if (
      pressed.length > 0 ||
      narrowed(narrowing) ||
      query.trim() ||
      openId != null ||
      Object.keys(linkWords ?? {}).length > 0
    ) {
      onRefine?.(searchLink(query, pressed, narrowing));
    }
  }, [pressed, narrowing, query, openId, linkWords, facetKey, onRefine]);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (typedSince?.() ?? true) writeSettled(query, pressed, narrowing, linkWords, onRefine);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [query, pressed, narrowing, linkWords, onRefine, typedSince]);
  return () => writeSettled(query, pressed, narrowing, linkWords, onRefine);
}
