/* A row of one symbol (asterisks, dashes, equals signs drawn as a separator in a plain-text letter) is no word: a
   one-line preview skips it and shows the letter's first real words. Four or fewer stay (a card's "**** 1234"). */
const SEPARATOR = /([*=_~#+\-–—•·])(?:[\p{Zs}\t]?\1){4,}/gu;

export function previewWords(text: string): string {
  return (
    text
      .replace(SEPARATOR, (match, symbol: string, offset: number) => {
        if (symbol !== "*" && symbol !== "•") return " ";
        const end = offset + match.length;
        /* A masked name keeps its run: a letter or mark closes the two units left of it and a letter starts right. */
        const left = /[\p{L}\p{M}]$/u.test(text.slice(Math.max(0, offset - 2), offset));
        const right = /^\p{L}/u.test(text.slice(end, end + 2));
        /* A mask that hides card digits is content too: a digit straight after, or a space before its last four.
           11 units cover one space and five two-unit digits plus the lookahead. */
        const digits = /^(?:\p{Nd}|[\p{Zs}\t]\p{Nd}{4}(?!\p{Nd}))/u.test(text.slice(end, end + 11));
        return (left && right) || digits ? match : " ";
      })
      .replace(/\s+/g, " ")
      .trim() || text
  );
}
