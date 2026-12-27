import { searchForms } from "../text/search-forms.js";

/** Word by word: every word typed is in the label, in any order ("go ohbox" finds "Go to the Ohbox"). */
export function narrow<T extends { readonly label: string }>(
  rows: readonly T[],
  query: string,
): readonly T[] {
  if (query.trim() === "") return rows;
  /* Pasted text brings tabs and nonbreaking spaces: split on any run of whitespace. A token that is only format
     marks (zero-width space, soft hyphen) is not a word — pasting hides them between real words. */
  const words = query.split(/\s+/).filter((word) => word !== "" && /\P{Cf}/u.test(word));
  if (words.length === 0) return [];
  const wordForms = words.map((word) => searchForms(word));
  return rows.filter((row) => {
    const labelForms = searchForms(row.label);
    return wordForms.every(
      (word) => labelForms.plain.includes(word.plain) || labelForms.folded.includes(word.folded),
    );
  });
}
