import { searchForms } from "../text/search-forms.js";

/** Word by word: every word typed is in the label, in any order ("go ohbox" finds "Go to the Ohbox"). */
export function narrow<T extends { readonly label: string }>(
  rows: readonly T[],
  query: string,
): readonly T[] {
  /* Pasted text brings tabs and nonbreaking spaces: split on runs of whitespace only, so a format control
     stays inside its word for searchForms to fold away. A token that is only format marks (zero-width
     space, soft hyphen) is not a word — pasting hides them between real words. */
  const tokens = query.match(/\P{White_Space}+/gu);
  if (tokens === null) return rows;
  const words = tokens.filter((word) => /\P{Cf}/u.test(word));
  if (words.length === 0) return [];
  const wordForms = words.map((word) => searchForms(word));
  /* A keyboard without umlaut keys spells them ae, oe and ue: such a word is looked for with its umlauts too. The
     label itself is never spelled out, or "euer" would start in the middle of the ä of "Bäuerin". */
  const umlauts = wordForms.map(({ folded }) =>
    /[aou]e/u.test(folded) ? folded.replaceAll("ae", "ä").replaceAll("oe", "ö").replaceAll("ue", "ü") : null,
  );
  return rows.filter((row) => {
    const labelForms = searchForms(row.label);
    return wordForms.every(
      (word, i) =>
        labelForms.nfc.includes(word.nfc) ||
        labelForms.folded.includes(word.folded) ||
        (umlauts[i] != null && labelForms.folded.includes(umlauts[i])),
    );
  });
}
