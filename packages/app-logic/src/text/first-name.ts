import { displayNameKey } from "./label-key.js";
import { hasVisibleName } from "./idn.js";

/**
 * The first word of a name. A name with no space, one written "Last, First", a quoted mailbox, or one whose first
 * word is an abbreviation ending in a full stop ("Dr.", an initial) stays whole, as the person is told by the whole.
 */
export function firstNameOf(name: string): string {
  const n = name.trim();
  if (/[,，،]/.test(n) || !/\s/.test(n)) return n;
  /* A quoted mailbox stands for a sender with no name, like "Blue Team"@example.org: its words are its address. */
  if (n.startsWith('"') && n.includes('"@')) return n;
  for (const word of n.split(/[^\S\ufeff]+/u)) {
    if (!hasVisibleName(word)) continue;
    return word.endsWith(".") ? n : word;
  }
  return n;
}

/**
 * The first name of each of `names`, for a narrow head; two people of one first name each keep the whole one, and a
 * name written "Last, First" stays whole rather than cutting at the comma, as firstNameOf does for grouped rows.
 */
export function firstNames(names: readonly (string | null)[]): (name: string | null) => string | null {
  // Case, accent encodings, direction marks and invisible breaks (a zero-width space, a soft hyphen) are one
  // spelling, so counting and lookup fold them; replies keep the input.
  const keyOf = (name: string) => displayNameKey(name.replace(/\p{Bidi_Control}/gu, "").toLowerCase());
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
