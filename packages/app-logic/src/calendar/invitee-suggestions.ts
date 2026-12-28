import { addressBook, matchAddresses, type EntityReader } from "@ohmail/client-engine";
import { displayNameKey } from "../text/label-key.js";
import { nameSearchKey } from "../text/name-search-key.js";

/** Offer people from the same local address book as the mail composer. */
export function calendarInviteeSuggestions(
  reader: EntityReader,
  typed: string,
  exclude: readonly string[],
  mode: "picker" | "quick" = "picker",
) {
  return calendarInviteeLookup(reader, exclude)(typed, mode);
}

/**
 * THE BOOK BUILT ONCE, THEN QUERIED: the open guest picker holds this across keystrokes, so each
 * key re-runs the match instead of walking every message again. Rebuild when the mirror moves.
 */
export function calendarInviteeLookup(reader: EntityReader, exclude: readonly string[]) {
  const people = addressBook(reader, { exclude });
  return (typed: string, mode: "picker" | "quick" = "picker") => suggest(people, typed, mode);
}

function suggest(people: ReturnType<typeof addressBook>, typed: string, mode: "picker" | "quick") {
  const query = typed.trim();
  if (mode === "quick") {
    // Quick add needs the person the typed word names exactly, however the
    // partial matches rank; a blank or unmatched word offers nobody.
    if (!query) return [];
    // The spelling as typed first (an accent may be stored as a mark of its own), then the search's own folding.
    const as = (key: (word: string) => string) =>
      people.find(({ name }) => key(name).split(/\s+/)[0] === key(query));
    const match = as((word) => displayNameKey(word).toLowerCase()) ?? as(nameSearchKey);
    return match ? [match] : [];
  }
  if (!query) return people.slice(0, 6);
  // Phrase mode: "lena e" must reach "Lena Eichspan", which per-word matching cannot.
  // The prefix may start at any word, so "van d" still reaches "Julia van der Meer".
  return matchAddresses(people, query, 6, true);
}
