import { useEffect, useRef } from "react";
import { displayAddress } from "../text/idn.js";
import { filterOf, NONE_PRESSED, type Pressed } from "./facets.js";
import { folderKeyOf } from "./place-inventory.js";
import { dayBounds, narrowed, type SearchNarrowing } from "./question.js";
import type { Translator } from "../text/translator.js";
import type { SearchListInput } from "./types.js";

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

export function searchLink(query: string, pressed: Pressed, narrowing: SearchNarrowing): LinkWords {
  const { person, unread, date } = narrowing;
  const tag = pressed.find((facet) => facet.group === "tag")?.raw;
  const place = pressed.find((facet) => facet.group === "folder");
  return {
    q: query,
    folder: place?.raw ?? "",
    ...(place && place.raw === undefined && !place.exactPath ? { folderLeaf: place.label } : {}),
    sender: pressed.find((facet) => facet.group === "from")?.raw ?? "",
    files: pressed.some((facet) => facet.group === "refine") ? "1" : "",
    ...(tag ? { tag } : {}),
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
  const linkedTag = linkWords?.tag || undefined;
  const previous = useRef({ pressed, narrowing, linkedTag });
  useEffect(() => {
    const prior = previous.current;
    previous.current = { pressed, narrowing, linkedTag };
    // A tag read from a new address already has a link.
    if (prior.linkedTag !== linkedTag || (prior.pressed === pressed && prior.narrowing === narrowing)) return;
    if (
      pressed.length > 0 ||
      narrowed(narrowing) ||
      query.trim() ||
      openId != null ||
      Object.keys(linkWords ?? {}).length > 0
    ) {
      onRefine?.(searchLink(query, pressed, narrowing));
    }
  }, [pressed, narrowing, query, openId, linkWords, linkedTag, onRefine]);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (typedSince?.() ?? true) writeSettled(query, pressed, narrowing, linkWords, onRefine);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [query, pressed, narrowing, linkWords, onRefine, typedSince]);
  return () => writeSettled(query, pressed, narrowing, linkWords, onRefine);
}
