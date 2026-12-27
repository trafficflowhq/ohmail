/* A row of one symbol (asterisks, dashes, equals signs drawn as a separator in a plain-text letter) is no word: a
   one-line preview skips it and shows the letter's first real words. Four or fewer stay (a card's "**** 1234"). */
const SEPARATOR = /([*=_~#+\-–—•·])(?:[\p{Zs}\t]?\1){4,}/gu;

export function previewWords(text: string): string {
  return (
    text
      .replace(SEPARATOR, (match, symbol: string, offset: number) => {
        /* A mask that hides card digits is content: * or • straight before a digit, or a space before its last four.
           "***** 50% off" stays a separator. */
        const end = offset + match.length;
        /* 11 units cover one space and five two-unit digits plus the lookahead. */
        const keeps = /^(?:\p{Nd}|[\p{Zs}\t]\p{Nd}{4}(?!\p{Nd}))/u.test(text.slice(end, end + 11));
        return symbol === "*" || symbol === "•" ? (keeps ? match : " ") : " ";
      })
      .replace(/\s+/g, " ")
      .trim() || text
  );
}
