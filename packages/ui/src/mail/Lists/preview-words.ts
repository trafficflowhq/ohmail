/* A row of one symbol (asterisks, dashes, equals signs drawn as a separator in a plain-text letter) is no word: a
   one-line preview skips it and shows the letter's first real words. Four or fewer stay (a card's "**** 1234"). */
const SEPARATOR = /([*=_~#+\-–—•·])(?:[  ]?\1){4,}/gu;

export function previewWords(text: string): string {
  return text.replace(SEPARATOR, " ").replace(/\s+/g, " ").trim() || text;
}
