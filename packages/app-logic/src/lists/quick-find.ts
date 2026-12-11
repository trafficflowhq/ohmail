/**
 * A LIST'S OWN FIELD: the words typed in the field at the head of a mail list (the Ohbox, News, Receipts, the piles,
 * the Screener), kept per list while the app runs, and the one match the lists filter their rows by. The match is
 * on the device and instant: the sender, every person on the letter, their addresses, the subject and the preview
 * (and what a list adds, a receipt's amount). After Enter the list is widened: the same words from the rest of the
 * mail stand under its own matches.
 */
import { useMemo, useSyncExternalStore } from "react";
import type { EmailAddress, EngineMessage } from "@ohmail/wire";

export type QuickPlace = "ohbox" | "news" | "receipts" | "later" | "parked" | "resurface" | "screener";
export const QUICK_PLACES: readonly QuickPlace[] = [
  "ohbox",
  "news",
  "receipts",
  "later",
  "parked",
  "resurface",
  "screener",
];
export const isQuickPlace = (place: string): place is QuickPlace =>
  (QUICK_PLACES as readonly string[]).includes(place);

export interface QuickState {
  readonly words: string;
  /** Enter was pressed on these words: the rest of the mail stands under the list's own matches. */
  readonly widened: boolean;
}
const IDLE: QuickState = { words: "", widened: false };
const states = new Map<string, QuickState>();
const shown = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function quickStateOf(place: string): QuickState {
  return states.get(place) ?? IDLE;
}
export function setQuickWords(place: string, words: string): void {
  const was = quickStateOf(place);
  if (was.words === words) return;
  /* New words are asked of this list again: Enter widens them anew. */
  states.set(place, { words, widened: words.trim() === "" ? false : was.widened && words === was.words });
  tell();
}
export function widenQuick(place: string): void {
  const was = quickStateOf(place);
  if (was.widened || was.words.trim() === "") return;
  states.set(place, { ...was, widened: true });
  tell();
}
/** Every list's words go, as when the account changes. */
export function forgetQuick(): void {
  if (states.size === 0) return;
  states.clear();
  shown.clear();
  tell();
}
export function useQuickState(place: string): QuickState {
  return useSyncExternalStore(
    subscribe,
    () => quickStateOf(place),
    () => IDLE,
  );
}

/** The letters a list holds under its words, which the rest of the mail is said without. */
export function quickHeld(place: string): ReadonlySet<string> {
  return shown.get(place) ?? new Set();
}

/** Lower case, without accents: "Zürich" is found by "zurich". */
export function foldWords(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase();
}
export function quickTerms(words: string): readonly string[] {
  return foldWords(words)
    .split(/\s+/)
    .filter((term) => term !== "");
}
const said = (a: EmailAddress | undefined) => (a ? `${a.name ?? ""} ${a.address}` : "");

/** Every term is somewhere in the letter's sender, people, subject, preview, or the list's own extra words. */
export function letterMatches(m: EngineMessage, terms: readonly string[], extra = ""): boolean {
  if (terms.length === 0) return true;
  const hay = foldWords(
    [said(m.from), ...m.to.map(said), ...m.cc.map(said), m.subject, m.snippet, m.amount ?? "", extra].join(
      "\n",
    ),
  );
  return terms.every((term) => hay.includes(term));
}

/**
 * A list's rows under its words: each row matches by any of its letters (a conversation by any member). `keep` names
 * a letter that stays whatever is typed: the one open beside the list, so the reading column keeps what it shows.
 */
export function useQuickRows<Row>(
  place: QuickPlace,
  rows: readonly Row[],
  /** A row's letters: a function that stays the same from render to render. */
  lettersOf: (row: Row) => readonly (EngineMessage | null | undefined)[],
  keep: string | null = null,
  /** These rows are all the list holds: the rest of the mail is said without them. */
  whole = true,
): readonly Row[] {
  const { words } = useQuickState(place);
  return useMemo(() => {
    const terms = quickTerms(words);
    if (whole) {
      const ids = new Set<string>();
      for (const row of rows) for (const m of lettersOf(row)) if (m) ids.add(m.id);
      shown.set(place, ids);
    }
    if (terms.length === 0) return rows;
    return rows.filter((row) =>
      lettersOf(row).some((m) => m != null && (m.id === keep || letterMatches(m, terms))),
    );
  }, [place, rows, lettersOf, words, keep, whole]);
}

/** A list's whole array of letters under its words. */
export function useQuickLetters(
  place: QuickPlace,
  rows: readonly EngineMessage[],
  keep: string | null = null,
  whole = true,
): readonly EngineMessage[] {
  return useQuickRows(place, rows, one, keep, whole);
}
const one = (m: EngineMessage) => [m];
