import { firstNameOf } from "@ohmail/app-logic/text/first-name";

/** A person as the details print them: the name and the whole address, or the address alone. */
export const whole = (p: { name: string | null; address: string }): string => {
  const name = p.name?.trim();
  return name && name !== p.address.trim() ? `${name} ${p.address}` : p.address;
};

/**
 * The first name of each of `names`, for a narrow head; two people of one first name each keep the whole one, and a
 * name written "Last, First" stays whole rather than cutting at the comma, as firstNameOf does for grouped rows.
 */
export function firstNames(names: readonly (string | null)[]): (name: string | null) => string | null {
  // Case and accent encodings are one spelling, so counting and lookup fold them; replies keep the input.
  const keyOf = (name: string) => name.toLowerCase().normalize("NFC").trim().replace(/\s+/g, " ");
  // One person in To and in Cc is one person, so a whole name counts once, however its spelling was encoded.
  const countOf = new Map<string, number>();
  for (const name of new Set(names.map((n) => (n === null ? n : keyOf(n))))) {
    if (name === null) continue;
    const first = keyOf(firstNameOf(name));
    countOf.set(first, (countOf.get(first) ?? 0) + 1);
  }
  return (name) => {
    if (name === null) return null;
    const first = firstNameOf(name);
    return (countOf.get(keyOf(first)) ?? 0) > 1 ? name : first;
  };
}
