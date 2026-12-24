/** A person as the details print them: the name and the whole address, or the address alone. */
export const whole = (p: { name: string | null; address: string }): string =>
  p.name?.trim() ? `${p.name.trim()} ${p.address}` : p.address;

/** The first name of each of `names`, for a narrow head; two people of one first name each keep the whole one. */
export function firstNames(names: readonly (string | null)[]): (name: string | null) => string | null {
  const firstOf = (name: string | null) => name?.split(/\s+/, 1)[0] ?? null;
  // One person in To and in Cc is one person, so a whole name counts once.
  const firsts = [...new Set(names)].map(firstOf);
  return (name) => {
    const first = firstOf(name);
    return first !== null && firsts.filter((other) => other === first).length > 1 ? name : first;
  };
}
