import { Dot, type DotProps } from "./Dot.js";

export interface EndDotProps extends DotProps {
  /** The words the dot ends. */
  children: string;
  /** Let the last word wrap with its surrounding text, keeping its final character with the dot. */
  wrapLastWord?: boolean;
}

/** What the written text keeps when the drawn stop supplies its punctuation. */
export function wordsBeforeDot(written: string): string {
  return written.trimEnd().replace(/(?<!\.)\.$/u, "");
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Words that end in the full stop. */
export function EndDot({ children, kind, product, wrapLastWord = false }: EndDotProps) {
  const words = wordsBeforeDot(children);
  const cut = wrapLastWord
    ? (graphemes.segment(words).containing(words.length - 1)?.index ?? 0)
    : words.lastIndexOf(" ") + 1;
  return (
    <>
      {words.slice(0, cut)}
      <span className="oh-nowrap">
        {words.slice(cut)}
        <Dot kind={kind} product={product} />
      </span>
    </>
  );
}
