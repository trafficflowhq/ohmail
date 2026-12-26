/**
 * How far a folder word is from the word an operator typed: a better rank first, the first in the inventory when two
 * are as near. Ranks: spelled as typed, then its case only, then its case with the composition folded (NFC), then
 * that with ordinary spaces dropped, then that with every kind of gap dropped (a nonbreaking space included).
 */
export function distanceOf(word: string, typed: string): number {
  if (word === typed) return 0;
  const lower = word.toLowerCase();
  const value = typed.toLowerCase();
  if (lower === value) return 1;
  const foldedWord = lower.normalize("NFC");
  const foldedValue = value.normalize("NFC");
  if (foldedWord === foldedValue) return 2;
  if (foldedWord.split(" ").join("") === foldedValue.split(" ").join("")) return 3;
  if (foldedWord.replace(/\s+/gu, "") === foldedValue.replace(/\s+/gu, "")) return 4;
  return 5;
}
