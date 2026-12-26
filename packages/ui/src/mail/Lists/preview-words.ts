/* A row of one symbol (asterisks, dashes, equals signs drawn as a separator in a plain-text letter) is no word: a
   one-line preview skips it and shows the letter's first real words. Four or fewer stay (a card's "**** 1234"). */
const SEPARATOR = /([*=_~#+\-–—•·])(?:[  ]?\1){4,}/gu;

export function previewWords(text: string): string {
  return (
    text
      .replace(SEPARATOR, (match, symbol: string, offset: number) => {
        /* A mask that hides card digits (* or • straight before a digit) is content, not a separator. */
        const next = text[offset + match.length];
        return symbol === "*" || symbol === "•" ? (next && next >= "0" && next <= "9" ? match : " ") : " ";
      })
      .replace(/\s+/g, " ")
      .trim() || text
  );
}
