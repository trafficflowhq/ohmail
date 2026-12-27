import type { LetterBreak } from "./letter-paper.js";

/** Which band of `breaks` a width falls in: two widths in the same band resolve every condition alike. */
export function letterBand(width: number, breaks: readonly LetterBreak[]): number {
  let n = 0;
  for (const b of breaks) if (b.strict ? width > b.px : width >= b.px) n++;
  return n;
}
