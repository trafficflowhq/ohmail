import { addressBook, matchAddresses, type EntityReader } from "@ohmail/client-engine";
import { displayNameKey } from "../text/label-key.js";

/** Offer people from the same local address book as the mail composer. */
export function calendarInviteeSuggestions(
  reader: EntityReader,
  typed: string,
  exclude: readonly string[],
  mode: "picker" | "quick" = "picker",
) {
  const people = addressBook(reader, { exclude });
  const query = typed.trim();
  if (mode === "quick") {
    // Quick add needs the person the typed word names exactly, however the
    // partial matches rank; a blank or unmatched word offers nobody.
    if (!query) return [];
    // A stored name may spell an accent as a separate mark, so key both sides.
    const wanted = displayNameKey(query).toLowerCase();
    const match = people.find(({ name }) => displayNameKey(name).split(/\s+/)[0]?.toLowerCase() === wanted);
    return match ? [match] : [];
  }
  if (!query) return people.slice(0, 6);
  // Phrase mode: "lena e" must reach "Lena Eichspan", which per-word matching cannot.
  // The prefix may start at any word, so "van d" still reaches "Julia van der Meer".
  return matchAddresses(people, query, 6, true);
}
