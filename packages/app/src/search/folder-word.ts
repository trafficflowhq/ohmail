import { searchForms } from "../text/search-forms.js";

/**
 * How far a folder word is from the word an operator typed: a better rank first, the first in the inventory when two
 * are as near. Ranks: 0 spelled exactly as typed, 1 its case only, then the composition folded (NFC) in three steps —
 * as it is 2, with ordinary spaces dropped 3, with every kind of gap dropped 4 — and, only where the NFC forms
 * already differ, the folded spelling from the search forms (ss for the sharp s, the final sigma for the plain one):
 * a hit there scores 4.25 plus its own gap rank divided by 4. SearchList takes only scores below 5.
 */
export function distanceOf(word: string, typed: string): number {
  if (word === typed) return 0;
  const wordForms = searchForms(word);
  const typedForms = searchForms(typed);
  if (wordForms.plain === typedForms.plain) return 1;
  const nfcRank = gapRank(wordForms.nfc, typedForms.nfc);
  if (nfcRank !== null) return 2 + nfcRank;
  const foldedRank = gapRank(wordForms.folded, typedForms.folded);
  if (foldedRank === null) return 5;
  /* The fold collapses gaps, so the original whitespace counts again as a penalty of its own. */
  const gapPenalty = gapRank(word.replace(/\S+/gu, ""), typed.replace(/\S+/gu, ""));
  return 4.25 + Math.max(foldedRank, gapPenalty ?? 2) / 4;
}

/** The same word up to gaps: as it is, then with ordinary spaces dropped, then with every kind of gap dropped; null
 * where the words differ however the gaps go. */
function gapRank(a: string, b: string): 0 | 1 | 2 | null {
  if (a === b) return 0;
  if (a.split(" ").join("") === b.split(" ").join("")) return 1;
  if (a.replace(/\s+/gu, "") === b.replace(/\s+/gu, "")) return 2;
  return null;
}
