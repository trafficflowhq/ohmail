/** Word by word: every word typed is in the label, in any order ("go ohbox" finds "Go to the Ohbox"). */
export function narrow<T extends { readonly label: string }>(
  rows: readonly T[],
  query: string,
): readonly T[] {
  /* Pasted text brings tabs and nonbreaking spaces: split on any run of whitespace. */
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");
  if (words.length === 0) return rows;
  /* Pasted umlauts may carry a combining mark: also compare the NFC spellings. */
  /* ß written as ss (or the other way) is the same word: compare the ss spellings too. */
  const wordForms = words.map((word) => {
    const nfc = word.normalize("NFC");
    return { plain: word, nfc, ss: nfc.replace(/ß/g, "ss") };
  });
  return rows.filter((row) => {
    const label = row.label.toLowerCase();
    const labelNfc = label.normalize("NFC");
    const labelSs = labelNfc.replace(/ß/g, "ss");
    return wordForms.every(
      (word) => label.includes(word.plain) || labelNfc.includes(word.nfc) || labelSs.includes(word.ss),
    );
  });
}
