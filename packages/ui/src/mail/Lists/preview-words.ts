/* A row of one symbol (asterisks, dashes, equals signs drawn as a separator in a plain-text letter) is no word: a
   one-line preview skips it and shows the letter's first real words. Four or fewer stay (a card's "**** 1234"). */
const SEPARATOR = /([*=_~#+\-–—•·])(?:[\p{Zs}\t]?\1){4,}/gu;

export function previewWords(text: string): string {
  return (
    text
      .replace(SEPARATOR, (match, symbol: string, offset: number) => {
        if (symbol !== "*" && symbol !== "•") return " ";
        const end = offset + match.length;
        /* The run is kept when a letter, mark or number touches either end of the mask, or the sign of an address
           follows it, so a masked recipient and a bullet glued to its tail survive. A mask that hides card digits
           is content too: a space before its last four also keeps it. */
        const glued =
          /[\p{L}\p{M}\p{N}]$/u.test(text.slice(Math.max(0, offset - 2), offset)) ||
          /^[\p{L}\p{M}\p{N}@]/u.test(text.slice(end, end + 11)) ||
          /^[\p{Zs}\t]\p{Nd}{4}(?!\p{Nd})/u.test(text.slice(end, end + 11));
        return glued ? match : " ";
      })
      .replace(/\s+/g, " ")
      .trim() || text
  );
}
