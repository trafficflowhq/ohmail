import { addressBook, matchAddresses, type EntityReader } from "@ohmail/client-engine";

/** Offer people from the same local address book as the mail composer. */
export function calendarInviteeSuggestions(reader: EntityReader, typed: string, exclude: readonly string[]) {
  const people = addressBook(reader, { exclude });
  const query = typed.trim();
  if (!query) return people.slice(0, 6);
  // Multiword: "lena e" must reach "Lena Eichspan", which per-word matching cannot.
  // The prefix may start at any word, so "van d" still reaches "Julia van der Meer".
  if (/\s/.test(query)) {
    // As in matchAddresses: compare as typed and in NFC, so either accent spelling reaches.
    const folded = (value: string) => ` ${value.toLowerCase().replace(/\s+/g, " ")}`;
    const prefix = folded(query);
    const prefixNfc = prefix.normalize("NFC");
    return people
      .filter((person) => {
        const name = folded(person.name);
        return name.includes(prefix) || name.normalize("NFC").includes(prefixNfc);
      })
      .slice(0, 6);
  }
  return matchAddresses(people, query, 6);
}
