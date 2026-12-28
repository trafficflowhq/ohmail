/** The browser's grapheme splitter, built on first use; browsers without it get undefined. */
let segmenter: Intl.Segmenter | undefined;

/** The graphemes of the text, or undefined where the browser has no Intl.Segmenter. */
export function graphemeSegments(text: string) {
  if (typeof Intl.Segmenter !== "function") return undefined;
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return segmenter.segment(text);
}

/** The graphemes with their places in the text; without Intl.Segmenter, its code points. */
export function* graphemesOf(text: string): Generator<{ index: number; segment: string }> {
  const segments = graphemeSegments(text);
  if (segments) return yield* segments;
  let index = 0;
  for (const segment of text) {
    yield { index, segment };
    index += segment.length;
  }
}
