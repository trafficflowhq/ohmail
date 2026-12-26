/** Word by word: every word typed is in the label, in any order ("go ohbox" finds "Go to the Ohbox"). */
export function narrow<T extends { readonly label: string }>(
  rows: readonly T[],
  query: string,
): readonly T[] {
  /* Pasted text brings tabs and nonbreaking spaces: split on any run of whitespace. */
  const words = query.split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) return rows;
  /* Pasted umlauts may carry a combining mark: also compare the NFC spellings. */
  /* ß written as ss (or the other way) is the same word: compare the ss spellings too. */
  /* A capital prefix lowercases to a final sigma where the label has an internal one. */
  const forms = (text: string) => {
    const plain = text.toLowerCase();
    return { plain, folded: plain.normalize("NFC").replaceAll("ς", "σ").replaceAll("ß", "ss") };
  };
  const wordForms = words.map((word) => forms(word));
  return rows.filter((row) => {
    const labelForms = forms(row.label);
    return wordForms.every(
      (word) => labelForms.plain.includes(word.plain) || labelForms.folded.includes(word.folded),
    );
  });
}
