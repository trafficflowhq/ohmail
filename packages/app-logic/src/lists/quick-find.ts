/**
 * A LIST'S OWN FIELD: the words typed in the field at the head of a mail list (the Ohbox, News, Receipts, the piles,
 * the Screener, Trash, a folder), kept while the list stands, and the one match the lists filter their rows by.
 * Trash and a folder also ask their words of the whole list on the server (`whole-find.ts`). The match is
 * on the device and instant: the sender, every person on the letter, their addresses, the subject and the preview
 * (and what a list adds, a receipt's amount). After Enter the list is widened: the same words from the rest of the
 * mail stand under its own matches.
 *
 * TYPING NEVER WAITS FOR THE LIST. What the field shows (`typed`) changes within the keystroke, and only the field
 * hears it. The words the lists narrow by follow as a transition: React draws them between keys and drops a drawing
 * a newer key has overtaken, so the newest words always win and the caret never stalls behind a long list.
 */
import {
  createContext,
  useContext,
  startTransition,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { EmailAddress, EngineMessage } from "@ohmail/wire";
import { withoutNameBreaks } from "@trafficflow/core/sender-name";

export const QUICK_PLACES = [
  "ohbox",
  "news",
  "receipts",
  "later",
  "parked",
  "resurface",
  "screener",
  "action",
  "tags",
  "drafts",
  "history",
  "trash",
  "folder",
] as const;
export type QuickPlace = (typeof QUICK_PLACES)[number];
export const isQuickPlace = (place: string): place is QuickPlace =>
  (QUICK_PLACES as readonly string[]).includes(place);

/** One empty set for every list without a letter: who reads it each time it draws is answered the same. */
const NONE_HELD: ReadonlySet<string> = new Set();

export interface QuickState {
  readonly words: string;
  /** Enter was pressed on these words: the rest of the mail stands under the list's own matches. */
  readonly widened: boolean;
}
const IDLE: QuickState = { words: "", widened: false };
/** The scope provider owns both the immediate field and the list's deferred view. */
export function createQuickStore() {
  const states = new Map<string, QuickState>();
  /** What each field shows: ahead of `states` while the list catches up with a key. */
  const typedWords = new Map<string, string>();
  const shown = new Map<string, ReadonlySet<string>>();
  const listeners = new Set<() => void>();
  const fieldListeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const tellFields = () => {
    for (const listener of fieldListeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const subscribeField = (listener: () => void) => {
    fieldListeners.add(listener);
    return () => {
      fieldListeners.delete(listener);
    };
  };

  function quickStateOf(place: string): QuickState {
    return states.get(place) ?? IDLE;
  }
  /** What the field shows: the words as typed, which the list's own words follow. */
  function quickTypedOf(place: string): string {
    return typedWords.get(place) ?? quickStateOf(place).words;
  }
  function setTyped(place: string, words: string): void {
    if (quickTypedOf(place) === words) return;
    typedWords.set(place, words);
    tellFields();
  }
  /** The list's words, at once: the field and the list together (a clear, Escape). */
  function setQuickWords(place: string, words: string): void {
    setTyped(place, words);
    const was = quickStateOf(place);
    if (was.words === words) return;
    /* New words are asked of this list again: Enter widens them anew. */
    states.set(place, { words, widened: words.trim() === "" ? false : was.widened && words === was.words });
    tell();
  }
  /** A key in the field: the field shows it now, the list narrows to it as soon as the keys leave room. */
  function typeQuickWords(place: string, words: string): void {
    setTyped(place, words);
    startTransition(() => setQuickWords(place, words));
  }
  /** Enter: the words in the field, not the ones the list has caught up to, are widened. */
  function widenQuick(place: string): void {
    setQuickWords(place, quickTypedOf(place));
    const was = quickStateOf(place);
    if (was.widened || was.words.trim() === "") return;
    states.set(place, { ...was, widened: true });
    tell();
  }
  /** Every list's words go, as when the account changes. */
  function forgetQuick(): void {
    /* Held ids go too, so a list with untouched words does not keep an old set. */
    shown.clear();
    if (states.size === 0 && typedWords.size === 0) return;
    states.clear();
    typedWords.clear();
    tell();
    tellFields();
  }
  /** The words of every list but this one go: a person who left a list finds it whole when they come back. */
  function leaveQuick(place: string): void {
    for (const list of new Set([...states.keys(), ...typedWords.keys()]))
      if (list !== place) setQuickWords(list, "");
  }
  /** The letters a list holds under its words, which the rest of the mail is said without. */
  function quickHeld(place: string): ReadonlySet<string> {
    return shown.get(place) ?? NONE_HELD;
  }
  /** The list a place's words were typed in (a folder's id): another list of the place starts with an empty field. */
  const lists = new Map<string, string>();
  function quickList(place: string, list: string): void {
    const was = lists.get(place);
    lists.set(place, list);
    if (was !== undefined && was !== list) setQuickWords(place, "");
  }

  return {
    subscribe,
    subscribeField,
    quickStateOf,
    quickTypedOf,
    setQuickWords,
    typeQuickWords,
    widenQuick,
    forgetQuick,
    leaveQuick,
    quickHeld,
    quickList,
    shown,
  };
}
const standalone = createQuickStore();
export const QuickScope = createContext(standalone);
export const useQuickStore = () => useContext(QuickScope);
export const forgetQuick = standalone.forgetQuick;
/**
 * The list's words. Not an external-store read: a list that hears them inside a transition draws them as one, which
 * a store read would turn into a blocking drawing.
 */
export function useQuickState(place: string): QuickState {
  const { subscribe, quickStateOf } = useQuickStore();
  const [held, hold] = useState(() => ({ place, state: quickStateOf(place) }));
  useLayoutEffect(() => {
    const follow = () =>
      hold((was) => {
        const state = quickStateOf(place);
        return was.place === place && was.state === state ? was : { place, state };
      });
    follow();
    return subscribe(follow);
  }, [place, subscribe, quickStateOf]);
  return held.place === place ? held.state : quickStateOf(place);
}
/** What the field shows, within the keystroke. */
export function useQuickTyped(place: string): string {
  const { subscribeField, quickTypedOf } = useQuickStore();
  return useSyncExternalStore(
    subscribeField,
    () => quickTypedOf(place),
    () => "",
  );
}

/** Lower case, without accents, quotes and the invisible line breaks, ß as ss, the Greek s at a word's end as any other:
 * "Zürich" is found by "zurich", "Sean O'Brien" by "obrien" and "Straße" by "strasse". */
export function foldWords(text: string): string {
  /* Joined letters (U+FB00 to U+FB06) become their plain letters, so a pasted "Confirmation" spelling is found. */
  return withoutNameBreaks(text)
    .replace(/[\u{FB00}-\u{FB06}]/gu, (joined) => joined.normalize("NFKD"))
    .normalize("NFD")
    .replace(/[\p{Mn}"“”„‟«»‹›'’‘‚‛ʼ`´]/gu, "")
    .toLowerCase()
    .replaceAll("ß", "ss")
    .replaceAll("ς", "σ");
}
/** Where each term stands in a drawn text, read as {@link foldWords} reads it: start and end in the text as drawn. */
export function termsAt(text: string, terms: readonly string[]): readonly (readonly [number, number])[] {
  const whole = foldWords(text);
  if (!terms.some((term) => whole.includes(term))) return [];
  let words = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let at = 0;
  for (const drawn of text) {
    const read = foldWords(drawn);
    const end = at + drawn.length;
    // An accent written as a letter of its own belongs to the one before it.
    if (read === "" && /\p{Mn}/u.test(drawn) && ends.at(-1) === at) ends[ends.length - 1] = end;
    for (let i = 0; i < read.length; i += 1) {
      starts.push(at);
      ends.push(end);
    }
    words += read;
    at = end;
  }
  const found: (readonly [number, number])[] = [];
  // From letter to letter: a mark left out within a word can make two places of it overlap.
  for (const term of terms)
    for (let i = words.indexOf(term); term !== "" && i !== -1; i = words.indexOf(term, i + 1))
      found.push([starts[i]!, ends[i + term.length - 1]!]);
  return found;
}
export function quickTerms(words: string): readonly string[] {
  return foldWords(words)
    .split(/\s+/)
    .filter((term) => term !== "");
}
const said = (a: EmailAddress | undefined) => (a ? `${a.name ?? ""} ${a.address}` : "");

/** Each letter's words, folded once: a letter is a snapshot (a change is a new object), so a key only compares. */
const folded = new WeakMap<EngineMessage, { readonly extra: string; readonly hay: string }>();
function hayOf(m: EngineMessage, extra: string): string {
  const kept = folded.get(m);
  if (kept !== undefined && kept.extra === extra) return kept.hay;
  const hay = foldWords(
    // A row an older app stored may lack its recipients.
    [
      said(m.from),
      ...(m.to ?? []).map(said),
      ...(m.cc ?? []).map(said),
      m.subject,
      m.snippet,
      m.amount ?? "",
      extra,
    ].join("\n"),
  );
  folded.set(m, { extra, hay });
  return hay;
}

/** Every term is somewhere in the letter's sender, people, subject, preview, or the list's own extra words. */
export function letterMatches(m: EngineMessage, terms: readonly string[], extra = ""): boolean {
  if (terms.length === 0) return true;
  const hay = hayOf(m, extra);
  return terms.every((term) => hay.includes(term));
}

export function useFiltering(place: string): boolean {
  return quickTerms(useQuickState(place).words).length > 0;
}

/** A conversation matches by any of its letters. Being open never counts as a match. */
export function useQuickRows<Row>(
  place: QuickPlace,
  rows: readonly Row[],
  /** A row's letters: a function that stays the same from render to render. */
  lettersOf: (row: Row) => readonly (EngineMessage | null | undefined)[],
  /** These rows are all the list holds: the rest of the mail is said without them. */
  whole = true,
): readonly Row[] {
  const { shown } = useQuickStore();
  const { words } = useQuickState(place);
  return useMemo(() => {
    const terms = quickTerms(words);
    if (whole) {
      const ids = new Set<string>();
      for (const row of rows) for (const m of lettersOf(row)) if (m) ids.add(m.id);
      shown.set(place, ids);
    }
    if (terms.length === 0) return rows;
    return rows.filter((row) => lettersOf(row).some((m) => m != null && letterMatches(m, terms)));
  }, [place, rows, lettersOf, words, whole, shown]);
}

/** A list's whole array of letters under its words. */
export function useQuickLetters(
  place: QuickPlace,
  rows: readonly EngineMessage[],
  whole = true,
): readonly EngineMessage[] {
  return useQuickRows(place, rows, one, whole);
}
const one = (m: EngineMessage) => [m];
