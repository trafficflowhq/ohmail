/** A person as the details print them: the name and the whole address, or the address alone. */
export const whole = (p: { name: string | null; address: string }): string =>
  p.name?.trim() ? `${p.name.trim()} ${p.address}` : p.address;

/**
 * The first name of each of `names`, for a narrow head; two people of one first name each keep the whole one, and a
 * name written "Last, First" stays whole rather than cutting at the comma, as firstNameOf does for grouped rows.
 */
export function firstNames(names: readonly (string | null)[]): (name: string | null) => string | null {
  // A comma means the name is surname-first, where cutting at the comma would drop the given name.
  const firstOf = (name: string | null) =>
    name !== null && name.includes(",") ? name : (name?.split(/\s+/, 1)[0] ?? null);
  // Two encodings of one accent are one spelling, so counting and lookup use NFC keys while replies keep the input.
  const keyOf = (name: string) => name.normalize("NFC");
  // One person in To and in Cc is one person, so a whole name counts once, however its accent was encoded.
  const countOf = new Map<string, number>();
  for (const name of new Set(names.map((n) => (n === null ? n : keyOf(n))))) {
    if (name === null) continue;
    const first = firstOf(name);
    if (first !== null) countOf.set(keyOf(first), (countOf.get(keyOf(first)) ?? 0) + 1);
  }
  return (name) => {
    if (name === null) return null;
    const first = firstOf(name);
    return first !== null && (countOf.get(keyOf(first)) ?? 0) > 1 ? name : first;
  };
}
