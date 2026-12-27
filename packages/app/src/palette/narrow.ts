import { searchForms } from "../text/search-forms.js";

/** Word by word: every word typed is in the label, in any order ("go ohbox" finds "Go to the Ohbox"). */
export function narrow<T extends { readonly label: string }>(
  rows: readonly T[],
  query: string,
): readonly T[] {
  /* Pasted text brings tabs and nonbreaking spaces: split on any run of whitespace. */
  const words = query.split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) return rows;
  const wordForms = words.map((word) => searchForms(word));
  return rows.filter((row) => {
    const labelForms = searchForms(row.label);
    return wordForms.every(
      (word) => labelForms.plain.includes(word.plain) || labelForms.folded.includes(word.folded),
    );
  });
}
