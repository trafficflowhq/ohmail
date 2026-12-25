import { addressBook, matchAddresses, type EntityReader } from "@ohmail/client-engine";

/** Offer people from the same local address book as the mail composer. */
export function calendarInviteeSuggestions(reader: EntityReader, typed: string, exclude: readonly string[]) {
  const people = addressBook(reader, { exclude });
  const query = typed.trim();
  if (!query) return people.slice(0, 6);
  // Multiword: "lena e" must reach "Lena Eichspan", which per-word matching cannot.
  if (/\s/.test(query)) {
    const prefix = query.toLowerCase().replace(/\s+/g, " ");
    return people
      .filter((person) => person.name.toLowerCase().replace(/\s+/g, " ").startsWith(prefix))
      .slice(0, 6);
  }
  return matchAddresses(people, query, 6);
}
