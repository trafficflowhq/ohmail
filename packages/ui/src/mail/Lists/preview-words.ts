/* A row of one symbol (asterisks, dashes, equals signs drawn as a separator in a plain-text letter) is no word: a
   one-line preview skips it and shows the letter's first real words. Four or fewer stay (a card's "**** 1234"). */
const SEPARATOR = /([*=_~#+\-–—•·])(?:[\p{Zs}\t]?\1){4,}/gu;

export function previewWords(text: string): string {
  return (
    text
      .replace(SEPARATOR, (match, symbol: string, offset: number) => {
        if (symbol !== "*" && symbol !== "•") return " ";
        const end = offset + match.length;
        /* A masked token keeps its run when a letter, mark or number stands straight left of it. */
        const left = /[\p{L}\p{M}\p{N}]$/u.test(text.slice(Math.max(0, offset - 2), offset));
        /* A mask that hides card digits is content too: a digit straight after, or a space before its last four.
           11 units cover one space and five two-unit digits plus the lookahead. */
        const digits = /^(?:\p{Nd}|[\p{Zs}\t]\p{Nd}{4}(?!\p{Nd}))/u.test(text.slice(end, end + 11));
        return left || digits ? match : " ";
      })
      .replace(/\s+/g, " ")
      .trim() || text
  );
}
